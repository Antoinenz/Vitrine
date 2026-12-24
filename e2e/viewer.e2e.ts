import { expect, test, type Page } from '@playwright/test';
import { jpeg, makeCollection, signIn, upload } from './helpers';

/**
 * Browser coverage for the photo viewer.
 *
 * The important property is that one URL has two correct presentations: an
 * overlay when entered from the grid, and a standalone server-rendered page
 * when opened cold. Those paths are easy to let drift apart, and the failure
 * only shows up on a shared link.
 */

const VIEWER = '[role="dialog"]';

test('clicking a photo opens the viewer at its own URL', async ({ page }) => {
	await page.goto('/c/sierra');
	await page.locator('[data-photo] a').first().click();

	await expect(page.locator(VIEWER)).toBeVisible();
	// A real, shareable URL — not a modal on the collection address.
	await expect(page).toHaveURL(/\/c\/sierra\/[a-f0-9-]{36}$/);
	await expect(page.locator(VIEWER)).toContainText('1 / 6');
});

test('arrow keys move through the collection and update the URL', async ({ page }) => {
	await page.goto('/c/sierra');
	await page.locator('[data-photo] a').first().click();
	await expect(page.locator(VIEWER)).toBeVisible();

	const first = page.url();

	await page.keyboard.press('ArrowRight');
	await expect(page.locator(VIEWER)).toContainText('2 / 6');
	expect(page.url()).not.toBe(first);

	await page.keyboard.press('ArrowLeft');
	await expect(page.locator(VIEWER)).toContainText('1 / 6');

	// Clamped at the ends rather than wrapping or erroring.
	await page.keyboard.press('ArrowLeft');
	await expect(page.locator(VIEWER)).toContainText('1 / 6');

	await page.keyboard.press('End');
	await expect(page.locator(VIEWER)).toContainText('6 / 6');
});

test('Escape closes and returns to the grid', async ({ page }) => {
	await page.goto('/c/sierra');
	await page.locator('[data-photo] a').first().click();
	await expect(page.locator(VIEWER)).toBeVisible();

	await page.keyboard.press('Escape');

	await expect(page.locator(VIEWER)).toHaveCount(0);
	await expect(page).toHaveURL(/\/c\/sierra$/);
});

test('stepping through photos does not pile up history entries', async ({ page }) => {
	await page.goto('/c/sierra');
	await page.locator('[data-photo] a').first().click();
	await expect(page.locator(VIEWER)).toBeVisible();

	for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
	await expect(page.locator(VIEWER)).toContainText('5 / 6');

	// One back press returns to the grid, not four — stepping replaces rather
	// than pushes, so escaping a long collection never means mashing Back.
	await page.goBack();
	await expect(page).toHaveURL(/\/c\/sierra$/);
	await expect(page.locator(VIEWER)).toHaveCount(0);
});

test('a photo URL opened cold renders standalone', async ({ page }) => {
	// The shared-link case. `page.state` is empty on a direct load, so this must
	// come from the server-rendered route rather than shallow routing.
	await page.goto('/c/sierra');
	const href = await page.locator('[data-photo] a').nth(2).getAttribute('href');

	await page.goto(href!);

	await expect(page.locator(VIEWER)).toBeVisible();
	await expect(page.locator(VIEWER)).toContainText('3 / 6');
	await expect(page.locator('.filmstrip button')).toHaveCount(6);
});

test('the filmstrip jumps to a chosen photo', async ({ page }) => {
	await page.goto('/c/sierra');
	await page.locator('[data-photo] a').first().click();
	await expect(page.locator(VIEWER)).toBeVisible();

	await page.locator('.filmstrip button').nth(3).click();

	await expect(page.locator(VIEWER)).toContainText('4 / 6');
	await expect(page.locator('.filmstrip button').nth(3)).toHaveAttribute('aria-current', 'true');
});

test('closing returns the viewed photo to the viewport', async ({ page }) => {
	await page.setViewportSize({ width: 900, height: 700 });
	await page.goto('/c/sierra');
	await page.locator('[data-photo] a').first().click();
	await expect(page.locator(VIEWER)).toBeVisible();

	await page.keyboard.press('End');
	await expect(page.locator(VIEWER)).toContainText('6 / 6');
	await page.keyboard.press('Escape');
	await expect(page.locator(VIEWER)).toHaveCount(0);

	// The last photo viewed should be on screen, not left at the top of the page.
	await expect(page.locator('[data-photo]').last()).toBeInViewport();
});

