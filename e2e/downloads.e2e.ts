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

	await saveSettings(page, collection, { visibility: 'public', password: 'sharepass' });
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

test('a download button says what it gives', async ({ page, browser }) => {
	const collection = await makeCollection(page, 'Named Downloads');
	const [first, second] = await upload(page, collection, [
		{ name: 'IMG_3948.JPEG', body: await jpeg(1600, 1200, 'TELLTALE') },
		{ name: 'Tūī & fern.png', body: await jpeg(1500, 1200) }
	]);
	const on = { visibility: 'unlisted', downloadsEnabled: 'on', zipEnabled: 'on' };
	await saveSettings(page, collection, on);

	const context = await browser.newContext({ baseURL: BASE });
	const visitor = await context.newPage();
	const said = (bytes: number) => `(${Math.round(bytes / 1024)} KB)`;
	const sizeAt = async (url: string) => (await (await context.request.get(url)).body()).length;
	const tip = visitor.getByRole('tooltip');

	await visitor.goto(`/c/${collection.slug}`);
	await visitor.waitForLoadState('networkidle');
	await visitor.getByRole('link', { name: 'Download all' }).hover();
	await expect(tip).toContainText('named-downloads.zip');
	// What the files in it come to. The rest is a list of a few hundred bytes.
	const { bytes } = await (
		await context.request.get(`/api/collections/${collection.slug}/download/about`)
	).json();
	const zip = await sizeAt(`/api/collections/${collection.slug}/download`);
	expect(zip - bytes).toBeGreaterThan(0);
	expect(zip - bytes).toBeLessThan(1000);
	await visitor.mouse.move(5, 5);
	await expect(tip).toHaveCount(0);

	await visitor.goto(`/c/${collection.slug}/${first}`);
	await visitor.waitForLoadState('networkidle');
	const button = visitor.getByRole('link', { name: 'Download' });
	await button.hover();
	const original = await sizeAt(`/api/photos/${first}/download`);
	await expect(tip).toHaveText(`IMG_3948.JPEG ${said(original)}`);
	await expect(button).toHaveAccessibleDescription(/^IMG_3948\.JPEG/);

	// The next photograph, under a pointer that has not moved.
	await visitor.keyboard.press('ArrowRight');
	await expect(tip).toContainText('Tūī & fern.png');

	// It is another file without its metadata: a JPEG, of another size.
	await saveSettings(page, collection, { ...on, stripExifOnDownload: 'on' });
	await visitor.goto(`/c/${collection.slug}/${second}`);
	await visitor.waitForLoadState('networkidle');
	await visitor.mouse.move(5, 5);
	await button.hover();
	const stripped = await sizeAt(`/api/photos/${second}/download`);
	await expect(tip).toHaveText(`Tūī & fern.jpg ${said(stripped)}`);

	// Names are not for anybody who cannot have the files.
	await saveSettings(page, collection, { visibility: 'unlisted' });
	for (const url of [
		`/api/photos/${first}/download/about`,
		`/api/collections/${collection.slug}/download/about`
	]) {
		expect((await context.request.get(url)).status()).toBe(404);
	}
	await context.close();
});
