// Svelte action: a themed tooltip (components.md → Tooltip, v3.17) in place of
// the native `title` bubble, which is slow, unstyled and ignores the theme.
//
//   <button use:tooltip={"Hide sidebar (Ctrl+B)"}>
//
// One shared element lives in <body> (so no ancestor's overflow/transform can
// clip it, and `--z-tooltip` stacks it above modals). WCAG 1.4.13: it is
// dismissable (Escape, click, blur), hoverable (the pointer may travel onto
// it) and persistent (it does not time out). The tooltip is a *description*:
// the trigger keeps its own accessible name, and gets aria-describedby while
// the tooltip is up.

const SHOW_DELAY_MS = 500; // first tooltip after hover
const HIDE_GRACE_MS = 120; // lets the pointer cross the gap onto the tooltip
const WARM_MS = 600; // after one hides, the next shows instantly for this long
const GAP_PX = 6; // token-exempt: JS layout offset between anchor and bubble
const EDGE_PX = 8; // token-exempt: minimum distance from the viewport edge

let el: HTMLDivElement | null = null;
let seq = 0;
let owner: HTMLElement | null = null;
let hideTimer: ReturnType<typeof setTimeout> | undefined;
let lastHiddenAt = 0;

// One Escape listener, attached only while a tooltip is open — not one per
// trigger — so idle buttons add nothing to `window`.
function onEscape(e: KeyboardEvent) {
	if (e.key === "Escape") hideNow();
}

function ensureEl(): HTMLDivElement {
	if (el) return el;
	el = document.createElement("div");
	el.className = "tn-tooltip";
	el.setAttribute("role", "tooltip");
	el.addEventListener("mouseenter", () => clearTimeout(hideTimer));
	el.addEventListener("mouseleave", () => hideNow());
	document.body.appendChild(el);
	return el;
}

function place(anchor: HTMLElement, bubble: HTMLElement) {
	const a = anchor.getBoundingClientRect();
	const b = bubble.getBoundingClientRect();
	let left = a.left + a.width / 2 - b.width / 2;
	left = Math.max(EDGE_PX, Math.min(left, window.innerWidth - b.width - EDGE_PX));
	// Below the anchor by default (the title bar is at the top of the window);
	// flip above only when there is no room underneath.
	let top = a.bottom + GAP_PX;
	if (top + b.height > window.innerHeight - EDGE_PX) top = Math.max(EDGE_PX, a.top - GAP_PX - b.height);
	bubble.style.left = `${Math.round(left)}px`;
	bubble.style.top = `${Math.round(top)}px`;
}

function showNow(anchor: HTMLElement, text: string) {
	clearTimeout(hideTimer);
	if (owner && owner !== anchor) owner.removeAttribute("aria-describedby");
	const bubble = ensureEl();
	bubble.id = bubble.id || `tn-tooltip-${++seq}`;
	bubble.textContent = text;
	bubble.dataset.open = "true";
	owner = anchor;
	window.addEventListener("keydown", onEscape);
	anchor.setAttribute("aria-describedby", bubble.id);
	place(anchor, bubble);
}

function hideNow() {
	clearTimeout(hideTimer);
	if (!el || el.dataset.open !== "true") return;
	delete el.dataset.open;
	window.removeEventListener("keydown", onEscape);
	el.textContent = "";
	owner?.removeAttribute("aria-describedby");
	owner = null;
	lastHiddenAt = Date.now();
}

function focusVisible(node: HTMLElement): boolean {
	try {
		return node.matches(":focus-visible");
	} catch {
		return true; // engine without :focus-visible — err towards showing
	}
}

export function tooltip(node: HTMLElement, initial: string | undefined) {
	let text = initial;
	let showTimer: ReturnType<typeof setTimeout> | undefined;

	function schedule() {
		clearTimeout(showTimer);
		if (!text) return;
		const warm = Date.now() - lastHiddenAt < WARM_MS || owner !== null;
		if (warm) showNow(node, text);
		else showTimer = setTimeout(() => text && showNow(node, text), SHOW_DELAY_MS);
	}
	function cancelAndHide(graceful: boolean) {
		clearTimeout(showTimer);
		if (owner !== node) return;
		if (graceful) {
			clearTimeout(hideTimer);
			hideTimer = setTimeout(hideNow, HIDE_GRACE_MS);
		} else hideNow();
	}

	const onEnter = () => schedule();
	const onLeave = () => cancelAndHide(true);
	const onFocus = () => {
		if (!text || !focusVisible(node)) return;
		clearTimeout(showTimer);
		showNow(node, text); // keyboard users get it at once, no hover delay
	};
	const onBlur = () => cancelAndHide(false);
	const onDown = () => cancelAndHide(false); // a click is the user acting, not reading

	node.addEventListener("mouseenter", onEnter);
	node.addEventListener("mouseleave", onLeave);
	node.addEventListener("focus", onFocus);
	node.addEventListener("blur", onBlur);
	node.addEventListener("pointerdown", onDown);

	return {
		update(next: string | undefined) {
			text = next;
			if (owner === node) {
				if (text) showNow(node, text);
				else hideNow();
			}
		},
		destroy() {
			clearTimeout(showTimer);
			if (owner === node) hideNow();
			node.removeEventListener("mouseenter", onEnter);
			node.removeEventListener("mouseleave", onLeave);
			node.removeEventListener("focus", onFocus);
			node.removeEventListener("blur", onBlur);
			node.removeEventListener("pointerdown", onDown);
		},
	};
}

/** Test hook: drop the shared element and timers so each test starts clean. */
export function resetTooltipForTests() {
	clearTimeout(hideTimer);
	window.removeEventListener("keydown", onEscape);
	el?.remove();
	el = null;
	owner = null;
	lastHiddenAt = 0;
}
