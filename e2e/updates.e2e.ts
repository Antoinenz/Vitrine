import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

/**
 * What the settings page makes of an update. The update itself is tried by
 * `scripts/try-update.mjs`, on a gallery that can really be restarted.
 */
test('the settings page follows an update through the restart', async ({ page }) => {
	await signIn(page);

	const newer = { version: '9.0.0', page: 'https://example.com/9', published: '' };
	const idle = {
		version: '1.0.0',
		obstacle: null,
		available: newer,
		unreachable: false,
		phase: 'idle',
		progress: 0,
		problem: null
	};
	let answer: object | null = idle;
	await page.route('**/api/updates*', async (route) => {
		if (route.request().method() === 'POST') answer = { ...idle, phase: 'downloading' };
		// The server is not there while it restarts.
		if (!answer) return route.abort();
		await route.fulfill({ json: answer });
	});

	await page.goto('/settings');
	const section = page.locator('#updates');
	await expect(section).toContainText('This is version 1.0.0. 9.0.0 is out.');
	await section.getByRole('button', { name: 'Update to 9.0.0' }).click();
	answer = { ...idle, phase: 'downloading', progress: 0.42 };
	await expect(section).toContainText('Downloading 9.0.0: 42%');

	answer = null;
	await page.waitForTimeout(2500);
	await expect(section.getByRole('alert')).toHaveCount(0);

	// Back, and not as the new one.
	answer = { ...idle, problem: 'Version 9.0.0 was tried and did not work here.' };
	await expect(section.getByRole('alert')).toContainText('did not work here');

	await section.getByRole('button', { name: 'Update to 9.0.0' }).click();
	answer = { ...idle, version: '9.0.0', available: null };
	await expect(section).toContainText('This is version 9.0.0. It is the newest.');
});

test('nobody else is told what version this is', async ({ request }) => {
	expect((await request.get('/api/updates')).status()).toBe(401);
	expect((await request.post('/api/updates')).status()).toBe(401);
});
