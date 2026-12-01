// LCARSv2 jingles: a tiny Web Audio sequencer with cheap "chiptune / MIDI"
// voices (square lead, detuned-saw brass, ether lead, triangle pad, noise tick) and a
// sci-fi set for full arrangements (crystal, warp, ion, sonar, plasma, thrum, scan).
// Songs (.json note files or Standard MIDI .mid) live in ../jingles/local/, which
// is git-ignored and never part of a release, and are listed in local/index.json.
//
// Note file: { title, bpm, voices: { name: 'square'|'brass'|'ether'|'pad'|'tick' },
//              notes: [[voice, pitch ('C5' or MIDI number), startBeats, lengthBeats, velocity 0..1], ...] }

const BASE = new URL('../jingles/', import.meta.url);
const MASTER = 0.15;

let ctx = null, out = null, dest = null, playing = null, pumpTimer = 0;
// How far ahead notes are built: long enough to ride out Steam's stalls and the coarse timers
// of a hidden popup. RING_OUT is the longest any voice can sound after its note ends.
const LOOKAHEAD = 4, TICK_MS = 200, RING_OUT = 1.5;
const FILE_LEVEL = 0.5; // rendered tunes are mastered loud; this sits them with the UI sounds

// The boot tune plays in the main window and the debug menu's in its own popup, each with
// its own copy of this file: this is how one tells the other to stop.
let others = null;
function channel() {
	if (!others) {
		others = new BroadcastChannel('lcars-jingles');
		others.onmessage = () => { request++; stop(); };
	}
	return others;
}

// Loading takes time, so a slow request could land after a newer one. Every request takes
// a number, and one that finds a newer number when it is ready gives up.
let request = 0;

function audio() {
	if (ctx) return ctx;
	channel();
	ctx = new (window.AudioContext || window.webkitAudioContext)();
	out = ctx.createGain();
	out.gain.value = MASTER;
	// A short feedback delay gives the "space" of a bridge without a reverb file.
	const delay = ctx.createDelay(1);
	const fb = ctx.createGain();
	const wet = ctx.createGain();
	delay.delayTime.value = 0.23; fb.gain.value = 0.28; wet.gain.value = 0.22;
	// Full arrangements stack dozens of notes: the compressor keeps them from clipping.
	const limit = ctx.createDynamicsCompressor();
	limit.threshold.value = -14; limit.ratio.value = 8; limit.attack.value = 0.004; limit.release.value = 0.18;
	limit.connect(ctx.destination);
	out.connect(limit);
	out.connect(delay); delay.connect(fb); fb.connect(delay); delay.connect(wet); wet.connect(limit);
	return ctx;
}