test('a modified click still opens a real tab', async ({ page, context }) => {
	await page.goto('/c/sierra');

	/**
	 * Wait for the arrival animation to finish before clicking.
	 *
	 * `revealGrid` tweens the photographs from `opacity: 0` and a 12px offset, and
	 * Playwright's actionability checks do not consider opacity — so the click was
	 * being delivered to a target that was still invisible and still moving. That
	 * is what made this the flakiest test in the suite; it failed roughly one run
	 * in three regardless of machine load.
	 */
	// Generous: this waits out an animation, and on a loaded machine the frames
	// driving it can be starved well past the default five seconds.
	await expect(page.locator('[data-photo]').first()).toHaveCSS('opacity', '1', {
		timeout: 15_000
	});

	const popup = context.waitForEvent('page');
	await page
		.locator('[data-photo] a')
		.first()
		.click({ modifiers: ['ControlOrMeta'] });
	const opened = await popup;

	/**
	 * The overlay must not hijack ctrl/cmd-click.
	 *
	 * `waitForURL` with `commit` rather than `toHaveURL`, because ctrl-click opens
	 * the tab in the *background* and browsers deprioritise loading those — the
	 * page can sit on `about:blank` for a long time while the foreground tab
	 * holds the CPU. `toHaveURL` polls for a fully settled load and was timing out
	 * roughly one run in three, which is what made this the suite's flakiest test.
	 * The claim being made is that the browser genuinely navigated a new tab to
	 * the photograph's own URL, and a committed navigation is exactly that.
	 */
	await opened.waitForURL(/\/c\/sierra\/[a-f0-9-]{36}$/, { waitUntil: 'commit' });
	await opened.close();
});

test('the details panel opens and closes', async ({ page }) => {
	await page.goto('/c/sierra');
	await page.locator('[data-photo]').first().click();
	await expect(page.locator(VIEWER)).toBeVisible();

	// The button only exists when the photograph carries metadata, which is why
	// the seed embeds real EXIF — without it this whole path is invisible.
	await page.getByRole('button', { name: 'Details' }).click();
	await expect(page.locator(`${VIEWER} dl`)).toBeVisible();
	await expect(page.locator(`${VIEWER} dl`)).toContainText('Test Camera One');

	/**
	 * The collection allows four metadata fields but only the camera has a value,
	 * so exactly one row may render. This is the assertion that would catch the
	 * panel listing empty labels for metadata the photograph doesn't carry.
	 */
	await expect(page.locator(`${VIEWER} dl > div`)).toHaveCount(1);

	await page.getByRole('button', { name: 'Details' }).click();

	// The panel animates out, so it lingers in the DOM through its outro. The
	// assertion is that it goes, not that it went in the same frame.
	await expect(page.locator(`${VIEWER} dl`)).toHaveCount(0);
});

/** The largest rendition of the first seeded photograph. */
const FULL = /\/i\/[^/]+\/2048\.webp$/;

/** Holds the full rendition back, or it arrives too fast to see what came before. */
async function slowFull(page: Page, ms: number) {
	const asked: string[] = [];
	await page.route(FULL, async (route) => {
		asked.push(route.request().url());
		await new Promise((r) => setTimeout(r, ms));
		await route.continue().catch(() => undefined);
	});
	return asked;
}

test('an open photograph sharpens by itself, without going away first', async ({ page }) => {
	const asked = await slowFull(page, 1500);
	await page.goto('/c/sierra');
	await expect(page.locator('[data-photo]').first()).toHaveCSS('opacity', '1');
	await page.locator('[data-photo] a').first().click();

	const img = page.locator(`${VIEWER} img`).first();
	await expect(img).toBeVisible();
	await expect(img).toHaveAttribute('src', /\/1280\.webp$/);

	// Being fetched, with the preview still there and nothing drawn over it.
	await expect.poll(() => asked.length).toBeGreaterThan(0);
	await expect(img).toBeVisible();
	await expect(img).toHaveAttribute('src', /\/1280\.webp$/);
	await page.waitForTimeout(700);
	await expect(page.locator('.zoom-progress')).toHaveCount(0);

	await expect(img).toHaveAttribute('src', FULL, { timeout: 10_000 });
	await expect(img).toBeVisible();
	expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(2048);

	// Zooming in and out again keeps it. There is nothing left to load.
	await img.dblclick();
	await img.dblclick();
	await expect(img).toHaveAttribute('src', FULL);
});

