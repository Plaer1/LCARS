const isMac = /^Mac/.test(navigator.platform) || /Macintosh/.test(navigator.userAgent);
const sheetId = 'lc-mac-controls';

export function installMacControls(doc) {
	if (!isMac || !doc.head || doc.getElementById(sheetId)) return;
	doc.documentElement.classList.add('lc-mac');
	const link = doc.createElement('link');
	link.id = sheetId;
	link.rel = 'stylesheet';
	link.href = new URL('../css/mac.css', import.meta.url).href;
	doc.head.append(link);
}
