import { expect, test, type Page } from '@playwright/test';
import { BASE, FORM, jpeg, makeCollection, PASSWORD, EMAIL, signIn } from './helpers';

/**
 * Uploads that something gets in the way of.
 *
 * Every one of these ends the same way: all the photographs are there, once
 * each, and nobody had to work out which ones to send again.
 */

const UPLOAD = '**/api/collections/*/upload?*';

/** Chooses `count` photographs on the collection's page. */
async function choose(page: Page, count: number, size: [number, number] = [600, 400]) {
	const files = [];
	for (let i = 1; i <= count; i++) {
		files.push({ name: `${i}.jpg`, mimeType: 'image/jpeg', buffer: await jpeg(...size) });
	}
	await page.locator('input[type=file]').first().setInputFiles(files);
}

async function openNew(page: Page, title: string) {
	const collection = await makeCollection(page, title);
	await page.goto(`/c/${collection.slug}`);
	await page.waitForLoadState('networkidle');
	return collection;
}

/** How many photographs the browser is keeping for later. */
const kept = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<number>((resolve) => {
				const open = indexedDB.open('vitrine-uploads', 1);
				open.onupgradeneeded = () => open.result.createObjectStore('files', { keyPath: 'id' });
				open.onsuccess = () => {
					const count = open.result.transaction('files').objectStore('files').count();
					count.onsuccess = () => {
						open.result.close();
						resolve(count.result);
					};
				};
			})
	);

const panel = (page: Page) => page.locator('aside.panel');

test('a reload carries on where it left off', async ({ page }) => {
	await signIn(page);
	await openNew(page, 'Reloaded Halfway');

	// Three on their way and two behind them, none of which will arrive.
	await page.route(UPLOAD, () => new Promise(() => {}));
	await choose(page, 5);
	await expect(panel(page)).toContainText('Uploading 5 of 5');
	await expect.poll(() => kept(page)).toBe(5);

	const asked: string[] = [];
	page.on('dialog', (dialog) => {
		asked.push(dialog.type());
		void dialog.accept();
	});
	await page.unroute(UPLOAD);
	await page.reload();
	expect(asked).toEqual(['beforeunload']);

	await expect(page.locator('[data-photo]')).toHaveCount(5, { timeout: 20_000 });
	await expect(panel(page)).toContainText('5 files · all done');
	await expect.poll(() => kept(page)).toBe(0);

	// And there is nothing left to do it all again with.
	await page.reload();
	await page.waitForLoadState('networkidle');
	await expect(panel(page)).toHaveCount(0);
	await expect(page.locator('[data-photo]')).toHaveCount(5);
	expect(asked).toHaveLength(1);
});

test('a dropped connection is waited out', async ({ page }) => {
	await signIn(page);
	await openNew(page, 'Back In A Moment');

	let down = true;
	await page.route('**/*', (route) => (down ? route.abort() : route.continue()));
	await choose(page, 4);
	await expect(panel(page)).toContainText('Waiting for the connection…');
	await page.waitForTimeout(4000);
	await expect(panel(page).getByRole('button', { name: 'Retry' })).toHaveCount(0);

	down = false;
	await expect(page.locator('[data-photo]')).toHaveCount(4, { timeout: 20_000 });
	await expect(panel(page)).toContainText('4 files · all done');
});

test('a photograph whose answer got lost is not added twice', async ({ page }) => {
	await signIn(page);
	await openNew(page, 'Said Twice');

	// The server has it, and the browser never hears.
	let sent = 0;
	await page.route(UPLOAD, async (route) => {
		const response = await route.fetch();
		if (++sent === 1) return route.abort();
		await route.fulfill({ response });
	});
	await choose(page, 1);

	await expect(panel(page)).toContainText('all done', { timeout: 15_000 });
	expect(sent).toBe(2);
	await expect(page.locator('[data-photo]')).toHaveCount(1, { timeout: 15_000 });
	await expect(page.getByText(/processing/)).toHaveCount(0);
	await page.reload();
	await expect(page.locator('[data-photo]')).toHaveCount(1);
});