test('a photograph passed on the way to another is not loaded in full', async ({ page }) => {
	const asked = await slowFull(page, 0);
	await page.goto('/c/sierra');
	await expect(page.locator('[data-photo]').first()).toHaveCSS('opacity', '1');
	await page.locator('[data-photo] a').nth(1).click();
	await expect(page.locator(VIEWER)).toContainText('2 / 6');

	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('ArrowRight');
	await expect(page.locator(VIEWER)).toContainText('2 / 6');
	await page.waitForTimeout(1000);
	expect(asked).toEqual([]);
});

test('zooming keeps the photograph on screen while the sharper file loads', async ({ page }) => {
	await slowFull(page, 1500);
	await page.goto('/c/sierra');
	await expect(page.locator('[data-photo]').first()).toHaveCSS('opacity', '1');
	await page.locator('[data-photo] a').first().click();

	const img = page.locator(`${VIEWER} img`).first();
	await expect(img).toBeVisible();
	await img.dblclick();

	/**
	 * The bug this pins: the element was bound straight to the zoom source, so it
	 * was hidden behind a spinner until those bytes landed — the photograph
	 * disappeared at the exact moment someone leaned in to look at it. It must
	 * stay on screen, showing the rendition it already had.
	 */
	await expect(img).toBeVisible();
	expect(await img.getAttribute('src')).toMatch(/\/1280\.webp$/);

	// And it does eventually sharpen, rather than being stuck on the preview.
	await expect(img).toHaveAttribute('src', FULL, { timeout: 10_000 });
	await expect(img).toBeVisible();
});

test('a bar with the collection name appears once the header scrolls away', async ({ page }) => {
	await page.setViewportSize({ width: 900, height: 600 });
	await page.goto('/c/sierra');

	const bar = page.locator('.topbar');
	// Present in the markup from the start, but not shown — it animates in, so it
	// cannot simply be absent.
	await expect(bar).not.toBeInViewport();

	await page.locator('[data-photo]').last().scrollIntoViewIfNeeded();

	await expect(bar).toBeInViewport();
	await expect(bar).toContainText('Sierra');
	await expect(bar.getByRole('link', { name: /back/i })).toBeVisible();

	// And it goes away again on the way back up, rather than sticking.
	await page.evaluate(() => window.scrollTo({ top: 0 }));
	await expect(bar).not.toBeInViewport();
});

test('the filmstrip keeps the selection centred and respects each frame shape', async ({
	page
}) => {
	await page.setViewportSize({ width: 1000, height: 700 });
	await page.goto('/c/sierra');
	await page.locator('[data-photo] a').first().click();
	await expect(page.locator(VIEWER)).toBeVisible();

	const strip = page.locator('.filmstrip');
	const thumbs = page.locator('.filmstrip button');

	/**
	 * The seed has landscape, portrait and square photographs, so if the strip
	 * still forced one box shape every chip would measure the same. Distinct
	 * widths are the evidence that the frame shape survives.
	 */
	const widths = await thumbs.evaluateAll((els) =>
		els.map((el) => Math.round(el.getBoundingClientRect().width))
	);
	expect(new Set(widths).size).toBeGreaterThan(1);

	/** The selected thumbnail sits at the middle of the strip, within a pixel or two. */
	async function offsetFromCentre() {
		return await page.evaluate(() => {
			const strip = document.querySelector('.filmstrip')!;
			const active = strip.querySelector('[aria-current="true"]')!;
			const s = strip.getBoundingClientRect();
			const a = active.getBoundingClientRect();
			return Math.abs(a.left + a.width / 2 - (s.left + s.width / 2));
		});
	}

	await expect.poll(offsetFromCentre).toBeLessThan(4);

	// Stepping moves the strip, not the marker.
	const before = await strip.evaluate((el) => el.scrollLeft);
	await page.keyboard.press('ArrowRight');
	await expect(page.locator(VIEWER)).toContainText('2 / 6');
	await expect.poll(offsetFromCentre).toBeLessThan(4);
	expect(await strip.evaluate((el) => el.scrollLeft)).not.toBe(before);
});

