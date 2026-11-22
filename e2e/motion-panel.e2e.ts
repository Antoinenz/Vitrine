import { test, expect, type Page } from '@playwright/test';

const EMAIL = 'e2e@test.com';
const PASSWORD = 'rotatedpassword123';

async function signIn(page: Page) {
	await page.goto('/login');
	await page.waitForLoadState('networkidle');

	const email = page.getByLabel('Email');
	const password = page.getByLabel('Password');
	await email.fill(EMAIL);
	await password.fill(PASSWORD);
	await expect(email).toHaveValue(EMAIL);
	await expect(password).toHaveValue(PASSWORD);

	await page.getByRole('button', { name: /sign in/i }).click();
	await expect(page).toHaveURL('/');
}

function rootStyle(page: Page, property: string) {
	return page.evaluate(
		(name) => getComputedStyle(document.querySelector('.root')!).getPropertyValue(name).trim(),
		property
	);
}

/**
 * Motion values are the gallery's, so a saved change reaches every later test
 * file — the transition suite included. Whatever happens in here, the defaults
 * go back, from the signed-in page itself.
 */
test.afterEach(async ({ page }) => {
	await page.evaluate(() =>
		fetch('/api/motion', {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: '{}'
		})
	);
});

test.describe('motion customiser', () => {
	test('tunes live, saves for visitors, and resets', async ({ page, browser }) => {
		await signIn(page);
		await page.waitForLoadState('networkidle');

		await page.getByRole('button', { name: 'Motion', exact: true }).click();
		const panel = page.getByRole('region', { name: 'Motion customiser' });
		await expect(panel).toBeVisible();

		// A slider's value reaches the page before anything is saved.
		const spread = panel.getByLabel('Fan on hover value');
		await spread.fill('3.5');
		await spread.press('Enter');
		await expect.poll(() => rootStyle(page, '--spread')).toBe('3.5');
		await expect(panel.getByText('Unsaved changes')).toBeVisible();

		// Discard returns to what was saved.
		await panel.getByRole('button', { name: 'Discard' }).click();
		await expect.poll(() => rootStyle(page, '--spread')).toBe('2.4');

		// Saved, a visitor gets it in the server-rendered page.
		await spread.fill('3.5');
		await spread.press('Enter');
		await panel.getByRole('button', { name: 'Save' }).click();
		await expect(panel.getByText('Saved', { exact: true })).toBeVisible();

		const visitor = await browser.newContext();
		const visitorPage = await visitor.newPage();
		await visitorPage.goto('/');
		await expect(visitorPage.locator('.root')).toHaveAttribute('style', /--spread: 3\.5/);
		// …and never the panel or the button that opens it.
		await expect(visitorPage.getByRole('button', { name: 'Motion', exact: true })).toHaveCount(0);
		await visitor.close();

		// The panel survives a reload, as devtools does.
		await page.reload();
		await expect(page.getByRole('region', { name: 'Motion customiser' })).toBeVisible();

		await page
			.getByRole('region', { name: 'Motion customiser' })
			.getByRole('button', { name: 'Reset all' })
			.click();
		await page
			.getByRole('region', { name: 'Motion customiser' })
			.getByRole('button', { name: 'Save' })
			.click();
		await expect.poll(() => rootStyle(page, '--spread')).toBe('2.4');
	});

	test('previews the reorder shake without entering reorder mode', async ({ page }) => {
		await signIn(page);
		await page.getByRole('button', { name: 'Motion', exact: true }).click();
		const panel = page.getByRole('region', { name: 'Motion customiser' });

		await panel.getByRole('tab', { name: 'Managing' }).click();
		await panel.getByLabel('Preview the shake on the gallery page').check();
		await expect(page.locator('ul.collections.jiggling')).toHaveCount(1);

		// Closing the panel must not leave the gallery shaking with no control left
		// on screen to stop it.
		await panel.getByRole('button', { name: 'Close motion panel' }).click();
		await expect(page.locator('ul.collections.jiggling')).toHaveCount(0);
	});

	test('refuses a save from anyone not signed in', async ({ page }) => {
		await page.goto('/');
		const status = await page.evaluate(async () => {
			const response = await fetch('/api/motion', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ sway: 6 })
			});
			return response.status;
		});
		expect(status).toBe(401);
	});
});