const NAMES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export function midi(p) {
	if (typeof p === 'number') return p;
	const m = /^([A-G])([#b]?)(-?\d)$/.exec(p);
	if (!m) return 69;
	return 12 * (Number(m[3]) + 1) + NAMES[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
}
const hz = n => 440 * Math.pow(2, (n - 69) / 12);

let pulse = null;
function pulseWave() {
	// 25% pulse: the classic chip lead timbre (Fourier series of a pulse train).
	if (pulse) return pulse;
	const N = 32, real = new Float32Array(N), imag = new Float32Array(N), duty = 0.25;
	for (let k = 1; k < N; k++) imag[k] = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * duty);
	return (pulse = ctx.createPeriodicWave(real, imag));
}

let etherTone = null;
function etherWave() {
	// Nearly a sine, with the few low harmonics that give a theremin its reedy edge.
	if (etherTone) return etherTone;
	const imag = new Float32Array([0, 1, 0.42, 0.2, 0.09, 0.04]);
	return (etherTone = ctx.createPeriodicWave(new Float32Array(imag.length), imag));
}

const spread = (low, high) => low + Math.random() * (high - low);
// An oscillator always starts at phase 0: starting it a random part of a cycle early puts it out of step.
const outOfStep = (t, hz) => Math.max(ctx.currentTime, t - Math.random() / hz);
// A sine that starts anywhere in its cycle, for slow oscillators too long to start early.
function sineFromAnywhere(o) {
	const at = Math.random() * 2 * Math.PI;
	o.setPeriodicWave(ctx.createPeriodicWave(new Float32Array([0, Math.sin(at)]), new Float32Array([0, Math.cos(at)]), { disableNormalization: true }));
}
let whisperNoise = null;
const RENDER_STEP = 2, RENDER_LEAD = 0.05; // seconds per scheduling slice, and how far past it to build
const reversedEchoes = new Map(); // frequency -> its echo, backwards
const SLIDE = 0.2; // seconds a bass slide takes to arrive
let noiseBuffer = null;
function noise() { // one shared burst: a song can have hundreds of drum hits
	if (noiseBuffer) return noiseBuffer;
	const n = Math.floor(ctx.sampleRate * 0.16);
	noiseBuffer = ctx.createBuffer(1, n, ctx.sampleRate);
	const d = noiseBuffer.getChannelData(0);
	for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
	return noiseBuffer;
}

function envelope(g, t, len, vel, { a = 0.01, d = 0.08, s = 0.7, r = 0.12 } = {}) {
	const peak = vel, sus = vel * s;
	g.gain.setValueAtTime(0, t);
	g.gain.linearRampToValueAtTime(peak, t + a);
	g.gain.linearRampToValueAtTime(sus, t + a + d);
	g.gain.setValueAtTime(sus, t + Math.max(a + d, len));
	g.gain.linearRampToValueAtTime(0, t + Math.max(a + d, len) + r);
	return t + Math.max(a + d, len) + r;
}

const VOICES = {
	square(t, f, len, vel) {
		const o = ctx.createOscillator(), g = ctx.createGain();
		o.setPeriodicWave(pulseWave()); o.frequency.value = f;
		o.connect(g); g.connect(dest);
		const end = envelope(g, t, len, vel * 0.6, { a: 0.005, d: 0.05, s: 0.8, r: 0.06 });
		o.start(t); o.stop(end + 0.02);
	},
	brass(t, f, len, vel) {
		const g = ctx.createGain(), lp = ctx.createBiquadFilter();
		lp.type = 'lowpass'; lp.Q.value = 2;
		// The filter opens on the attack: that "blat" is what reads as brass.
		lp.frequency.setValueAtTime(f * 1.5, t);
		lp.frequency.linearRampToValueAtTime(f * 7, t + 0.08);
		lp.frequency.linearRampToValueAtTime(f * 4, t + 0.3);
		lp.connect(g); g.connect(dest);
		const vib = ctx.createOscillator(), vibAmt = ctx.createGain();
		vib.frequency.value = 5.2; vibAmt.gain.value = f * 0.006;
		vib.connect(vibAmt);
		const end = envelope(g, t, len, vel * 0.5, { a: 0.04, d: 0.12, s: 0.75, r: 0.2 });
		for (const detune of [-7, 7]) {
			const o = ctx.createOscillator();
			o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = detune;
			vibAmt.connect(o.frequency);
			o.connect(lp); o.start(t); o.stop(end + 0.05);
		}
		vib.start(t); vib.stop(end + 0.05);
	},
	// Halfway between a synth horn and a theremin: the rounded tone carries the note,
	// quiet filtered saws give it the horn's edge. Each note glides in from the last
	// one (`from`) and takes on a slow, wide vibrato once it sustains.
	ether(t, f, len, vel, from = f * 0.955) {
		const g = ctx.createGain(), lp = ctx.createBiquadFilter(), horn = ctx.createGain();
		const vib = ctx.createOscillator(), vibAmt = ctx.createGain();
		const glide = Math.min(0.1, len * 0.4);
		lp.type = 'lowpass'; lp.Q.value = 1.5;
		lp.frequency.setValueAtTime(f * 1.2, t);
		lp.frequency.linearRampToValueAtTime(f * 5, t + 0.09);
		lp.frequency.linearRampToValueAtTime(f * 2.5, t + 0.35);
		horn.gain.value = 0.3;
		lp.connect(horn); horn.connect(g); g.connect(dest);
		const end = envelope(g, t, len, vel * 0.5, { a: 0.05, d: 0.12, s: 0.8, r: 0.28 });
		vib.frequency.value = 5.6;
		vibAmt.gain.setValueAtTime(0, t + 0.12);
		vibAmt.gain.linearRampToValueAtTime(f * 0.014, t + 0.45); // about 24 cents either way
		vib.connect(vibAmt);
		const osc = (target, setup) => {
			const o = ctx.createOscillator();
			setup(o);
			o.frequency.setValueAtTime(from, t);
			o.frequency.exponentialRampToValueAtTime(f, t + glide);
			vibAmt.connect(o.frequency);
			o.connect(target); o.start(t); o.stop(end + 0.05);
		};
		osc(g, o => o.setPeriodicWave(etherWave()));
		for (const detune of [-6, 6]) osc(lp, o => { o.type = 'sawtooth'; o.detune.value = detune; });
		vib.start(t); vib.stop(end + 0.05);
	},
	pad(t, f, len, vel) {
		const o = ctx.createOscillator(), g = ctx.createGain();
		o.type = 'triangle'; o.frequency.value = f;
		o.connect(g); g.connect(dest);
		const end = envelope(g, t, len, vel * 0.45, { a: 0.35, d: 0.2, s: 0.8, r: 0.6 });
		o.start(t); o.stop(end + 0.05);
	},
	// A bright tone whose colour keeps moving: a filter swells up and down over it, with vibrato.
	wobble(t, f, len, vel, from = f) {
		const o = ctx.createOscillator(), lp = ctx.createBiquadFilter(), g = ctx.createGain();
		const lfo = ctx.createOscillator(), sweep = ctx.createGain(), vib = ctx.createGain();
		o.type = 'sawtooth';
		o.frequency.setValueAtTime(from, t);
		o.frequency.exponentialRampToValueAtTime(f, t + Math.min(0.08, len * 0.5));
		lp.type = 'lowpass'; lp.Q.value = 5; lp.frequency.value = f * 3;
		lfo.frequency.value = 5.4;
		sweep.gain.value = f * 1.4;
		vib.gain.value = f * 0.008;
		lfo.connect(sweep); sweep.connect(lp.frequency); lfo.connect(vib); vib.connect(o.frequency);
		o.connect(lp); lp.connect(g); g.connect(dest);
		const end = envelope(g, t, len, vel * 0.3, { a: 0.03, d: 0.08, s: 0.85, r: 0.15 });
		o.start(t); o.stop(end + 0.05);
		lfo.start(t); lfo.stop(end + 0.05);
	},
	// A low, round bass under the arrangement.
	sub(t, f, len, vel) {
		const o = ctx.createOscillator(), lp = ctx.createBiquadFilter(), g = ctx.createGain();
		o.type = 'triangle'; o.frequency.value = f;
		lp.type = 'lowpass'; lp.frequency.value = 320;
		o.connect(lp); lp.connect(g); g.connect(dest);
		const end = envelope(g, t, len, vel * 0.9, { a: 0.012, d: 0.1, s: 0.8, r: 0.12 });
		o.start(t); o.stop(end + 0.05);
	},
	// A big 80s synth lead: detuned saws and an octave-up pulse behind a resonant filter that
	// bites on the attack, sliding between notes, with vibrato that arrives late.
	lead(t, f, len, vel, from = f) {
		const lp = ctx.createBiquadFilter(), g = ctx.createGain(), vib = ctx.createOscillator(), amt = ctx.createGain();
		lp.type = 'lowpass'; lp.Q.value = 6;
		lp.frequency.setValueAtTime(f * 9, t);
		lp.frequency.exponentialRampToValueAtTime(f * 3.5, t + 0.25);
		vib.frequency.value = spread(5.6, 6.4); sineFromAnywhere(vib);
		amt.gain.value = 0;
		amt.gain.setValueAtTime(0, t + 0.3);
		amt.gain.linearRampToValueAtTime(f * 0.01, t + 0.7);
		vib.connect(amt); lp.connect(g); g.connect(dest);
		g.gain.value = 0; // oscillators start early, out of step; nothing may sound before the note
		const end = envelope(g, t, len, vel * 0.25, { a: 0.012, d: 0.12, s: 0.8, r: 0.2 });
		for (const [ratio, detune, wave] of [[1, -7, 'sawtooth'], [1, 7, 'sawtooth'], [2, 0, null]]) {
			const o = ctx.createOscillator();
			if (wave) o.type = wave; else o.setPeriodicWave(pulseWave());
			o.detune.value = detune;
			o.frequency.setValueAtTime(from * ratio, t);
			o.frequency.exponentialRampToValueAtTime(f * ratio, t + Math.min(0.09, len * 0.4));
			if (ratio === 1) amt.connect(o.frequency);
			o.connect(lp); o.start(outOfStep(t, f * ratio)); o.stop(end + 0.05);
		}
		vib.start(t); vib.stop(end + 0.05);
	},
	// An 80s machine choir: buzzing saws through vocal-tract filters that drift slowly between
	// "ooh" and "ahh". Each note gets its own drift speed and position, so no two voices line up.
	vocal(t, f, len, vel, from = f) {
		const g = ctx.createGain(), mix = ctx.createGain(), vib = ctx.createOscillator(), amt = ctx.createGain(), morph = ctx.createOscillator();
		g.connect(dest);
		g.gain.value = 0;
		const end = envelope(g, t, len, vel * 0.9, { a: 0.07, d: 0.12, s: 0.85, r: 0.3 });
		morph.frequency.value = spread(0.12, 0.3); sineFromAnywhere(morph);
		for (const [ooh, ahh, q, amount] of [[350, 800, 9, 1], [750, 1200, 11, 0.6], [2400, 2800, 14, 0.3]]) {
			const band = ctx.createBiquadFilter(), depth = ctx.createGain(), level = ctx.createGain();
			band.type = 'bandpass'; band.Q.value = q; band.frequency.value = (ooh + ahh) / 2;
			band.frequency.automationRate = 'k-rate'; // a slow drift doesn't need new filter maths every sample
			depth.gain.value = (ahh - ooh) / 2; level.gain.value = amount * 3;
			morph.connect(depth); depth.connect(band.frequency);
			mix.connect(band); band.connect(level); level.connect(g);
		}
		for (const detune of [-5, 5]) {
			const o = ctx.createOscillator();
			o.type = 'sawtooth'; o.detune.value = detune;
			o.frequency.setValueAtTime(from, t);
			o.frequency.exponentialRampToValueAtTime(f, t + Math.min(0.1, len * 0.4));
			amt.connect(o.frequency); o.connect(mix);
			o.start(outOfStep(t, f)); o.stop(end + 0.05);
		}
		vib.frequency.value = spread(4.4, 5.6); sineFromAnywhere(vib);
		amt.gain.value = 0;
		amt.gain.setValueAtTime(0, t + 0.2);
		amt.gain.linearRampToValueAtTime(f * 0.008, t + 0.6);
		vib.connect(amt);
		vib.start(t); vib.stop(end + 0.05);
		morph.start(t); morph.stop(end + 0.05);
	},
	// The bass again, sliding up or down from the previous note into this one.
	slideSub(t, f, len, vel, from = f) {
		const o = ctx.createOscillator(), lp = ctx.createBiquadFilter(), g = ctx.createGain();
		o.type = 'triangle';
		o.frequency.setValueAtTime(from, t);
		o.frequency.exponentialRampToValueAtTime(f, t + Math.min(SLIDE, len * 0.6));
		lp.type = 'lowpass'; lp.frequency.value = 420;
		o.connect(lp); lp.connect(g); g.connect(dest);
		const end = envelope(g, t, len, vel, { a: 0.012, d: 0.1, s: 0.85, r: 0.12 });
		o.start(t); o.stop(end + 0.05);
	},
	// An echo played backwards (renderLayer prepares it), swelling up to the end of the note.
	reverseEcho(t, f, len, vel) {
		const tail = reversedEchoes.get(f);
		if (!tail) return;
		const n = ctx.createBufferSource(), g = ctx.createGain(), dur = Math.min(len, tail.duration);
		n.buffer = tail; g.gain.value = vel;
		n.connect(g); g.connect(dest);
		n.start(t, tail.duration - dur); n.stop(t + dur);
	},
	// Recorded noise (renderLayer loads it) narrowed to a note and its overtones, so it stays in key.
	whisper(t, f, len, vel) {
		if (!whisperNoise) return;
		const n = ctx.createBufferSource(), g = ctx.createGain();
		n.buffer = whisperNoise; n.loop = true;
		for (const [mult, amount] of [[1, 1], [2, 0.5], [3, 0.3]]) {
			if (f * mult > ctx.sampleRate * 0.45) continue;
			const band = ctx.createBiquadFilter(), level = ctx.createGain();
			band.type = 'bandpass'; band.frequency.value = f * mult; band.Q.value = 18;
			// A narrower band passes less of the noise's power, so make that up.
			level.gain.value = amount * Math.sqrt(18 * ctx.sampleRate * 0.5 / (f * mult));
			n.connect(band); band.connect(level); level.connect(g);
		}
		g.connect(dest);
		const end = envelope(g, t, len, vel, { a: 0.08, d: 0.1, s: 0.9, r: 0.25 });
		n.start(t, Math.random() * whisperNoise.duration); n.stop(end + 0.05);
	},
	// A theremin: one nearly pure tone that slides into each note, with a slow, wide vibrato.
	theremin(t, f, len, vel, from = f * 0.98) {
		const o = ctx.createOscillator(), g = ctx.createGain(), vib = ctx.createOscillator(), amt = ctx.createGain();
		o.setPeriodicWave(etherWave());
		o.frequency.setValueAtTime(from, t);
		o.frequency.exponentialRampToValueAtTime(f, t + Math.min(0.16, len * 0.5));
		vib.frequency.value = 6.1;
		amt.gain.setValueAtTime(0, t + 0.1);
		amt.gain.linearRampToValueAtTime(f * 0.018, t + 0.5);
		vib.connect(amt); amt.connect(o.frequency); o.connect(g); g.connect(dest);
		const end = envelope(g, t, len, vel * 0.55, { a: 0.07, d: 0.1, s: 0.9, r: 0.3 });
		o.start(t); o.stop(end + 0.05);
		vib.start(t); vib.stop(end + 0.05);
	},
	// Glassy FM bell: the modulator's depth falls away, leaving a clean ring.
	crystal(t, f, len, vel) {
		const car = ctx.createOscillator(), mod = ctx.createOscillator(), depth = ctx.createGain(), g = ctx.createGain();
		car.frequency.value = f; mod.frequency.value = f * 3.51;
		depth.gain.setValueAtTime(f * 2.4, t);
		depth.gain.exponentialRampToValueAtTime(f * 0.05, t + 0.7);
		mod.connect(depth); depth.connect(car.frequency); car.connect(g); g.connect(dest);
		const end = envelope(g, t, Math.max(len, 0.5), vel * 0.42, { a: 0.003, d: 0.45, s: 0.25, r: 0.7 });
		car.start(t); mod.start(t); car.stop(end + 0.05); mod.stop(end + 0.05);
	},
	// A wide warp-nacelle hum: three detuned saws under a slowly breathing filter.
	warp(t, f, len, vel) {
		const g = ctx.createGain(), lp = ctx.createBiquadFilter(), lfo = ctx.createOscillator(), sweep = ctx.createGain();
		lp.type = 'lowpass'; lp.Q.value = 3; lp.frequency.value = Math.min(f * 3, 6000);
		lfo.frequency.value = 0.7; sweep.gain.value = f * 0.9;
		lfo.connect(sweep); sweep.connect(lp.frequency); lp.connect(g); g.connect(dest);
		const end = envelope(g, t, len, vel * 0.3, { a: 0.22, d: 0.2, s: 0.85, r: 0.5 });
		for (const detune of [-11, 0, 11]) {
			const o = ctx.createOscillator();
			o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = detune;
			o.connect(lp); o.start(t); o.stop(end + 0.05);
		}
		lfo.start(t); lfo.stop(end + 0.05);
	},
	// Reedy twin pulses with a quick shimmer.
	ion(t, f, len, vel) {
		const g = ctx.createGain(), bp = ctx.createBiquadFilter(), vib = ctx.createOscillator(), amt = ctx.createGain();
		bp.type = 'bandpass'; bp.frequency.value = f * 2.2; bp.Q.value = 0.9;
		vib.frequency.value = 7.2; amt.gain.value = f * 0.008;
		vib.connect(amt); bp.connect(g); g.connect(dest);
		const end = envelope(g, t, len, vel * 0.42, { a: 0.03, d: 0.1, s: 0.8, r: 0.16 });
		for (const detune of [-5, 5]) {
			const o = ctx.createOscillator();
			o.setPeriodicWave(pulseWave()); o.frequency.value = f; o.detune.value = detune;
			amt.connect(o.frequency); o.connect(bp); o.start(t); o.stop(end + 0.05);
		}
		vib.start(t); vib.stop(end + 0.05);
	},
	// A sonar ping: drops onto its pitch and rings away.
	sonar(t, f, len, vel) {
		const o = ctx.createOscillator(), g = ctx.createGain();
		o.frequency.setValueAtTime(f * 1.5, t);
		o.frequency.exponentialRampToValueAtTime(f, t + 0.035);
		o.connect(g); g.connect(dest);
		const end = envelope(g, t, Math.max(len, 0.3), vel * 0.5, { a: 0.003, d: 0.26, s: 0.2, r: 0.45 });
		o.start(t); o.stop(end + 0.05);
	},
	// Ring-modulated saw: a hard, metallic edge for the top of the brass.
	plasma(t, f, len, vel) {
		const o = ctx.createOscillator(), ring = ctx.createOscillator(), rg = ctx.createGain(), g = ctx.createGain(), lp = ctx.createBiquadFilter();
		o.type = 'sawtooth'; o.frequency.value = f;
		ring.frequency.value = f * 1.5; rg.gain.value = 0;
		lp.type = 'lowpass'; lp.Q.value = 1; lp.frequency.setValueAtTime(f * 2, t); lp.frequency.linearRampToValueAtTime(f * 6, t + 0.12);
		ring.connect(rg.gain); o.connect(rg); rg.connect(lp); lp.connect(g); g.connect(dest);
		const end = envelope(g, t, len, vel * 0.55, { a: 0.03, d: 0.1, s: 0.75, r: 0.18 });
		o.start(t); ring.start(t); o.stop(end + 0.05); ring.stop(end + 0.05);
	},
	// Deep engine thump: a sine and its sub-octave, for timpani and bass.
	thrum(t, f, len, vel) {
		const g = ctx.createGain();
		g.connect(dest);
		const end = envelope(g, t, len, vel * 0.6, { a: 0.008, d: 0.16, s: 0.55, r: 0.22 });
		for (const [ratio, type] of [[1, 'sine'], [0.5, 'triangle']]) {
			const o = ctx.createOscillator();
			o.type = type;
			o.frequency.setValueAtTime(f * ratio * 1.25, t);
			o.frequency.exponentialRampToValueAtTime(f * ratio, t + 0.05);
			o.connect(g); o.start(t); o.stop(end + 0.05);
		}
	},
	// Percussion as a resonant noise sweep, tuned by the note.
	scan(t, f, len, vel) {
		const s = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
		bp.type = 'bandpass'; bp.Q.value = 9;
		bp.frequency.setValueAtTime(Math.min(f * 14, 9000), t);
		bp.frequency.exponentialRampToValueAtTime(Math.max(f * 3, 200), t + 0.13);
		g.gain.setValueAtTime(vel * 0.8, t);
		g.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
		s.buffer = noise(); s.connect(bp); bp.connect(g); g.connect(dest); s.start(t); s.stop(t + 0.16);
	},
	tick(t, f, len, vel) {
		const n = Math.floor(ctx.sampleRate * 0.03), buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
		for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
		const s = ctx.createBufferSource(), hp = ctx.createBiquadFilter(), g = ctx.createGain();
		hp.type = 'highpass'; hp.frequency.value = f || 3000; g.gain.value = vel * 0.5;
		s.buffer = buf; s.connect(hp); hp.connect(g); g.connect(dest); s.start(t);
	},
};

// One note, on whichever voice its lane plays.
function soundNote(song, [voice, pitch, start, len, vel, slideFrom], when, beat, last) {
	const fn = VOICES[song.voices?.[voice] || voice];
	if (!fn) return;
	// Numbers above the MIDI range are raw Hz (tick cutoff), not pitches.
	const f = typeof pitch === 'number' && pitch > 127 ? pitch : hz(midi(pitch));
	const prev = last.get(voice);
	// Only a melody line glides: not a chord note, a far leap, or after a rest.
	const from = prev && start >= prev.end - 0.02 && start - prev.end < 0.5 && Math.abs(Math.log2(f / prev.f)) <= 1 ? prev.f : undefined;
	fn(when, f, len * beat, vel, slideFrom != null ? hz(midi(slideFrom)) : from);
	last.set(voice, { f, end: start + len });
}

const cache = new Map();

// Standard MIDI File (format 0/1) -> song. Tracks (or channels, for format 0)
// map in order onto `voices`. Every tempo change is honoured: times come out in
// seconds, with bpm 60, so one beat of the result is one second.
export function parseMidi(buf, voices = ['square', 'brass', 'pad', 'square']) {
	const d = new DataView(buf);
	let p = 0;
	const str = n => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(d.getUint8(p + i)); p += n; return s; };
	const u32 = () => { const v = d.getUint32(p); p += 4; return v; };
	const u16 = () => { const v = d.getUint16(p); p += 2; return v; };
	const vlq = () => { let v = 0, b; do { b = d.getUint8(p++); v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; };
	if (str(4) !== 'MThd') throw new Error('not a MIDI file');
	u32(); const format = u16(), ntracks = u16(), division = u16();
	if (division & 0x8000) throw new Error('SMPTE time division not supported');
	const tempos = [];
	const notes = [], lanes = new Map(); // lane = track (fmt 1) or channel (fmt 0)
	for (let t = 0; t < ntracks; t++) {
		if (str(4) !== 'MTrk') break;
		const end = u32() + p;
		let tick = 0, status = 0;
		const open = new Map();
		while (p < end) {
			tick += vlq();
			let b = d.getUint8(p);
			if (b & 0x80) { status = b; p++; } // otherwise running status
			const type = status & 0xf0, ch = status & 0x0f;
			if (status === 0xff) {
				const meta = d.getUint8(p++), len = vlq();
				if (meta === 0x51 && len === 3) tempos.push([tick, (d.getUint8(p) << 16) | (d.getUint8(p + 1) << 8) | d.getUint8(p + 2)]);
				p += len;
			} else if (status === 0xf0 || status === 0xf7) {
				p += vlq();
			} else if (type === 0x90 || type === 0x80) {
				const key = d.getUint8(p++), vel = d.getUint8(p++);
				const lane = format === 0 ? ch : t;
				if (!lanes.has(lane)) lanes.set(lane, lanes.size);
				const id = `${ch}:${key}`;
				if (type === 0x90 && vel > 0) open.set(id, { tick, vel, lane });
				else if (open.has(id)) {
					const n = open.get(id); open.delete(id);
					notes.push([`v${lanes.get(n.lane)}`, key, n.tick, tick, n.vel / 127]);
				}
			} else if (type === 0xc0 || type === 0xd0) p += 1;
			else p += 2;
		}
		p = end;
	}
	if (!notes.length) throw new Error('no notes in MIDI file');
	// Ticks to seconds through the tempo map (120 bpm until the first tempo event).
	tempos.sort((a, b) => a[0] - b[0]);
	if (!tempos.length || tempos[0][0] > 0) tempos.unshift([0, 500000]);
	const marks = [0];
	for (let i = 1; i < tempos.length; i++) marks[i] = marks[i - 1] + (tempos[i][0] - tempos[i - 1][0]) * tempos[i - 1][1] / division / 1e6;
	const seconds = tick => {
		let i = tempos.length - 1;
		while (i > 0 && tempos[i][0] > tick) i--;
		return marks[i] + (tick - tempos[i][0]) * tempos[i][1] / division / 1e6;
	};
	for (const n of notes) { const s = seconds(n[2]); n[3] = Math.max(0.05, seconds(n[3]) - s); n[2] = s; }
	let start = Infinity;
	for (const n of notes) start = Math.min(start, n[2]);
	for (const n of notes) n[2] -= start; // drop leading silence
	const map = {};
	for (let i = 0; i < lanes.size; i++) map[`v${i}`] = voices[i % voices.length];
	return { title: 'MIDI', bpm: 60, voices: map, notes };
}

async function load(id, voices) {
	const key = `${id} ${voices}`; // the same file can be listed twice with different voices
	if (cache.has(key)) return cache.get(key);
	const url = new URL(/\.(json|mid|midi)$/i.test(id) ? id : `${id}.json`, BASE);
	const res = await fetch(url);
	if (!res.ok) throw new Error(`jingle ${id}: HTTP ${res.status}`);
	const song = /\.midi?$/i.test(id) ? parseMidi(await res.arrayBuffer(), voices) : await res.json();
	cache.set(key, song);
	return song;
}

// The user's own covers, from local/index.json (git-ignored; none means silence).
export async function list() {
	try {
		return (await (await fetch(new URL('local/index.json', BASE), { cache: 'no-cache' })).json()).jingles || [];
	} catch (_) {
		return [];
	}
}

// A backing line for one lane: each melody note gets a tone 3 to 9 semitones below it that
// the rest of the arrangement is already sounding, so it can't clash. A note with no such
// tone gets none, and close notes run together so the line slides.
// `parts` adds further tones under each note, `minLen` keeps it to the held notes, and `skip` names
// tracks whose pitches mean nothing (effects like a reverse cymbal).
export function harmonize(song, { lane, voice = 'theremin', level = 0.6, parts = 1, minLen = 0, skip = [] }) {
	const keys = [].concat(lane).map(l => `v${l}`), ignored = skip.map(l => `v${l}`);
	const pitched = song.notes.filter(n => !keys.includes(n[0]) && !ignored.includes(n[0]) && !['scan', 'tick'].includes(song.voices?.[n[0]]));
	const melody = song.notes.filter(n => keys.includes(n[0])).sort((a, b) => a[2] - b[2] || b[1] - a[1])
		.filter((n, i, all) => !i || n[2] - all[i - 1][2] > 0.03) // the top note of a stacked pair
		.filter(n => n[3] >= minLen);
	const line = [];
	melody.forEach((n, i) => {
		const at = n[2] + 0.02;
		const sounding = new Set(pitched.filter(o => o[2] <= at && o[2] + o[3] > at).map(o => o[1] % 12));
		const drops = [3, 4, 5, 7, 8, 9].filter(d => sounding.has((n[1] - d) % 12)).slice(0, parts);
		const next = melody[i + 1];
		for (const drop of drops) line.push(['harmony', n[1] - drop, n[2], next && next[2] - n[2] < n[3] + 0.5 ? next[2] - n[2] : n[3], n[4] * level]);
	});
	return { ...song, voices: { ...song.voices, harmony: voice }, notes: [...song.notes, ...line] };
}

// A bass under the whole arrangement: the lowest note held at each moment, moved to the C2-B2
// octave. It only uses notes the arrangement plays, and short ones don't move it.
export function bassLine(song, { voice = 'sub', level = 0.8, slides }) {
	const pitched = song.notes.filter(n => n[3] >= 0.15 && !['scan', 'tick'].includes(song.voices?.[n[0]]));
	const line = [];
	for (const t of [...new Set(pitched.map(n => n[2]))].sort((a, b) => a - b)) {
		const sounding = pitched.filter(n => n[2] <= t + 0.02 && n[2] + n[3] > t + 0.02);
		if (!sounding.length) continue;
		const low = sounding.reduce((a, b) => (b[1] < a[1] ? b : a));
		const pitch = 36 + ((low[1] - 36) % 12 + 12) % 12, end = low[2] + low[3], held = line.at(-1);
		if (held && held[1] === pitch && held[2] + held[3] >= t - 0.02) { held[3] = Math.max(held[3], end - held[2]); continue; }
		if (held && held[2] + held[3] > t) held[3] = t - held[2];
		line.push(['bass', pitch, t, end - t, low[4] * level]);
	}
	// Each move to a new harmony slides in, with a backwards echo landing on it.
	const slid = [], swells = [];
	let lastSlide = -9;
	const kept = !slides ? line : line.filter((n, i) => {
		const recent = line.slice(Math.max(0, i - 4), i).map(o => o[1] % 12);
		if (i < 4 || recent.includes(n[1] % 12) || n[2] - lastSlide < 0.9) return true; // too little history to call it new
		lastSlide = n[2];
		const prev = line[i - 1], at = Math.max(0, n[2] - SLIDE);
		prev[3] = Math.max(0.02, Math.min(prev[3], at - prev[2]));
		slid.push(['slide', n[1], at, n[2] + n[3] - at, n[4], prev[1]]);
		swells.push(['swell', 60 + n[1] % 12, Math.max(0, n[2] - 1), Math.min(1, n[2]), n[4] * slides.level]);
		return false;
	});
	return { ...song, voices: { ...song.voices, bass: voice, slide: 'slideSub', swell: 'reverseEcho' }, notes: [...song.notes, ...kept, ...slid, ...swells] };
}

// Copies some lanes' notes onto one new voice, at the same pitches.
// `minLen` keeps it to held notes, `lift` moves low notes up by octaves to at least that pitch, and
// `even` eases each note by how many others it sounds with, so big chords don't swell.
export function doubleLanes(song, { lanes, voice = 'whisper', level = 1, minLen = 0, lift = 0, even = false }) {
	const keys = lanes.map(l => `v${l}`);
	const picked = song.notes.filter(n => keys.includes(n[0]) && n[3] >= minLen);
	const line = picked.map(n => {
		let pitch = n[1];
		while (pitch < lift) pitch += 12;
		const together = even ? picked.filter(o => o[2] <= n[2] + 0.02 && o[2] + o[3] > n[2] + 0.02).length : 1;
		return ['double', pitch, n[2], n[3], n[4] * level / Math.sqrt(together)];
	});
	return { ...song, voices: { ...song.voices, double: voice }, notes: [...song.notes, ...line] };
}

// Schedule a whole song. Returns seconds until it ends, 0 if audio is blocked, or -1 if a
// newer request replaced this one while it loaded.
// An index entry can trim a long file to an excerpt and split one dense track
// by pitch: { id, voices, from, to (seconds, for MIDI), coda ([start, end]: the song's own
// closing bars, played straight after the cut), splitBelow (MIDI note), lowVoice, hold (how
// long the final chord rings at full volume) }. An entry marked
// long: true is never chosen automatically (js/boot.js): it has to be picked by hand.
export function excerpt(song, { from = 0, to = Infinity, coda, splitBelow, lowVoice = 'pad', hold = 0 } = {}) {
	const notes = [];
	// One stretch of the song, placed at `at`. Notes still sounding at its end stop there,
	// or ring on through the hold when it is the last stretch: that is the final chord.
	const take = (a, b, at, last) => {
		for (const [voice, pitch, start, len, vel] of song.notes) {
			if (start < a || start >= b) continue;
			const low = splitBelow != null && midi(pitch) < splitBelow;
			const crosses = start + len > b - 0.05;
			notes.push([low ? '__low' : voice, pitch, start - a + at, crosses ? b - start + (last ? hold : 0) : len, vel]);
		}
	};
	take(from, to, 0, !coda);
	if (coda) take(coda[0], coda[1], to - from, true);
	return { ...song, voices: { ...song.voices, __low: lowVoice }, notes };
}

// `at` (a performance.now() time) starts it then instead of now. It is measured right before
// scheduling, on the audio clock, so a busy page cannot make it late once the file is loaded.
export async function play(idOrEntry, voices, at = 0) {
	const mine = ++request;
	const entry = typeof idOrEntry === 'object' && idOrEntry.id ? idOrEntry : null;
	if (entry?.file) return playFile(entry, at, mine);
	const loaded = entry ? await load(entry.id, entry.voices) : typeof idOrEntry === 'string' ? await load(idOrEntry, voices) : idOrEntry;
	const song = entry && (entry.from != null || entry.to != null || entry.splitBelow != null) ? excerpt(loaded, entry) : loaded;
	const c = audio();
	if (c.state === 'suspended') { try { await c.resume(); } catch (_) {} }
	if (mine !== request) return -1;
	if (c.state !== 'running') return 0;
	stop();
	channel().postMessage('stop');
	// Each song gets its own bus, so stopping fades exactly this song out.
	const bus = c.createGain();
	bus.connect(out);
	const beat = 60 / (song.bpm || 120), t0 = c.currentTime + 0.05 + Math.max(0, (at - performance.now()) / 1000);
	// MIDI parsing lists notes as they end; a glide needs them in the order they start.
	const queue = [...song.notes].sort((a, b) => a[2] - b[2]);
	const end = queue.reduce((most, n) => Math.max(most, (n[2] + n[3]) * beat), 0);
	const last = new Map(); // voice -> where its previous note ended, for the ether glide
	let next = 0, live = []; // live: [when it has gone quiet, the note's own small bus]
	// Every node in the graph costs audio time even before it sounds, so notes are built just
	// before they are due and unplugged once they are over, however long the song is.
	const pump = () => {
		const now = c.currentTime;
		live = live.filter(([over, noteBus]) => {
			if (over > now) return true;
			noteBus.disconnect();
			return false;
		});
		for (; next < queue.length; next++) {
			const [voice, pitch, start, len, vel = 0.8] = queue[next];
			const when = t0 + start * beat;
			if (when > now + LOOKAHEAD) break;
			dest = c.createGain(); // the voices all play into `dest`
			dest.connect(bus);
			soundNote(song, [voice, pitch, start, len, vel], when, beat, last);
			live.push([when + len * beat + RING_OUT, dest]);
		}
		pumpTimer = next < queue.length || live.length ? setTimeout(pump, TICK_MS) : 0;
	};
	playing = bus;
	pump();
	return end + 0.6;
}

export function stop() {
	clearTimeout(pumpTimer);
	if (!playing || !ctx) return;
	const bus = playing, g = bus.gain, now = ctx.currentTime;
	g.cancelScheduledValues(now);
	g.setValueAtTime(g.value, now);
	g.linearRampToValueAtTime(0, now + 0.08);
	setTimeout(() => bus.disconnect(), 150); // a stopped song's remaining notes cost nothing once cut off
	playing = null;
}

// A tune rendered ahead of time (.clanker/tools/render-jingles.py): one recording to play.
async function playFile(entry, at, mine) {
	const c = audio();
	const res = await fetch(new URL(entry.file, BASE));
	if (!res.ok) throw new Error(`jingle ${entry.file}: HTTP ${res.status}`);
	const buffer = await c.decodeAudioData(await res.arrayBuffer());
	if (c.state === 'suspended') { try { await c.resume(); } catch (_) {} }
	if (mine !== request) return -1;
	if (c.state !== 'running') return 0;
	stop();
	channel().postMessage('stop');
	const bus = c.createGain();
	bus.gain.value = FILE_LEVEL;
	bus.connect(c.destination);
	const source = c.createBufferSource();
	source.buffer = buffer;
	source.connect(bus);
	source.start(c.currentTime + 0.02 + Math.max(0, (at - performance.now()) / 1000));
	playing = bus;
	return buffer.duration;
}

// A ping through a feedback delay, reversed: the swell rises through the repeats to the ping itself.
async function backwardsEcho(f, rate) {
	const off = new OfflineAudioContext(1, Math.ceil(1.6 * rate), rate);
	const a = off.createOscillator(), b = off.createOscillator(), g = off.createGain();
	const delay = off.createDelay(1), fb = off.createGain(), lp = off.createBiquadFilter();
	a.frequency.value = f; b.frequency.value = f * 2.01;
	g.gain.setValueAtTime(0, 0);
	g.gain.linearRampToValueAtTime(0.5, 0.005);
	g.gain.exponentialRampToValueAtTime(0.001, 0.12);
	delay.delayTime.value = 0.13; fb.gain.value = 0.62; lp.type = 'lowpass'; lp.frequency.value = 3000;
	a.connect(g); b.connect(g); g.connect(off.destination); g.connect(delay);
	delay.connect(lp); lp.connect(fb); fb.connect(delay); lp.connect(off.destination);
	a.start(0); b.start(0); a.stop(0.13); b.stop(0.13);
	const rendered = await off.startRendering();
	rendered.getChannelData(0).reverse();
	return rendered;
}

// One tune's sci-fi layer, rendered faster than real time, as base64 16-bit mono PCM. Only the
// voices in `keep` sound: the orchestra plays everything else.
export async function renderLayer(entry, keep, rate = 48000) {
	const source = await load(entry.id, entry.voices);
	let loaded = entry.harmony ? harmonize(source, entry.harmony) : source;
	if (entry.bass) loaded = bassLine(loaded, entry.bass);
	if (entry.noise) loaded = doubleLanes(loaded, entry.noise);
	if (entry.choir) loaded = doubleLanes(loaded, entry.choir);
	// Per-track level for the sci-fi layer, for a track that sits wrong against the others.
	if (entry.trim) loaded = { ...loaded, notes: loaded.notes.map(n => (entry.trim[n[0]] ? [n[0], n[1], n[2], n[3], n[4] * entry.trim[n[0]], ...n.slice(5)] : n)) };
	const song = entry.from != null || entry.to != null ? excerpt(loaded, entry) : loaded;
	const notes = song.notes.filter(n => keep.includes(song.voices?.[n[0]] || n[0])).sort((a, b) => a[2] - b[2]);
	const end = song.notes.reduce((most, n) => Math.max(most, n[2] + n[3]), 0) + 3;
	reversedEchoes.clear();
	for (const p of new Set(notes.filter(n => song.voices?.[n[0]] === 'reverseEcho').map(n => n[1]))) reversedEchoes.set(hz(midi(p)), await backwardsEcho(hz(midi(p)), rate));
	const live = [ctx, dest];
	ctx = new OfflineAudioContext(1, Math.ceil(end * rate), rate);
	whisperNoise = entry.noise ? await ctx.decodeAudioData(await (await fetch(new URL(entry.noise.file, BASE))).arrayBuffer()) : null;
	pulse = etherTone = null; // both belong to the context that made them
	dest = ctx.createGain();
	dest.connect(ctx.destination);
	const delay = ctx.createDelay(1), fb = ctx.createGain(), wet = ctx.createGain();
	delay.delayTime.value = 0.23; fb.gain.value = 0.28; wet.gain.value = 0.22;
	dest.connect(delay); delay.connect(fb); fb.connect(delay); delay.connect(wet); wet.connect(ctx.destination);
	const last = new Map();
	// Notes are built just before they play: every connected node costs render time from the moment it exists.
	let next = 0;
	const buildUntil = horizon => { for (; next < notes.length && notes[next][2] < horizon; next++) soundNote(song, notes[next], notes[next][2], 1, last); };
	buildUntil(RENDER_STEP + RENDER_LEAD);
	for (let at = RENDER_STEP; at < end; at += RENDER_STEP) ctx.suspend(at).then(() => { buildUntil(at + RENDER_STEP + RENDER_LEAD); ctx.resume(); });
	const data = (await ctx.startRendering()).getChannelData(0);
	[ctx, dest] = live;
	pulse = etherTone = null;
	const pcm = new Int16Array(data.length);
	for (let i = 0; i < data.length; i++) pcm[i] = Math.max(-1, Math.min(1, data[i])) * 32767;
	let text = '';
	const bytes = new Uint8Array(pcm.buffer);
	for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
	return btoa(text);
}

// Silences whatever is playing, in every window.
export function stopAll() {
	request++;
	stop();
	channel().postMessage('stop');
}

export const ready = () => !!ctx && ctx.state === 'running';
