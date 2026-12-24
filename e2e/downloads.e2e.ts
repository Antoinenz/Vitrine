import { test, expect } from '@playwright/test';
import { BASE, FORM, jpeg, makeCollection, saveSettings, signIn, upload } from './helpers';

/** Downloads, and what a photograph carries with it when it leaves. */

test.beforeEach(async ({ page }) => {
	await signIn(page);
	await expect(page).toHaveURL('/');
});

test('removing metadata covers the ZIP as well as single photographs', async ({ page }) => {
	const collection = await makeCollection(page, 'Stripped Downloads');
	const [id] = await upload(page, collection, [
		{ name: 'one.jpg', body: await jpeg(700, 500, 'TELLTALE') },
		{ name: 'two.png', body: await jpeg(710, 500, 'TELLTALE') }
	]);
	const zip = async () =>
		(await page.request.get(`/api/collections/${collection.slug}/download`)).body();

	// Left alone first, or the rest would pass on photographs that never had any.
	await saveSettings(page, collection, { downloadsEnabled: 'on', zipEnabled: 'on' });
	expect((await zip()).includes('TELLTALE')).toBe(true);

	await saveSettings(page, collection, {
		downloadsEnabled: 'on',
		zipEnabled: 'on',
		stripExifOnDownload: 'on'
	});

	const single = await page.request.get(`/api/photos/${id}/download`);
	expect((await single.body()).includes('TELLTALE')).toBe(false);

	const stripped = await zip();
	expect(stripped.includes('TELLTALE')).toBe(false);
	// Both photographs, each named for what it now is, and a finished archive:
	// the last record of a ZIP is what an interrupted one is missing.
	expect(stripped.includes('stripped-downloads/1.jpg')).toBe(true);
	expect(stripped.includes('stripped-downloads/2.jpg')).toBe(true);
	expect(stripped.includes(Buffer.from('PK\x05\x06', 'latin1'))).toBe(true);
});

test('a photograph downloads whatever its name is written in', async ({ page }) => {
	const collection = await makeCollection(page, 'Unusual Names');
	// The narrow no-break space is what macOS puts in a screenshot's name.
	const name = 'Screenshot 9.16.16\u202fpm 日本.jpg';
	const [id] = await upload(page, collection, [{ name, body: await jpeg() }]);

	const res = await page.request.get(`/api/photos/${id}/download`);
	expect(res.status()).toBe(200);
	const header = res.headers()['content-disposition'];
	expect(decodeURIComponent(header.split("filename*=UTF-8''")[1])).toBe(name);
});

test('photographs behind a password are never offered to a shared cache', async ({
	page,
	playwright
}) => {
	const collection = await makeCollection(page, 'Behind A Password');
	const [id] = await upload(page, collection, [{ name: 'a.jpg', body: await jpeg(700, 500) }]);
	await saveSettings(page, collection, { visibility: 'public' });

	const visitor = await playwright.request.newContext({ baseURL: BASE, extraHTTPHeaders: FORM });
	const image = `/i/${id}/640.webp`;
	expect((await visitor.get(image)).headers()['cache-control']).toContain('public');

	await page.request.post(`/admin/collections/${collection.id}?/password`, {
		form: { password: 'sharepass' },
		headers: FORM
	});
	expect((await visitor.get(image)).status()).toBe(404);

	await visitor.post(`/c/${collection.slug}/unlock`, { form: { password: 'sharepass' } });
	const unlocked = await visitor.get(image);
	expect(unlocked.status()).toBe(200);
	expect(unlocked.headers()['cache-control']).toMatch(/^private/);

	// A revalidation answers with headers too, and those replace the stored ones.
	const again = await visitor.get(image, {
		headers: { 'if-none-match': unlocked.headers()['etag'] }
	});
	expect(again.status()).toBe(304);
	expect(again.headers()['cache-control']).toMatch(/^private/);

	// Off the public page again: the anonymous suites open the first tile there.
	await saveSettings(page, collection, { visibility: 'private' });
	await visitor.dispose();
});
