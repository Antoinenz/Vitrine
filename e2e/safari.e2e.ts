import { expect, test } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BASE, jpeg, makeCollection, signIn } from './helpers';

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
	await expect(img).toHaveAttribute('src', /\/2400\.webp$/, { timeout: 10_000 });
	await expect(img).toBeVisible();
	expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(2400);
});

/**
 * In a profile on disk, which is what an ordinary window is. Playwright's usual
 * one is a private window, where Safari refuses to keep files at all.
 */
test('an upload interrupted by a reload carries on', async ({ playwright, contextOptions }) => {
	const profile = mkdtempSync(join(tmpdir(), 'vitrine-safari-'));
	const context = await playwright.webkit.launchPersistentContext(profile, {
		...contextOptions,
		baseURL: BASE
	});
	const page = await context.newPage();
	page.on('dialog', (dialog) => void dialog.accept());

	await signIn(page);
	const collection = await makeCollection(page, 'Safari Reload');
	await page.goto(`/c/${collection.slug}`);
	await page.waitForLoadState('networkidle');

	let held = true;
	await page.route('**/api/collections/*/upload?*', (route) =>
		held ? new Promise(() => {}) : route.continue()
	);
	await page
		.locator('input[type=file]')
		.first()
		.setInputFiles([
			{ name: 'one.jpg', mimeType: 'image/jpeg', buffer: await jpeg() },
			{ name: 'two.jpg', mimeType: 'image/jpeg', buffer: await jpeg() }
		]);
	await expect(page.locator('aside.panel')).toContainText('Uploading 2 of 2');
	await page.waitForTimeout(1500);

	held = false;
	await page.reload();
	await expect(page.locator('[data-photo]')).toHaveCount(2, { timeout: 20_000 });

	await context.close();
	rmSync(profile, { recursive: true, force: true });
});