test('an upload id cannot be reused for somewhere else', async ({ page }) => {
	await signIn(page);
	const one = await makeCollection(page, 'Id Here');
	const two = await makeCollection(page, 'Id There');
	const send = async (slug: string, id: string) =>
		page.request.post(`/api/collections/${slug}/upload?name=a.jpg&id=${id}`, {
			headers: { ...FORM, 'content-type': 'image/jpeg' },
			data: await jpeg()
		});

	const id = crypto.randomUUID();
	expect((await send(one.slug, id)).status()).toBe(201);
	expect((await send(one.slug, id)).status()).toBe(200);
	expect((await send(two.slug, id)).status()).toBe(409);
	expect((await send(two.slug, '../../etc')).status()).toBe(400);
});

test('being signed out stops once, and signing in carries on', async ({ page }) => {
	await signIn(page);
	const collection = await openNew(page, 'Session Over');

	await page.context().clearCookies();
	// Large enough to still be on its way when the refusal comes back.
	await choose(page, 5, [5000, 3500]);
	await expect(panel(page)).toContainText('You have been signed out.');
	await expect(panel(page)).toContainText('Stopped with 5 left to upload');

	await panel(page).getByRole('link', { name: 'Sign in' }).click();
	await page.waitForURL(/\/login/);
	await page.waitForLoadState('networkidle');
	await page.getByLabel('Email').fill(EMAIL);
	await page.getByLabel('Password').fill(PASSWORD);
	await page.getByRole('button', { name: /sign in/i }).click();

	await expect(page).toHaveURL(`${BASE}/c/${collection.slug}`);
	await expect(page.locator('[data-photo]')).toHaveCount(5, { timeout: 40_000 });
});

test('a full disk stops once, and says so', async ({ page }) => {
	await signIn(page);
	await openNew(page, 'No Room');

	let full = true;
	let refused = 0;
	await page.route(UPLOAD, (route) => {
		if (!full) return route.continue();
		refused++;
		return route.fulfill({ status: 507, json: { message: 'The server’s disk is full' } });
	});
	await choose(page, 6);
	await expect(panel(page)).toContainText('The server’s disk is full');
	await page.waitForTimeout(1000);
	expect(refused).toBeLessThanOrEqual(3);

	full = false;
	await panel(page).getByRole('button', { name: 'Try again' }).click();
	await expect(page.locator('[data-photo]')).toHaveCount(6, { timeout: 20_000 });
});

test('a second tab leaves the first one’s uploads alone until it closes', async ({
	page,
	context
}) => {
	await signIn(page);
	const collection = await openNew(page, 'Two Tabs');
	await page.route(UPLOAD, () => new Promise(() => {}));
	await choose(page, 2);
	await expect.poll(() => kept(page)).toBe(2);

	const second = await context.newPage();
	await second.goto(`/c/${collection.slug}`);
	await second.waitForLoadState('networkidle');
	await second.waitForTimeout(500);
	await expect(panel(second)).toHaveCount(0);

	await page.close();
	await expect(second.locator('[data-photo]')).toHaveCount(2, { timeout: 20_000 });
});

test('cancelling drops what has not been sent, for good', async ({ page }) => {
	await signIn(page);
	await openNew(page, 'Changed My Mind');
	await page.route(UPLOAD, () => new Promise(() => {}));
	await choose(page, 4);
	await expect.poll(() => kept(page)).toBe(4);

	await panel(page).getByRole('button', { name: 'Cancel' }).click();
	await expect(panel(page)).toHaveCount(0);
	await expect.poll(() => kept(page)).toBe(0);
	await page.unroute(UPLOAD);
	await page.reload();
	await page.waitForLoadState('networkidle');
	await expect(panel(page)).toHaveCount(0);
	await expect(page.getByText('This collection is empty')).toBeVisible();
});

test('signing out leaves no photographs behind in the browser', async ({ page }) => {
	await signIn(page);
	await openNew(page, 'Borrowed Computer');
	await page.route(UPLOAD, () => new Promise(() => {}));
	await choose(page, 3);
	await expect.poll(() => kept(page)).toBe(3);

	await page.getByRole('button', { name: 'Sign out' }).click();
	await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
	expect(await kept(page)).toBe(0);
});
