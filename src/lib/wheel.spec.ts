import { describe, expect, it } from 'vitest';
import { pinched, Swipe, WheelKind, type Turn } from './wheel';

const turn = (timeStamp: number, deltaX: number, deltaY = 0, more: Partial<Turn> = {}): Turn => ({
	deltaX,
	deltaY,
	deltaMode: 0,
	timeStamp,
	wheelDeltaY: -3 * deltaY,
	...more
});

describe('telling a mouse wheel from a trackpad', () => {
	const isMouse = (deltaY: number, more: Partial<Turn>) =>
		new WheelKind().isMouse(turn(0, 0, deltaY, more));

	it.each([
		['Chrome on Windows', 100, { wheelDeltaY: -120 }],
		['two notches at once', 200, { wheelDeltaY: -240 }],
		['Firefox', 3, { deltaMode: 1, wheelDeltaY: -120 }],
		['a Mac', 4.000244140625, { wheelDeltaY: -12 }]
	])('knows a mouse from %s', (_, deltaY, more) => expect(isMouse(deltaY, more)).toBe(true));

	it.each([
		['a Mac', 4, { wheelDeltaY: -12 }],
		['a Mac, at a multiple of 120', 40, { wheelDeltaY: -120 }],
		['Windows', 13, { wheelDeltaY: -16 }]
	])('knows a trackpad from %s', (_, deltaY, more) => expect(isMouse(deltaY, more)).toBe(false));

	it('does not change its mind half way, except for a movement sideways', () => {
		const kind = new WheelKind();
		expect(kind.isMouse(turn(0, 0, 13, { wheelDeltaY: -16 }))).toBe(false);
		expect(kind.isMouse(turn(16, 0, 100, { wheelDeltaY: -120 }))).toBe(false);
		expect(kind.isMouse(turn(500, 0, 100, { wheelDeltaY: -120 }))).toBe(true);
		expect(kind.isMouse(turn(516, 2, 100, { wheelDeltaY: -120 }))).toBe(false);
	});
});

it('a pinch is as large as the fingers make it, and Ctrl with a wheel is held back', () => {
	expect(pinched(turn(0, 0, -2))).toBeCloseTo(1.02, 2);
	expect(pinched(turn(0, 0, 2)) * pinched(turn(0, 0, -2))).toBeCloseTo(1);
	expect(pinched(turn(0, 0, -120))).toBeLessThan(1.3);
});

describe('swiping', () => {
	/** Sends movements 16 ms apart, and says which way each step went. */
	function swipe(swipe: Swipe, from: number, moves: [number, number?][]) {
		return moves
			.map(([x, y], i) => swipe.push(turn(from + i * 16, x, y)).step)
			.filter((step) => step !== 0);
	}
	const flick: [number][] = [
		...[3, 12, 30, 48, 60, 62, 55, 49, 43, 38, 33, 29, 25, 22, 19, 16, 14, 12, 10, 8, 7, 6],
		...[5, 4, 4, 3, 3, 2, 2, 1, 1, 1]
	].map((x) => [x]);

	it('goes one on for a flick, however long it goes on for', () => {
		expect(swipe(new Swipe(), 0, flick)).toEqual([1]);
		expect(
			swipe(
				new Swipe(),
				0,
				flick.map(([x]) => [-x])
			)
		).toEqual([-1]);
	});

	it('counts a second one before the first has come to rest', () => {
		expect(swipe(new Swipe(), 0, [...flick.slice(0, 20), ...flick])).toEqual([1, 1]);
	});

	it('counts again after a pause', () => {
		const s = new Swipe();
		expect(swipe(s, 0, flick)).toEqual([1]);
		expect(swipe(s, 5000, flick)).toEqual([1]);
	});

	it('says how far it has been pulled, and forgets one that was not far enough', () => {
		const s = new Swipe();
		s.push(turn(0, 30));
		expect(s.push(turn(16, 30))).toEqual({ pulled: 60, step: 0 });
		expect(s.push(turn(500, 30))).toEqual({ pulled: 30, step: 0 });
	});

	it('leaves scrolling up and down alone', () => {
		expect(
			swipe(
				new Swipe(),
				0,
				flick.map(([x]) => [x / 2, x])
			)
		).toEqual([]);
	});
});
