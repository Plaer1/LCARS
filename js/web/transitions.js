// LCARSv2 web page transitions (S16): the personnel-status-report frame, the
// transporter load-in, the exit sweep for links that cannot cross-document
// transition, and the store hooks (review graph reveal, queue readout, sale
// event names). Plain script: no import or export, so it runs the same whether
// Millennium loads it as a classic or a module script. Re-running it stops the
// previous instance first. Reads only the DOM: never Steam's store getters.
(() => {
	const KEY = '__lcarsV2WebTransitionsV1';
	window[KEY]?.stop();

	const root = document.documentElement;
	// Steam's Reduce Motion / Low Performance / High Contrast settings live in the client: the
	// main window sends them (js/a11y.js). Remembered so a page knows before its first frame.
	const A11Y = 'lcars.a11y';
	const applyA11y = (s = {}) => {
		if (s.calm) root.style.setProperty('--lc-calm', '1');
		else root.style.removeProperty('--lc-calm');
		root.classList.toggle('lc-contrast', !!s.contrast);
	};
	const remembered = (() => { try { return JSON.parse(localStorage.getItem(A11Y)) || {}; } catch (_) { return {}; } })();
	applyA11y(remembered);
	const calm = !!remembered.calm || !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
	const VT = CSS.supports('view-transition-name: a') && 'onpageswap' in window;
	const STEAM_HOST = /(^|\.)(steampowered\.com|steamcommunity\.com)$/;
	const SEGMENTS = 12, LEAVE_MS = 240, FAILSAFE_MS = 1000, BEAM_MS = 1300; // LEAVE_MS: the power-down in web-motion.css
	const TRANSPORTER = false; // switched off (user, 2026-11-04: it looks bad); code kept for now

	const cleanups = [];

	// The message hook has one slot and the last caller wins, and Steam's store code registers
	// after this runs: hold the slot here and pass everything else on to its callbacks.
	const view = window.SteamClient?.BrowserView;
	if (view?.RegisterForMessageFromParent && window.self === window.top) {
		const native = view.RegisterForMessageFromParent, others = new Set();
		try {
			view.RegisterForMessageFromParent = fn => { others.add(fn); return { unregister: () => others.delete(fn) }; };
			const registration = native.call(view, (name, args) => {
				if (name !== 'lcars-a11y') { for (const fn of others) fn(name, args); return; }
				try { localStorage.setItem(A11Y, args); } catch (_) { /* a blocked store only costs the head start */ }
				applyA11y(JSON.parse(args));
			});
			view.PostMessageToParent?.('lcars-a11y?', '');
			cleanups.push(() => {
				registration?.unregister?.();
				view.RegisterForMessageFromParent = native;
				for (const fn of others) native.call(view, fn);
			});
		} catch (_) {
			// Some views refuse the hook ("Unknown method", seen on store pages): keep Steam's own
			// slot, and take the settings from the remembered copy only.
			view.RegisterForMessageFromParent = native;
		}
	}
	const on = (target, type, fn, opts) => {
		target.addEventListener(type, fn, opts);
		cleanups.push(() => target.removeEventListener(type, fn, opts));
	};
	let frame = null, readout = null, readoutPos = '', leaveTimers = [], queued = 0;
	const io = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
		for (const en of entries) if (en.isIntersecting) { io.unobserve(en.target); graphStart(en.target); }
	}, { threshold: 0.25 }) : null;

	const setText = (el, text) => { if (el && el.textContent !== text) el.textContent = text; };

	// ---------------------------------------------------------------- frame

	// Title from document.title, shortened; ID is the page's own Steam ID, else none.
	const frameText = () => {
		const app = /\/app\/(\d+)/.exec(location.pathname);
		let name = document.title.trim()
			.replace(/^Welcome to Steam$/i, 'Store front')
			.replace(/^Steam Community$/i, 'Community')
			.replace(/^Steam Community :: /i, '')
			.replace(/\s*(:: Steam Community|on Steam|\| Steam|- Steam)$/i, '')
			.trim();
		if (name.length > 26) name = name.slice(0, 25).trimEnd() + '…';
		// Real numbers only (user rule): the page's own Steam ID (app, package, bundle, profile,
		// group, workshop item), or the profile's Steam ID from the page; none on pages without one.
		const real = app || /\/(?:sub|bundle|profiles|gid)\/(\d+)/.exec(location.pathname) || /[?&]id=(\d+)/.exec(location.search);
		return { name: name || 'Steam', id: real ? real[1] : String(window.g_rgProfileData?.steamid || '') };
	};

	const buildFrame = () => {
		const f = document.createElement('div');
		f.id = 'lc-web-frame';
		f.setAttribute('aria-hidden', 'true');
		// The bottom rail is a row of segments (css/web-frame.css): a lavender cap, a peach code
		// block, the steel bar carrying the page name, a coral end cap.
		f.innerHTML = '<div class="lc-web-rail lc-web-top"><span class="lc-web-title"><span class="lc-web-name"></span><span class="lc-web-id"></span></span><i class="lc-web-channel"></i></div>'
			+ '<div class="lc-web-rail lc-web-bottom"><i class="lc-wb-cap"></i><b class="lc-wb-code"><span class="lc-web-id"></span></b>'
			+ '<span class="lc-wb-bar"><span class="lc-wb-status">LCARS access</span><span class="lc-web-name"></span></span><i class="lc-wb-end"></i></div><i class="lc-web-sweep"></i>';
		return f;
	};

	const paintFrame = () => {
		if (!frame) return;
		const { name, id } = frameText();
		frame.querySelectorAll('.lc-web-name').forEach(el => setText(el, name));
		frame.querySelectorAll('.lc-web-id').forEach(el => setText(el, id));
		// The page code for panel labels in CSS (record headers, the personnel record rail):
		// content: var(--lc-code) needs a quoted string.
		const code = `"${id}"`;
		if (root.style.getPropertyValue('--lc-code') !== code) root.style.setProperty('--lc-code', code);
	};

	// ------------------------------------------------------------ load-in

	// Transporter (user, round 6): the page materialises out of a sparkle column
	// inside the frame instead of sliding in. CSS in web-motion.css; the overlay
	// and the class go after BEAM_MS, so content is never held back longer.
	const beam = () => {
		const b = document.createElement('div');
		b.id = 'lc-beam';
		b.setAttribute('aria-hidden', 'true');
		document.body.append(b);
		root.classList.add('lc-beaming');
		const t = setTimeout(() => { b.remove(); root.classList.remove('lc-beaming'); }, BEAM_MS);
		cleanups.push(() => { clearTimeout(t); b.remove(); root.classList.remove('lc-beaming'); });
	};

	// ----------------------------------------------------------- exit sweep

	const clearLeave = () => {
		leaveTimers.forEach(clearTimeout);
		leaveTimers = [];
		root.classList.remove('lc-leaving');
	};

	const sameDocument = url => url.href.split('#')[0] === location.href.split('#')[0];

	on(document, 'click', e => {
		// Live, not the load-time copy: the main window's settings can arrive after the page loads (round 8).
		const still = root.style.getPropertyValue('--lc-calm') === '1' || !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
		if (still || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
		const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
		if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download') || a.closest('form')) return;
		let url;
		try { url = new URL(a.href); } catch { return; }
		if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !STEAM_HOST.test(url.hostname) || sameDocument(url)) return;
		if (VT && url.origin === location.origin) return; // the browser transitions this one
		e.preventDefault();
		clearLeave();
		root.classList.add('lc-leaving');
		leaveTimers = [
			setTimeout(() => { location.href = url.href; }, LEAVE_MS),
			setTimeout(clearLeave, FAILSAFE_MS),
		];
	});

	// ------------------------------------------------- review graph (S25)
	// Each graph replays its reveal once, on first entry into view. Per-load jitter
	// follows the bar-fill rule: duration x0.85-1.15, delay 0-120 ms, same for both panels.
	// CSS reads --lc-graph-dur and --lc-graph-delay on each panel (see store-reviews-graph.css).

	const jitter = { dur: 0.85 + Math.random() * 0.3, delay: Math.random() * 120 };

	function graphStart(g) {
		g.classList.add('lc-graph-go');
		for (const p of g.querySelectorAll(':scope > ._1FOq8Z-HYOo-')) {
			const last = p.classList.contains('Cbt2Mrm2GWw-');
			p.style.setProperty('--lc-graph-dur', Math.round((last ? 430 : 520) * jitter.dur) + 'ms');
			p.style.setProperty('--lc-graph-delay', Math.round((last ? 90 : 0) + jitter.delay) + 'ms');
		}
	}

	const scanGraphs = () => {
		if (!io || calm) return;
		for (const g of document.querySelectorAll('.EpJ2bqGTew8-:not([data-lc-graph])')) {
			g.dataset.lcGraph = '1';
			io.observe(g);
		}
	};

	// --------------------------------------------------- queue readout (S11)
	// "Next in Queue (N REMAINING)": position is 12 - N, shown as 07 / 12 with a
	// 12-segment strip. Rebuilt only when the position changes.

	const queueReadout = () => {
		const ctn = document.querySelector('body.app #queueCtn.in_queue');
		const m = ctn && /\((\d+)\s+REMAINING\)/i.exec(ctn.textContent || '');
		if (!m) {
			readout?.remove();
			readout = null;
			readoutPos = '';
			return;
		}
		const pos = SEGMENTS - Math.min(SEGMENTS, Number(m[1]));
		if (!readout) {
			readout = document.createElement('div');
			readout.className = 'lc-queue-readout';
			readout.setAttribute('aria-hidden', 'true');
		}
		if (readoutPos !== String(pos)) {
			readoutPos = String(pos);
			const segs = Array.from({ length: SEGMENTS }, (_, i) => `<i class="lc-queue-seg${i < pos ? ' lc-done' : ''}"></i>`).join('');
			readout.innerHTML = `<b>${String(pos).padStart(2, '0')} / ${SEGMENTS}</b><span class="lc-queue-strip">${segs}</span>`;
		}
		if (!readout.isConnected) (ctn.querySelector('#queueActionsCtn') || ctn).after(readout);
	};

	// ------------------------------------------------------ sale event (S13)
	// The sale hero carries its event name in data-lc-event; store-sale.css shows it on the rail.

	const saleEvent = () => {
		if (!document.body.classList.contains('sale_page_background')) return;
		const hero = document.querySelector('.SaleBackground > .Pb0e9y8A1NQ-[style*="url("], .SaleBackground > .fNzGZCCbi6w-');
		if (!hero) return;
		const name = document.title.replace(/^Steam\s+/i, '').replace(/\s*(on Steam|\| Steam|- Steam)$/i, '').trim().slice(0, 40)
			|| [...hero.querySelectorAll('img[alt]')].map(i => i.alt.trim()).find(Boolean) || '';
		if (name && hero.dataset.lcEvent !== name) hero.dataset.lcEvent = name;
	};

	// -------------------------------------------------------------- wiring

	// Background art as a sensor screen (user note 32, round 7): on the pages ATOMS greyscaled
	// (community pages with hub art, except profile landing pages; store app pages, upcoming,
	// cart, the seasonal front page, sale pages and the personal calendar) Steam's picture is
	// run through an edge filter into palette line art, and css/web-lineart.css lays a grid,
	// scales, corner brackets, labels and a scan line over it, all behind the page. The filter
	// is SVG because CSS can't detect edges. Round 7 (user: "way too noisy"): the picture is
	// blurred hard first so texture, JPEG blocks and gradients vanish and only shape boundaries
	// survive. Overhaul (parent decision, 2026-11-25): Steam's backgrounds are dark and soft, so
	// the denoised picture is stretched by its own 2nd-98th luminance percentiles (measured on a
	// small canvas, see tuneArt; stretching after the denoise, not before, so no banding), blurred
	// lightly again to smooth the 8-bit steps the stretch magnifies, and the edges are a Sobel
	// gradient magnitude (continuous lines, where a 3x3 Laplacian gave dotted ones). A hard cut-off
	// makes a pixel a line or nothing, a morphological close then open joins broken strokes and
	// drops specks, the lines take the palette's lavender and a 0.7px blur. A picture whose
	// percentile range is under 20 levels counts as featureless and gets no stretch: the grid
	// and readouts carry the screen. #lc-edges-strong (busy collages) keeps the round 7 recipe.
	const ART_STORE = /^\/(app\/|explore\/upcoming|cart(\/|$)|sale\/|specials|personalcalendar|category\/|news\/(app|group)\/.+\/view\/)/;
	// Returns the element that carries the picture, or the picture's address, or null.
	const artSource = () => {
		const { host, pathname: p } = location;
		if (host === 'steamcommunity.com') {
			if (/^\/(id|profiles)\/[^/]+\/?$/.test(p)) return null; // profiles show their own art untouched
			return document.querySelector('.apphub_background[style*="url("]');
		}
		if (host !== 'store.steampowered.com') return null;
		const seasonal = p === '/' && document.body.classList.contains('seasonal_sale');
		if (!ART_STORE.test(p) && !seasonal) return null;
		if (/^\/specials/.test(p)) return 'none'; // no page art: the screen runs bare, its bands are drawn below
		const named = document.querySelector('.game_page_background[style*="url("], .SaleBackground [style*="url("], .personal_calendar_background[style*="url("]');
		// App pages in the client carry no background element: use the app's background picture
		// by its address, the one the community hub shows (no picture: the screen shows bare).
		const app = !named && /^\/app\/(\d+)/.exec(p);
		if (app) return `https://store.fastly.steamstatic.com/images/storepagebackground/app/${app[1]}`;
		if (named) return named;
		if (!(seasonal || /^\/(cart|news\/|category\/)/.test(p))) return null;
		// The cart, event pages, genre hubs (/category/strategy/) and the seasonal front page put their art on
		// hashed elements: the first wide one at the top of the page (lower wide pictures are content: banners,
		// news). A genre hub's is the lead game's background, about 550 px wide behind the hub title.
		const minW = /^\/category\//.test(p) ? 400 : innerWidth * 0.6;
		return [...document.querySelectorAll('[style*="background-image"][style*="url("]')]
			.find(e => e.offsetWidth >= minW && e.getBoundingClientRect().top + scrollY < 300) || null;
	};
	let artDefs = null, artScreen = null, artTuned = '';
	// Luminance percentiles of the background picture, for the stretch in #lc-edges. The drawn
	// address usually has no CORS header; the app's copy on the shared CDN is the same picture
	// and has one. Any failure (no CORS, no picture) leaves the stretch at identity.
	const tuneArt = async url => {
		const app = /storepagebackground\/app\/(\d+)/.exec(url) || /\/app\/(\d+)/.exec(location.pathname);
		const urls = [url, app && `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${app[1]}/page_bg_generated_v6b.jpg`].filter(Boolean);
		let slope = 1, intercept = 0, info = null;
		for (const u of urls) {
			try {
				const img = new Image();
				img.crossOrigin = 'anonymous';
				img.src = u;
				await img.decode();
				const c = document.createElement('canvas');
				c.width = 128;
				c.height = Math.max(1, Math.round(128 * img.naturalHeight / img.naturalWidth));
				const x = c.getContext('2d');
				x.drawImage(img, 0, 0, c.width, c.height);
				const d = x.getImageData(0, 0, c.width, c.height).data, hist = new Array(256).fill(0);
				for (let i = 0; i < d.length; i += 4) hist[Math.round(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2])]++;
				const n = d.length / 4;
				let acc = 0, lo = 0, hi = 255;
				for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc < n * 0.02) lo = v + 1; if (acc < n * 0.98) hi = v + 1; }
				if (hi - lo >= 20) { slope = Math.min(6, 255 / (hi - lo)); intercept = -lo / 255 * slope; }
				info = { w: img.naturalWidth, h: img.naturalHeight, lo, hi };
				break;
			} catch (_) { /* no CORS or no picture: try the next copy, else no stretch */ }
		}
		if (artTuned !== url) return; // the page moved on to another picture meanwhile
		artDefs?.querySelectorAll(':is(#lc-edges, #lc-edges-contour) .lc-stretch > *').forEach(f => { f.setAttribute('slope', String(slope)); f.setAttribute('intercept', String(intercept)); });
		labelScreen(url, info);
	};
	// Screen readouts, real numbers only (user rule): the art's source app, its pixel size and its
	// 2nd-98th percentile luminance (what the edge filter was tuned to). Words alone until known.
	const labelScreen = (url, info) => {
		if (!artScreen) return;
		const app = /\/apps?\/(\d+)/.exec(url || '');
		const set = (k, t) => { const e = artScreen.querySelector(`.lc-la-label.lc-${k}`); if (e && e.textContent !== t) e.textContent = t; };
		set('a', app ? `Art source ${app[1]}` : 'Art source');
		set('b', info ? `Frame ${info.w} x ${info.h}` : 'Frame');
		set('c', info ? `Luma ${info.lo}-${info.hi}` : 'Luma');
	};
	const buildScreen = () => {
		if (artScreen?.isConnected) return;
		artScreen = document.createElement('div');
		artScreen.id = 'lc-lineart';
		artScreen.setAttribute('aria-hidden', 'true');
		artScreen.innerHTML = '<div class="lc-la-art"></div><div class="lc-la-grid"></div><div class="lc-la-scale lc-la-y"></div><div class="lc-la-scale lc-la-x"></div>'
			+ '<i class="lc-la-corner lc-tl"></i><i class="lc-la-corner lc-tr"></i><i class="lc-la-corner lc-bl"></i><i class="lc-la-corner lc-br"></i><div class="lc-la-scan"></div>'
			+ '<span class="lc-la-label lc-a"></span><span class="lc-la-label lc-b"></span><span class="lc-la-label lc-c"></span>';
		document.body.prepend(artScreen);
		labelScreen(artTuned, null);
		cleanups.push(() => artScreen?.remove());
	};
	// Event pages: marks that css/store-news.css would otherwise test with :has([style*=…]). A :has()
	// argument on the style attribute makes Chrome re-check every :has() anchor up to <html> on each
	// inline-style change, then restyle the whole page (the store search page hung for minutes while
	// Steam's tag filter hid its 429 rows). toggleAttribute with a force only writes on a change.
	const EVENT = 'body.partner_events:not(.events_hub) [data-featuretarget="event-calendar"] > div > div:has(.EventDetail)';
	const markEvent = () => {
		if (!document.body.classList.contains('partner_events')) return;
		document.querySelectorAll(`${EVENT} > div:nth-child(2)`).forEach(b => b.toggleAttribute('data-lc-noart', !b.querySelector('[style*="url("]')));
		document.querySelectorAll(`${EVENT} > div:last-child:not(:has(.EventDetail)) div[class] > div[style*="avatars"]`).forEach(a => a.parentElement.toggleAttribute('data-lc-avatars', true));
	};
	const lineArt = () => {
		markEvent();
		// css/store-sale.css keys ~116 rules on body.lc-sale instead of body:has(.SaleBackground): that :has()
		// re-scanned the whole page on every forced restyle (body:has(#lc-lineart) in css/web-lineart.css became :not(#lc-specificity), which keeps the ID weight) (store search: ~33 ms per filter row, ~30 s load).
		document.body?.classList.toggle('lc-sale', !!document.querySelector('.SaleBackground'));
		document.body?.classList.toggle('lc-charts', !!document.querySelector('.SteamChartsShell')); // css/store-side.css, same reason
		const root = document.documentElement;
		const found = artSource();
		const el = typeof found === 'string' ? null : found;
		const m = el ? /url\(\s*["']?([^"')]+)/.exec(el.style.backgroundImage) : found && [, found];
		if (!m) {
			// No picture: a flat page stays flat black (slice B, user: "a lot of it's gonna be flat").
			if (root.classList.contains('lc-lineart')) { root.classList.remove('lc-lineart'); artScreen?.remove(); }
			return;
		}
		const src = m[1] === 'none' ? 'none' : `url("${m[1]}")`;
		// Sale-renderer pages (the specials page) paint section bands from empty picture boxes:
		// wide ones become line art in place (css/web-lineart.css); small ones are capsules.
		if (src === 'none') document.querySelectorAll('.SaleBackground :empty:not([data-lc-band])').forEach(b => {
			if (b.offsetWidth >= 600 && getComputedStyle(b).backgroundImage.includes('url(')) b.dataset.lcBand = '';
		});
		if (root.style.getPropertyValue('--lc-art-src') !== src) root.style.setProperty('--lc-art-src', src);
		if (src !== 'none' && artTuned !== m[1]) { artTuned = m[1]; tuneArt(m[1]); }
		// Mark the picture's element, and any other wide copy of the same picture (event pages
		// paint the hero twice), so the screen alone draws it.
		document.querySelectorAll('[data-lc-art], [style*="url("]').forEach(e => {
			const on = !!el && (e === el || (e.style.backgroundImage === el.style.backgroundImage && e.offsetWidth >= innerWidth * 0.5));
			if (on !== ('lcArt' in e.dataset)) { if (on) e.dataset.lcArt = ''; else delete e.dataset.lcArt; }
		});
		root.classList.add('lc-lineart');
		if (!artDefs?.isConnected) {
			artDefs = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
			artDefs.setAttribute('aria-hidden', 'true');
			artDefs.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
			const sobel = (k, r) => `<feConvolveMatrix in="g" order="3" kernelMatrix="${k}" edgeMode="duplicate" preserveAlpha="true" result="${r}"/>`;
			artDefs.innerHTML = `<filter id="lc-edges" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">
				<feGaussianBlur stdDeviation="3.5"/>
				<feColorMatrix type="saturate" values="0"/>
				<feComponentTransfer class="lc-stretch"><feFuncR type="linear" slope="1" intercept="0"/><feFuncG type="linear" slope="1" intercept="0"/><feFuncB type="linear" slope="1" intercept="0"/></feComponentTransfer>
				<feGaussianBlur stdDeviation="1" result="g"/>
				${sobel('-1 0 1 -2 0 2 -1 0 1', 'gx1')}${sobel('1 0 -1 2 0 -2 1 0 -1', 'gx2')}${sobel('-1 -2 -1 0 0 0 1 2 1', 'gy1')}${sobel('1 2 1 0 0 0 -1 -2 -1', 'gy2')}
				<feComposite in="gx1" in2="gx2" operator="arithmetic" k2="1" k3="1" result="gx"/>
				<feComposite in="gy1" in2="gy2" operator="arithmetic" k2="1" k3="1" result="gy"/>
				<feComposite in="gx" in2="gy" operator="arithmetic" k2="1" k3="1"/>
				<feColorMatrix type="luminanceToAlpha"/>
				<feComponentTransfer><feFuncA type="linear" slope="60" intercept="-9.6"/></feComponentTransfer>
				<feMorphology operator="dilate" radius="2"/><feMorphology operator="erode" radius="2"/>
				<feMorphology operator="erode" radius="1"/><feMorphology operator="dilate" radius="1" result="lines"/>
				<feFlood style="flood-color: var(--lc-lavender)"/>
				<feComposite in2="lines" operator="in"/>
				<feGaussianBlur stdDeviation="0.7"/>
			</filter>
			<filter id="lc-edges-contour" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">
				<feGaussianBlur stdDeviation="8"/>
				<feColorMatrix type="saturate" values="0"/>
				<feComponentTransfer class="lc-stretch"><feFuncR type="linear" slope="1" intercept="0"/><feFuncG type="linear" slope="1" intercept="0"/><feFuncB type="linear" slope="1" intercept="0"/></feComponentTransfer>
				<feComponentTransfer><feFuncR type="discrete" tableValues="0 0.5 1"/><feFuncG type="discrete" tableValues="0 0.5 1"/><feFuncB type="discrete" tableValues="0 0.5 1"/></feComponentTransfer>
				<feConvolveMatrix order="3" kernelMatrix="0 -1 0 -1 4 -1 0 -1 0" edgeMode="duplicate" preserveAlpha="true"/>
				<feColorMatrix type="luminanceToAlpha"/>
				<feComponentTransfer result="lines"><feFuncA type="linear" slope="30" intercept="-1.5"/></feComponentTransfer>
				<feFlood style="flood-color: var(--lc-lavender)"/>
				<feComposite in2="lines" operator="in"/>
				<feGaussianBlur stdDeviation="0.6"/>
			</filter>
			<filter id="lc-edges-strong" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">
				<feGaussianBlur stdDeviation="3"/>
				<feColorMatrix type="saturate" values="0"/>
				<feConvolveMatrix order="3" kernelMatrix="-1 -1 -1 -1 8 -1 -1 -1 -1" edgeMode="duplicate" preserveAlpha="true"/>
				<feColorMatrix type="luminanceToAlpha"/>
				<feComponentTransfer result="lines"><feFuncA type="linear" slope="60" intercept="-2.7"/></feComponentTransfer>
				<feFlood style="flood-color: var(--lc-lavender)"/>
				<feComposite in2="lines" operator="in"/>
				<feGaussianBlur stdDeviation="0.7"/>
			</filter>`;
			document.body.append(artDefs);
			cleanups.push(() => artDefs?.remove());
		}
		buildScreen();
	};

	// Store front sections (user: "bare minimum"): each record group gets its own palette
	// colour in turn and a console code on its bracket foot (css/store.css), the way LCARS
	// screens number their panels. Codes come from the title, so a group keeps its code.
	const GROUP = ['--lc-peach', '--lc-lavender', '--lc-lilac', '--lc-coral', '--lc-steel', '--lc-gold'];
	const storeGroups = () => {
		if (location.host !== 'store.steampowered.com' || location.pathname !== '/') return;
		const groups = document.querySelectorAll('.home_pagecontent_ctn, #home_maincap_v7 > .home_cluster_ctn');
		groups.forEach((g, i) => {
			const title = (g.querySelector('.home_title_ctn, .title_grid, .tW10-at9cMc-, .WidgetHeaderCtn')?.textContent || '').trim().replace(/\s+/g, ' ');
			const code = String(i + 1).padStart(2, '0'); // the group's real position on the page
			if (g.dataset.lcCode === code) return;
			g.dataset.lcCode = code;
			g.style.setProperty('--lc-group', `var(${GROUP[i % GROUP.length]})`);
		});
	};

	// Sliding cards (round 10): css/web-motion.css docks each card as it mounts. A card mounted
	// below the fold would dock where nobody sees it (server-drawn ones often finish before this
	// script runs), so it waits hidden with no entrance (lc-dock-later) until it scrolls into view;
	// removing the class starts the entrance over, with the others arriving with it.
	// Keep DOCK in step with the card list in web-motion.css.
	const DOCK = '.blotter_block, .store_capsule:not(.carousel__slide *), .tab_item, .carousel__slide, #search_resultsRows > a, body.app .page_content > .leftcol > *, body.app .page_content > .rightcol > *, .apphub_Card, .market_listing_row_link, .market_listing_row:not(.market_listing_row_link > *), .badge_row, .friend_block_v2, .group_block, .workshopItem, .profile_media_item';
	const dockIo = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
		// Top-left first among those arriving together, at most four steps (160 ms) apart: a well
		// scrolled into view must not sit empty while the later steps wait (round 10 film).
		const seen = entries.filter(en => en.isIntersecting)
			.sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top || a.boundingClientRect.left - b.boundingClientRect.left);
		seen.forEach((en, i) => {
			dockIo.unobserve(en.target);
			en.target.style.setProperty('--lc-i', String(Math.min(4, i)));
			en.target.classList.remove('lc-dock-later');
		});
	}) : null;
	const dockLater = () => {
		if (!dockIo || root.style.getPropertyValue('--lc-calm') === '1') return;
		const fresh = [...document.querySelectorAll(DOCK)].filter(n => !n.dataset.lcDock);
		if (!fresh.length) return;
		const H = innerHeight, tops = fresh.map(n => n.getBoundingClientRect().top); // every read, then every write
		fresh.forEach((n, k) => {
			n.dataset.lcDock = '1';
			if (tops[k] > H) { n.classList.add('lc-dock-later'); dockIo.observe(n); }
		});
	};
	cleanups.push(() => {
		dockIo?.disconnect();
		document.querySelectorAll('.lc-dock-later').forEach(n => n.classList.remove('lc-dock-later'));
	});

	const runHooks = () => {
		queued = 0;
		paintFrame();
		queueReadout();
		saleEvent();
		scanGraphs();
		lineArt();
		storeGroups();
		dockLater();
	};

	const schedule = () => { if (!queued) queued = requestAnimationFrame(runHooks); };

	// Page clicks, as sound names for the main window (js/sound.js), which plays them only if
	// the UI sounds setting is on. First match wins.
	const SFX = [
		['.home_tab_button, .apphub_sectionTab', 'tab'],
		['.arrow, [class*="carousel__back-button"], [class*="carousel__next-button"]', 'step'],
		['.carousel_thumbs > *, .carousel__dot', 'tick'],
		['.modalContentLink', 'open'],
		['#modalContentDismiss', 'close'],
		['.btnv6_white_transparent, .btnv6_blue_hoverfade, .btn_small_tall, .btn_medium, .btn_grey_grey', 'select'],
		['button, [role="button"], a', 'link'],
	];
	const sfx = event => {
		for (const [selector, kind] of SFX) {
			if (!event.target.closest?.(selector)) continue;
			window.SteamClient?.BrowserView?.PostMessageToParent?.('lcars-sfx', kind);
			return;
		}
	};

	const init = () => {
		if (window.self === window.top) on(window, 'click', sfx);
		if (!calm) root.classList.add('lc-anim');
		// A page in a modal's iframe already sits inside the modal's own frame.
		if (window.self === window.top) {
			root.classList.add('lc-framed');
			frame = buildFrame();
			document.body.prepend(frame);
		}
		if (!calm && TRANSPORTER) beam();
		// Tell the Steam window this page has its frame up (it holds a curtain over the
		// library until then; see webSlide in js/ops-motion.js).
		window.SteamClient?.BrowserView?.PostMessageToParent?.('lcars-page-ready', '');
		runHooks();

		const mo = new MutationObserver(schedule);
		mo.observe(document.body, { childList: true, subtree: true, characterData: true });
		mo.observe(document.head, { childList: true, subtree: true, characterData: true });
		cleanups.push(() => mo.disconnect());

		on(window, 'pageshow', clearLeave);
		if (VT) on(window, 'pageswap', e => { root.dataset.lcVt = e.viewTransition ? 'on' : 'off'; clearLeave(); });
	};

	const stop = () => {
		cleanups.splice(0).forEach(fn => fn());
		io?.disconnect();
		clearLeave();
		frame?.remove();
		frame = null;
		readout?.remove();
		readout = null;
		readoutPos = '';
		root.classList.remove('lc-framed', 'lc-anim', 'lc-leaving');
	};

	window[KEY] = { stop };
	if (document.readyState === 'loading') on(document, 'DOMContentLoaded', init, { once: true });
	else init();
})();
