import { expect, test, type Page } from '@playwright/test';

/** What a trackpad and a mouse wheel do to an open photograph. */

const VIEWER = '[role="dialog"]';

async function open(page: Page) {
	await page.goto('/c/sierra');
	await expect(page.locator('[data-photo]').first()).toHaveCSS('opacity', '1');
	await page.locator('[data-photo] a').first().click();
	await expect(page.locator('.stage img')).toBeVisible();
	await settled(page);
}

/** Once nothing is moving it any more. */
const settled = (page: Page) =>
	expect
		.poll(() =>
			page
				.locator('.stage img')
				.evaluate((el: HTMLElement) => !el.style.transform && el.getAnimations().length === 0)
		)
		.toBe(true);

type Turn = { x?: number; y?: number; ctrl?: boolean; mouse?: boolean; at?: [number, number] };

/** Wheel events 16 ms apart, as the hand would send them. */
async function turn(page: Page, turns: Turn[], on = '.stage img') {
	await page.locator(on).evaluate(async (el, turns) => {
		for (const { x = 0, y = 0, ctrl = false, mouse = false, at = [640, 300] } of turns) {
			const init = {
				deltaX: x,
				deltaY: y,
				wheelDeltaX: -3 * x,
				wheelDeltaY: mouse ? -Math.sign(y) * 120 : -3 * y,
				ctrlKey: ctrl,
				clientX: at[0],
				clientY: at[1],
				bubbles: true,
				cancelable: true
			};
			el.dispatchEvent(new WheelEvent('wheel', init));
			await new Promise((done) => setTimeout(done, 16));
		}
	}, turns);
}

/** Where the photograph is drawn, and how large. */
const drawn = async (page: Page) => (await page.locator('.stage img').boundingBox())!;

const flick = [8, 25, 45, 50, 42, 34, 27, 21, 16, 12, 9, 7, 5, 4, 3, 2, 1, 1];

test('two fingers sideways go one photograph on, and back', async ({ page }) => {
	await open(page);
	await turn(
		page,
		flick.map((x) => ({ x }))
	);
	await expect(page.locator(VIEWER)).toContainText('2 / 6');
	// All of the flick has gone by. It counted once.
	await page.waitForTimeout(400);
	await expect(page.locator(VIEWER)).toContainText('2 / 6');

	await turn(
		page,
		flick.map((x) => ({ x: -x }))
	);
	await expect(page.locator(VIEWER)).toContainText('1 / 6');

	// There is none before the first. It gives, and comes back.
	await page.waitForTimeout(400);
	const { x } = await drawn(page);
	await turn(page, [{ x: -30 }, { x: -30 }]);
	expect((await drawn(page)).x).toBeGreaterThan(x + 5);
	await expect.poll(async () => (await drawn(page)).x).toBeCloseTo(x, 0);
	await expect(page.locator(VIEWER)).toContainText('1 / 6');
});

test('scrolling down with two fingers does nothing', async ({ page }) => {
	await open(page);
	const before = await drawn(page);
	await turn(
		page,
		flick.map((y) => ({ y, x: 1 }))
	);
	await page.waitForTimeout(300);
	expect(await drawn(page)).toEqual(before);
	await expect(page.locator(VIEWER)).toContainText('1 / 6');
});

test('a pinch zooms where the fingers are, and two fingers then move it', async ({ page }) => {
	await open(page);
	const before = await drawn(page);
	const at: [number, number] = [500, 250];
	/** Which part of the photograph is under the pointer. */
	const under = ({ x, y, width, height }: typeof before) => [
		(at[0] - x) / width,
		(at[1] - y) / height
	];

	await turn(
		page,
		Array.from({ length: 12 }, () => ({ y: -8, ctrl: true, at }))
	);
	const zoomed = await drawn(page);
	expect(zoomed.width / before.width).toBeCloseTo(Math.exp(0.96), 1);
	expect(under(zoomed)[0]).toBeCloseTo(under(before)[0], 2);
	expect(under(zoomed)[1]).toBeCloseTo(under(before)[1], 2);

	await page.waitForTimeout(300);
	await turn(page, [{ x: 20, y: 10 }]);
	const moved = await drawn(page);
	expect(moved.x).toBeCloseTo(zoomed.x - 20, 0);
	expect(moved.y).toBeCloseTo(zoomed.y - 10, 0);

	// To its edge and no further, and not on to the next one.
	await turn(
		page,
		Array.from({ length: 40 }, () => ({ x: 90 }))
	);
	const stage = (await page.locator('.stage').boundingBox())!;
	const edge = await drawn(page);
	expect(edge.x + edge.width).toBeGreaterThanOrEqual(stage.x + stage.width - 1);
	await expect(page.locator(VIEWER)).toContainText('1 / 6');

	await turn(
		page,
		Array.from({ length: 30 }, () => ({ y: 10, ctrl: true }))
	);
	await settled(page);
	expect(await drawn(page)).toEqual(before);
});

test('a mouse wheel still zooms', async ({ page }) => {
	await open(page);
	const { width } = await drawn(page);
	await turn(page, [{ y: -100, mouse: true }]);
	await expect.poll(async () => (await drawn(page)).width / width).toBeCloseTo(1.15, 2);
	await turn(page, [{ y: 100, mouse: true }]);
	await expect.poll(async () => (await drawn(page)).width / width).toBeCloseTo(1, 2);
});

test('the filmstrip keeps its own scrolling, but is not something to pinch', async ({ page }) => {
	await open(page);
	const kept = (init: WheelEventInit) =>
		page
			.locator('.filmstrip')
			.evaluate(
				(el, init) =>
					el.dispatchEvent(new WheelEvent('wheel', { ...init, bubbles: true, cancelable: true })),
				init
			);
	expect(await kept({ deltaX: 20 })).toBe(true);
	// Or the browser would make the page larger.
	expect(await kept({ deltaY: -5, ctrlKey: true })).toBe(false);
});

/**
 * The animation that brought a photograph in left its last position behind, and
 * that won over the zoom: only the first one opened could be zoomed.
 */
test('every photograph can be zoomed, however it was arrived at', async ({ page }) => {
	await open(page);
	const { width } = await drawn(page);
	const zoomed = async () => (await drawn(page)).width / width;

	await page.keyboard.press('+');
	await expect.poll(zoomed).toBeCloseTo(1.3, 2);

	// The next one is not zoomed because the last one was.
	await page.keyboard.press('ArrowRight');
	await expect(page.locator(VIEWER)).toContainText('2 / 6');
	await settled(page);
	expect(await zoomed()).toBeCloseTo(1, 2);
	await page.keyboard.press('+');
	await expect.poll(zoomed).toBeCloseTo(1.3, 2);

	await page.reload();
	await page.waitForLoadState('networkidle');
	await settled(page);
	expect(await zoomed()).toBeCloseTo(1, 2);
	await page.keyboard.press('+');
	await expect.poll(zoomed).toBeCloseTo(1.3, 2);
});
