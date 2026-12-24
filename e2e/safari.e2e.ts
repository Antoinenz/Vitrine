import { expect, test } from '@playwright/test';

/**
 * What Safari does differently, in Safari's own engine.
 *
 * The rest of the suite runs in Chromium, and passed throughout with the viewer
 * unusable in Safari. Only things that are known to have gone wrong there, or
 * that rest on something the two engines are likely to disagree about.
 */

for (const [name, viewport] of [
	['a laptop', { width: 1405, height: 713 }],
	['a phone', { width: 390, height: 664 }]
] as const) {
	test(`the viewer fits the window on ${name}`, async ({ page }) => {
		await page.setViewportSize(viewport);
		await page.goto('/c/sierra');
		await expect(page.locator('[data-photo]').first()).toHaveCSS('opacity', '1');
		await page.locator('[data-photo] a').first().click();
		await expect(page.locator('.stage img')).toBeVisible();

		/** How far the middle of something is from the middle of the window. */
		const offCentre = (selector: string) =>
			page.locator(selector).evaluate((el) => {
				const box = el.getBoundingClientRect();
				return Math.abs(box.left + box.width / 2 - window.innerWidth / 2);
			});

		await expect.poll(() => offCentre('.stage img')).toBeLessThan(2);
		await expect.poll(() => offCentre('.filmstrip [aria-current="true"]')).toBeLessThan(4);
		await expect(page.getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 });
	});
}

test('an open photograph sharpens by itself', async ({ page }) => {
	await page.goto('/c/sierra');
	await expect(page.locator('[data-photo]').first()).toHaveCSS('opacity', '1');
	await page.locator('[data-photo] a').first().click();

	const img = page.locator('.stage img');
	await expect(img).toHaveAttribute('src', /\/2048\.webp$/, { timeout: 10_000 });
	await expect(img).toBeVisible();
	expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(2048);
});