test('a progress dial reports the zoom rendition arriving', async ({ page }) => {
	// Slowed, or the rendition arrives before the dial can be observed at all.
	await slowFull(page, 2500);
	await page.goto('/c/sierra');
	await expect(page.locator('[data-photo]').first()).toHaveCSS('opacity', '1');
	await page.locator('[data-photo] a').first().click();

	const img = page.locator(`${VIEWER} img`).first();
	await expect(img).toBeVisible();

	await img.dblclick();

	const dial = page.locator('.zoom-progress');
	await expect(dial).toBeVisible();
	// Real bytes, not a fake easing curve — so it must report a genuine position.
	await expect(dial).toHaveAttribute('aria-valuenow', /\d+/);

	// And it goes when the rendition lands, rather than lingering at 99%.
	await expect(dial).toHaveCount(0, { timeout: 20_000 });
	await expect(img).toBeVisible();
});

test('clicking the dark surround closes, but not near a control', async ({ page }) => {
	await page.setViewportSize({ width: 1200, height: 800 });
	await page.goto('/c/sierra');
	await page.locator('[data-photo] a').first().click();
	await expect(page.locator(VIEWER)).toBeVisible();

	/**
	 * A click just below the Close button. The controls sit *on* the backdrop, so
	 * without a safe margin the space around them becomes a trap where a
	 * slightly-off press does the opposite of what was intended.
	 */
	const close = page.getByRole('button', { name: /close/i }).first();
	const box = (await close.boundingBox())!;
	await page.mouse.click(box.x + box.width / 2, box.y + box.height + 12);
	await expect(page.locator(VIEWER)).toBeVisible();

	/**
	 * Far from everything: the stage's own top-left corner. The arrows are
	 * vertically centred and the header's controls are at the far right, so this
	 * corner is several hundred pixels from the nearest of either.
	 *
	 * A first attempt clicked the middle of the left margin and did *not* close —
	 * correctly, because that is exactly where the previous-photo arrow sits.
	 */
	await page.locator('.stage').click({ position: { x: 8, y: 8 } });
	await expect(page.locator(VIEWER)).toHaveCount(0);
	await expect(page).toHaveURL(/\/c\/sierra$/);
});

test('opening a photograph brings it in from its place in the grid', async ({ page }) => {
	await page.goto('/c/sierra');
	await expect(page.locator('[data-photo]').first()).toHaveCSS('opacity', '1');

	/**
	 * Watch for the transform before clicking, rather than sampling after.
	 *
	 * The flight is under 400ms, so polling afterwards races it — the same reason
	 * the ghost-overlay test installs an observer up front. Identity matrices are
	 * ignored: Svelte writes `translate3d(0,0,0) scale(1)` for zoom and pan, so
	 * "has a transform" would be true even with no animation at all.
	 */
	await page.evaluate(() => {
		const w = window as Window & { __flew?: boolean };
		w.__flew = false;
		const check = () => {
			const img = document.querySelector('[role="dialog"] img');
			if (!img) return;
			const m = new DOMMatrix(getComputedStyle(img).transform);
			if (Math.abs(m.a - 1) > 0.01 || Math.abs(m.e) > 1 || Math.abs(m.f) > 1) w.__flew = true;
		};
		new MutationObserver(check).observe(document.body, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ['style']
		});
	});

	await page.locator('[data-photo] a').nth(3).click();
	await expect(page.locator(VIEWER)).toBeVisible();

	await expect
		.poll(() => page.evaluate(() => (window as Window & { __flew?: boolean }).__flew))
		.toBe(true);

	// And it settles: GSAP hands the transform back so zoom and pan still work.
	const img = page.locator(`${VIEWER} img`).first();
	await expect
		.poll(async () =>
			img.evaluate((el) => {
				const m = new DOMMatrix(getComputedStyle(el).transform);
				return Math.abs(m.a - 1) < 0.01 && Math.abs(m.e) < 1 && Math.abs(m.f) < 1;
			})
		)
		.toBe(true);
});

