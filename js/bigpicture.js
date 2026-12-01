// LCARSv2 Big Picture (round 9). Loaded with css/bigpicture.css by the skin.json patch for the
// Big Picture window. The Steam menu and Quick Access menu are separate popup windows that
// Millennium does not inject into, so this hands them the same sheet. It finds them through
// Big Picture's controller navigation trees, each of which knows its window. Fails safe: a
// missing store or a refused window only skips that window.

const KEY = '__lcarsV2BigPicture';
const SHEET = new URL('../css/bigpicture.css', import.meta.url).href;

function skin(win) {
	try {
		const doc = win?.document;
		if (!doc?.head || doc.getElementById('lc-bigpicture')) return;
		const link = doc.createElement('link');
		link.id = 'lc-bigpicture';
		link.rel = 'stylesheet';
		link.href = SHEET;
		doc.head.appendChild(link);
	} catch (_) { /* window gone or refused */ }
}

function scan() {
	try {
		const ui = (window.opener || window).SteamUIStore?.WindowStore?.GamepadUIMainWindowInstance;
		for (const tree of ui?.m_FocusNavContext?.m_rgGamepadNavigationTrees || []) {
			let win = null;
			try { win = tree.Window; } catch (_) { /* unmounted tree */ }
			if (win && win !== window) skin(win);
		}
	} catch (_) { /* store not ready: next pass */ }
}

// The side menus are created with Big Picture and reused; a slow poll also catches ones made later.
if (!window[KEY]) {
	window[KEY] = setInterval(scan, 2000);
	scan();
}
