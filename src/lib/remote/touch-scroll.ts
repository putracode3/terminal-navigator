// xterm.js does not scroll on touch. This turns a finger's vertical movement
// into scrolling through a terminal's history, and through the box around it
// when the terminal is taller than the phone's screen. Sideways movement is
// left to the browser (`touch-action: pan-x`).

export interface ScrollTarget {
	lineHeight(): number;
	/** Both return how far it really went. */
	scrollLines(lines: number): number;
	scrollBox(pixels: number): number;
}

/** History lies above the box, so both are treated as one long column. */
export class TouchScroll {
	/** Movement not yet worth a whole line. */
	private rest = 0;

	constructor(private readonly target: ScrollTarget) {}

	/** Positive goes towards the newest output. `false` at the end. */
	by(pixels: number): boolean {
		if (pixels < 0) {
			const moved = this.target.scrollBox(pixels);
			return this.lines(pixels - moved) || moved !== 0;
		}
		const height = this.target.lineHeight();
		const lines = Math.trunc((this.rest + pixels) / height);
		const moved = this.target.scrollLines(lines);
		if (moved === lines && lines !== 0) {
			this.rest += pixels - lines * height;
			return true;
		}
		if (lines === 0 && this.target.scrollLines(1) === 1) {
			// There is a next line, just not enough movement for it yet.
			this.target.scrollLines(-1);
			this.rest += pixels;
			return true;
		}
		this.rest = 0;
		return this.target.scrollBox(pixels - moved * height) !== 0 || moved !== 0;
	}

	private lines(pixels: number): boolean {
		if (pixels === 0) return false;
		const height = this.target.lineHeight();
		this.rest += pixels;
		const lines = Math.trunc(this.rest / height);
		if (lines === 0) return true;
		this.rest -= lines * height;
		if (this.target.scrollLines(lines) === lines) return true;
		this.rest = 0;
		return false;
	}
}

const FLING_DECAY = 0.95;
const FLING_MIN_SPEED = 0.05; // px per ms

/** Follows one finger on `element`, and keeps going for a moment after a
 *  flick. Returns the function that stops listening. */
export function followTouch(element: HTMLElement, scroll: TouchScroll): () => void {
	let last: { y: number; time: number } | null = null;
	let speed = 0;
	let frame = 0;

	const start = (e: TouchEvent) => {
		cancelAnimationFrame(frame);
		speed = 0;
		last = e.touches.length === 1 ? { y: e.touches[0].clientY, time: e.timeStamp } : null;
	};
	const move = (e: TouchEvent) => {
		if (!last || e.touches.length !== 1) return;
		const y = e.touches[0].clientY;
		const distance = last.y - y;
		speed = distance / Math.max(1, e.timeStamp - last.time);
		last = { y, time: e.timeStamp };
		scroll.by(distance);
	};
	const end = (e: TouchEvent) => {
		// A finger that rested before lifting does not flick.
		if (!last || e.timeStamp - last.time > 50) speed = 0;
		last = null;
		let time = performance.now();
		const step = (now: number) => {
			const elapsed = now - time;
			time = now;
			speed *= FLING_DECAY ** (elapsed / 16);
			if (Math.abs(speed) > FLING_MIN_SPEED && scroll.by(speed * elapsed)) frame = requestAnimationFrame(step);
		};
		if (speed !== 0) frame = requestAnimationFrame(step);
	};

	element.addEventListener("touchstart", start, { passive: true });
	element.addEventListener("touchmove", move, { passive: true });
	element.addEventListener("touchend", end, { passive: true });
	return () => {
		cancelAnimationFrame(frame);
		element.removeEventListener("touchstart", start);
		element.removeEventListener("touchmove", move);
		element.removeEventListener("touchend", end);
	};
}
