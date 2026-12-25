/**
 * Telling what a hand is doing from the wheel events it causes.
 *
 * A mouse wheel and two fingers on a trackpad arrive as the same event, and mean
 * different things over a photograph: one turns it larger, the other moves it, or
 * goes on to the next.
 */

/** The parts of a `WheelEvent` that say anything. */
export type Turn = Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'timeStamp'> & {
	/** Not in the standard, and in every browser. */
	wheelDeltaY?: number;
};

/** Without an event for this long, the fingers have left and what they threw has stopped. */
export const PAUSE_MS = 150;

const LINE = 16;
const PAGE = 800;

/** How far it turned, in pixels, whatever the browser counts in. */
export function pixels(turn: Turn): { x: number; y: number } {
	const unit = turn.deltaMode === 1 ? LINE : turn.deltaMode === 2 ? PAGE : 1;
	return { x: turn.deltaX * unit, y: turn.deltaY * unit };
}

/**
 * How much larger a pinch makes the photograph.
 *
 * Browsers send one as a wheel with Ctrl held, in small steps. A real wheel with
 * Ctrl really held takes large ones, so a step is never more than about a quarter.
 */
export function pinched(turn: Turn): number {
	return Math.exp(-Math.max(-25, Math.min(25, pixels(turn).y)) / 100);
}

/**
 * Whether it is a mouse wheel.
 *
 * It only goes up and down, and in notches: lines in Firefox, and elsewhere a
 * multiple of 120 in the older unit. For a trackpad that is not a multiple, or is
 * exactly three for each pixel. A mouse on a Mac has neither, but moves by parts
 * of a pixel.
 */
function isNotch({ deltaX, deltaY, deltaMode, wheelDeltaY }: Turn): boolean {
	if (deltaX !== 0 || deltaY === 0) return false;
	if (deltaMode !== 0) return true;
	if (!wheelDeltaY || wheelDeltaY === -3 * deltaY) return false;
	return wheelDeltaY % 120 === 0 || Math.abs(wheelDeltaY + 3 * deltaY) < Math.abs(deltaY) / 1000;
}

/**
 * Whether what is turning is a mouse wheel, decided once for each movement: one
 * event in the middle of a scroll can look like anything.
 */
export class WheelKind {
	#last = -Infinity;
	#mouse = false;

	isMouse(turn: Turn): boolean {
		if (turn.timeStamp - this.#last > PAUSE_MS) this.#mouse = isNotch(turn);
		else if (turn.deltaX !== 0) this.#mouse = false;
		this.#last = turn.timeStamp;
		return this.#mouse;
	}
}

/** How far two fingers move before it is the next photograph. */
export const SWIPE_PX = 80;

/**
 * Two fingers moving sideways, one photograph for each time they do.
 *
 * A trackpad goes on sending events for a second or so after the fingers have
 * left it, as though the page had been thrown. Counted like the rest, one flick
 * would go through half the collection. So once it has gone on, nothing counts
 * until it has been still, or has slowed down and then speeds up again, which
 * only a hand does.
 */
export class Swipe {
	#last = -Infinity;
	#x = 0;
	#y = 0;
	#spent = false;
	#fastest = 0;
	#slowest = 0;

	reset(): void {
		this.#x = this.#y = 0;
		this.#spent = false;
	}

	/** How far the photograph has been pulled, and whether that is far enough. */
	push(turn: Turn): { pulled: number; step: -1 | 0 | 1 } {
		const { x, y } = pixels(turn);
		if (turn.timeStamp - this.#last > PAUSE_MS) this.reset();
		this.#last = turn.timeStamp;

		if (this.#spent) {
			const speed = Math.abs(x);
			if (speed > this.#fastest) this.#fastest = this.#slowest = speed;
			this.#slowest = Math.min(this.#slowest, speed);
			const again = this.#slowest < this.#fastest / 3 && speed > this.#slowest * 2 + 6;
			if (!again) return { pulled: 0, step: 0 };
			this.reset();
		}

		this.#x += x;
		this.#y += y;
		if (Math.abs(this.#x) <= Math.abs(this.#y)) return { pulled: 0, step: 0 };
		if (Math.abs(this.#x) < SWIPE_PX) return { pulled: this.#x, step: 0 };

		this.#spent = true;
		this.#fastest = this.#slowest = Math.abs(x);
		return { pulled: 0, step: this.#x > 0 ? 1 : -1 };
	}
}
