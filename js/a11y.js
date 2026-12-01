// Steam's own Accessibility and Library settings. No browser media query reports these, so
// they are read from Steam and handed to every window, and to the web view, as a CSS variable
// (--lc-calm, which css/calm.css keys on) and a class (lc-contrast, css/contrast.css).

const setting = key => {
	try { return (window.opener || window).settingsStore?.GetClientSetting?.(key)?.[0]; }
	catch (_) { return undefined; }
};
const steamCalm = () => !!(setting('accessibility_reduce_motion') || setting('library_low_perf_mode'));
export const highContrast = () => !!setting('accessibility_high_contrast_mode');
export const reduced = () => steamCalm() || !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches // Big Picture's window returns null;

const KEY = '__lcarsV2A11yTimer';
const MSG = 'lcars-a11y';
const docs = new Set([document]);

function paint(doc, calm, contrast) {
	const root = doc.documentElement;
	if (calm) root.style.setProperty('--lc-calm', '1');
	else root.style.removeProperty('--lc-calm');
	root.classList.toggle('lc-contrast', contrast);
}

export function trackDocument(doc) {
	docs.add(doc);
	paint(doc, reduced(), highContrast());
}

export function watchA11y() {
	clearInterval(window[KEY]);
	let view = null, sent = '';
	const state = () => JSON.stringify({ calm: reduced(), contrast: highContrast() });
	const send = () => { try { view?.PostMessage(MSG, state()); } catch (_) { /* no page in the view yet; it asks when one loads */ } };
	const onMessage = name => { if (name === `${MSG}?`) send(); };
	const tick = () => {
		const now = state();
		if (now !== sent) {
			sent = now;
			const { calm, contrast } = JSON.parse(now);
			for (const doc of docs) {
				if (doc.defaultView) paint(doc, calm, contrast);
				else docs.delete(doc); // its window closed
			}
			send();
		}
		let current = null;
		try { current = (window.opener || window).MainWindowBrowserManager?.m_browser || null; } catch (_) { return; }
		if (current === view || !current?.on) return;
		view?.off('message', onMessage);
		view = current;
		view.on('message', onMessage);
		send();
	};
	tick();
	window[KEY] = setInterval(tick, 1000);
}
