// LCARSv2 library achievements helpers. The CSS (css/achievements.css) draws the panel,
// gauge and rows; this does what CSS cannot: tags rows from their text (unlocked or
// locked, RARE when the global unlock rate is under 5%) and the hidden-achievements box
// (classified), and fills the header gauge with Web Animations (length-scaled, ticked)
// once when the page opens.
// Round 7: ported to Steam's rebuilt page (utility-class markup). Steam's own names:
// AchievementsPageContainer, Unlocked (the gauge fill, sized by its parent's
// --grid-columns: "<unlocked>fr <locked>fr"), the achievement rows, the hidden box.
// Idempotent: install() stops any earlier copy first, and stop() removes every
// class, observer and animation it added.
import { reduced } from './a11y.js';

const KEY = '__lcarsV2AchievementsV1';
const OVERLAY = '.gioyPMOZttYFcnmgLnsWf'; // AchievementsPageContainer
const ROW = '.Cgo8G5L7D0oP0OHVGcq_D';
const HIDDEN = '._3rxHYJ-yn5HnVZXyo_UIr6'; // "31 hidden achievements" box
const BAR = '._3WOeX9PHv29FSw4EKlG77h'; // header gauge fill
const TAGS = ['lc-rare', 'lc-unlocked', 'lc-locked', 'lc-classified'];
const RARE_BELOW = 5;
const EASE = 'cubic-bezier(.2, .8, .2, 1)';

function tagRows(overlay) {
	for (const row of overlay.querySelectorAll(ROW)) {
		const texts = [...row.querySelectorAll('span')].map(s => s.textContent.trim());
		const pct = texts.find(t => /^<?\s*\d+(\.\d+)?\s*%$/.test(t)) ?? '';
		const unlocked = texts.some(t => /^unlocked\b/i.test(t));
		row.classList.toggle('lc-rare', !!pct && (pct.startsWith('<') || parseFloat(pct) < RARE_BELOW));
		row.classList.toggle('lc-unlocked', unlocked);
		row.classList.toggle('lc-locked', !unlocked);
	}
	for (const box of overlay.querySelectorAll(HIDDEN)) box.classList.add('lc-classified');
}

// The fill's share of the gauge: its parent's grid columns are "<unlocked>fr <locked>fr".
function fraction(bar) {
	const cols = (bar.parentElement?.style.getPropertyValue('--grid-columns') || '').match(/[\d.]+/g);
	if (!cols || cols.length < 2) return 0;
	const [a, b] = cols.map(Number);
	return a + b > 0 ? a / (a + b) : 0;
}

// Keyframes for a bar that ends at fraction f. Long bars get two stepped ticks
// (held values that jump) and a slight overshoot before settling.
function frames(f) {
	if (f < 0.5) return [{ transform: 'scaleX(0)', offset: 0, easing: EASE }, { transform: 'scaleX(1.03)', offset: 0.82, easing: EASE }, { transform: 'scaleX(1)', offset: 1 }];
	return [
		{ transform: 'scaleX(0)', offset: 0, easing: EASE },
		{ transform: `scaleX(${(f * 0.33).toFixed(3)})`, offset: 0.25, easing: 'steps(1, end)' },
		{ transform: `scaleX(${(f * 0.66).toFixed(3)})`, offset: 0.45, easing: 'steps(1, end)' },
		{ transform: `scaleX(${(f * 0.85).toFixed(3)})`, offset: 0.65, easing: EASE },
		{ transform: 'scaleX(1.03)', offset: 0.82, easing: EASE },
		{ transform: 'scaleX(1)', offset: 1 },
	];
}

export function install() {
	window[KEY]?.stop();

	let overlay = null;
	let rowObserver = null;
	let rowFrame = 0;
	let mountFrame = 0;
	const anims = new Set();
	const seenBars = new WeakSet();

	const playBar = (el) => {
		const f = Math.min(Math.max(fraction(el), 0), 1);
		if (!f || reduced()) return;
		const duration = (250 + f * 650) * (0.85 + Math.random() * 0.3);
		const anim = el.animate(frames(f), { duration, delay: 120, fill: 'backwards' });
		anims.add(anim);
		anim.onfinish = () => anims.delete(anim);
	};


	const scan = () => {
		rowFrame = 0;
		if (!overlay?.isConnected) return;
		tagRows(overlay);
		// The header gauge fills once, when the page opens (it sits at the top, in view).
		for (const bar of overlay.querySelectorAll(BAR)) {
			if (seenBars.has(bar)) continue;
			seenBars.add(bar);
			playBar(bar);
		}
	};

	// Timers, not requestAnimationFrame: rAF stalls while Steam reports the window hidden
	// or unfocused (round 7: nothing was tagged until the list scrolled).
	const scheduleScan = () => {
		if (!rowFrame) rowFrame = setTimeout(scan, 60);
	};

	// Follow the overlay as it mounts and unmounts; it sits deep in Steam's tree.
	const attach = () => {
		mountFrame = 0;
		const found = document.querySelector(OVERLAY);
		if (found === overlay) return;
		rowObserver?.disconnect();
		rowObserver = null;
		overlay = found;
		if (!overlay) return;
		rowObserver = new MutationObserver(scheduleScan);
		// Attributes too: React re-renders a row's className and drops the tags. Re-tagging
		// sets the same classes, which records no mutation, so this does not loop.
		rowObserver.observe(overlay, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] });
		scheduleScan();
	};

	const scheduleAttach = () => {
		if (!mountFrame) mountFrame = setTimeout(attach, 60);
	};

	const mountObserver = new MutationObserver(scheduleAttach);
	mountObserver.observe(document.body, { childList: true, subtree: true });

	const stop = () => {
		mountObserver.disconnect();
		rowObserver?.disconnect();
		clearTimeout(rowFrame);
		clearTimeout(mountFrame);
		for (const anim of anims) anim.cancel();
		anims.clear();
		for (const el of document.querySelectorAll(TAGS.map(t => '.' + t).join(', '))) el.classList.remove(...TAGS);
		overlay = null;
		rowObserver = null;
		if (window[KEY]?.stop === stop) delete window[KEY];
	};

	window[KEY] = { stop };
	attach();
}