test('the opening flight runs once, without restarting', async ({ page }) => {
	await page.setViewportSize({ width: 1200, height: 800 });
	await page.goto('/c/sierra');
	await expect(page.locator('[data-photo]').first()).toHaveCSS('opacity', '1');

	/**
	 * Samples the rendered scale every frame.
	 *
	 * The flight grows the photograph from its size in the grid up to full size,
	 * so the scale should rise and never fall. It used to fall partway through
	 * and climb again, which read as the animation playing twice: a CSS
	 * `transition: transform` on the image was easing 180ms toward every value
	 * GSAP wrote, so what rendered lagged far behind what was set.
	 *
	 * Reading the *computed* transform rather than the inline one is the whole
	 * point — the inline values were always correct, and only the rendered result
	 * showed the fault.
	 */
	await page.evaluate(() => {
		const w = window as Window & { __gaps?: number[]; __scales?: number[]; __raf?: number };
		w.__gaps = [];
		w.__scales = [];
		const tick = () => {
			const img = document.querySelector('[role="dialog"] img') as HTMLElement | null;
			if (img && img.style.transform) {
				const set = new DOMMatrix(img.style.transform).a;
				const rendered = new DOMMatrix(getComputedStyle(img).transform).a;
				w.__scales!.push(rendered);
				w.__gaps!.push(Math.abs(set - rendered));
			}
			w.__raf = requestAnimationFrame(tick);
		};
		tick();
	});

	await page.locator('[data-photo] a').first().click();
	await expect(page.locator(VIEWER)).toBeVisible();
	await page.waitForTimeout(1500);

	const { scales, gaps } = await page.evaluate(() => {
		const w = window as Window & { __gaps?: number[]; __scales?: number[]; __raf?: number };
		cancelAnimationFrame(w.__raf!);
		return { scales: w.__scales ?? [], gaps: w.__gaps ?? [] };
	});

	// It really did animate, rather than never starting at all.
	expect(scales.length).toBeGreaterThan(2);
	expect(Math.min(...scales)).toBeLessThan(0.9);

	/**
	 * The assertion that matters: what renders must match what GSAP set.
	 *
	 * The inline values were always correct — only the rendered result was wrong,
	 * because a CSS `transition: transform` was easing 180ms toward each new
	 * value. Comparing the two directly is what pins that down; comparing frames
	 * to each other does not, since a lagged curve can still be monotonic.
	 */
	expect(Math.max(...gaps)).toBeLessThan(0.05);
});

test('shortcuts that belong to the browser are left to it', async ({ page }) => {
	await page.goto('/c/sierra');
	await page.waitForLoadState('networkidle');
	await page.locator('[data-photo] a').nth(1).click();
	await expect(page.locator('.viewer')).toBeVisible();

	const taken = await page.evaluate(() =>
		[
			{ key: '-', ctrlKey: true },
			{ key: '0', metaKey: true },
			{ key: 'ArrowLeft', altKey: true },
			// And one that is ours, or this would pass with no shortcuts at all.
			{ key: 'ArrowLeft' }
		].map((init) => {
			const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
			document.body.dispatchEvent(event);
			return event.defaultPrevented;
		})
	);
	expect(taken).toEqual([false, false, false, true]);
});

test('going forward to a photograph that has been discarded shows the collection', async ({
	page
}) => {
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));

	await signIn(page);
	await expect(page).toHaveURL('/');
	const collection = await makeCollection(page, 'Gone Forward');
	await upload(page, collection, [
		{ name: 'a.jpg', body: await jpeg() },
		{ name: 'b.jpg', body: await jpeg() }
	]);

	await page.goto(`/c/${collection.slug}`);
	await page.waitForLoadState('networkidle');
	await page.locator('[data-photo] a').nth(1).click();
	await expect(page.locator('.viewer')).toBeVisible();
	await page.goBack();
	await expect(page.locator('.viewer')).toHaveCount(0);

	await page.locator('[data-photo] .tick').nth(1).click({ force: true });
	await page.getByRole('button', { name: 'Move to trash' }).click();
	await expect(page.locator('[data-photo]')).toHaveCount(1);

	await page.goForward();
	await page.waitForTimeout(500);
	await expect(page.locator('.viewer')).toHaveCount(0);
	expect(errors).toEqual([]);
});
