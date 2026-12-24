import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { BASE, jpeg, makeCollection, saveSettings, signIn, upload } from './helpers';

/** Whether something the size of a watermark is on one picture and not the other. */
async function differ(a: Buffer, b: Buffer): Promise<boolean> {
	const raw = (from: Buffer) =>
		sharp(from).resize(900, 600, { fit: 'fill' }).removeAlpha().raw().toBuffer();
	const [x, y] = await Promise.all([raw(a), raw(b)]);
	const changed = x.filter((value, i) => Math.abs(value - y[i]) > 40).length;
	return changed / x.length > 0.002;
}

test('a watermark is made once and put on the collections that ask for it', async ({
	page,
	playwright
}) => {
	await signIn(page);
	const collection = await makeCollection(page, 'Signed Work');
	const original = await jpeg(900, 600);
	const [id] = await upload(page, collection, [{ name: 'a.jpg', body: original }]);
	const options = { visibility: 'unlisted', downloadsEnabled: 'on' };
	await saveSettings(page, collection, options);

	const visitor = await playwright.request.newContext({ baseURL: BASE });
	const shown = async () => {
		const html = await (await visitor.get(`/c/${collection.slug}`)).text();
		return html.match(new RegExp(`/i/${id}/900\\.webp(\\?m=\\w+)?`))![0];
	};
	const plain = await shown();
	expect(plain).not.toContain('?m=');
	const before = await (await visitor.get(plain)).body();

	// Asked for before there is one, which changes nothing yet.
	await page.goto(`/c/${collection.slug}?settings`);
	const dialog = page.getByRole('dialog', { name: 'Collection settings' });
	await dialog.getByRole('checkbox', { name: /Put your watermark/ }).check();
	await dialog.getByRole('button', { name: 'Save settings' }).click();
	await expect(dialog).toBeHidden();
	expect(await shown()).toBe(plain);

	await page.goto('/settings');
	await page.waitForLoadState('networkidle');
	await page.getByLabel('Words', { exact: true }).last().fill('© Test Artist');
	await page.getByLabel('Where').selectOption('centre');
	await page.getByRole('button', { name: 'Save watermark' }).click();
	await expect(page.getByText('Saved.')).toBeVisible({ timeout: 15_000 });

	await expect.poll(shown, { timeout: 15_000 }).toContain('?m=');
	const marked = await visitor.get(await shown());
	expect(await differ(before, await marked.body())).toBe(true);

	// A page that was open all along asks by the old address, and must not keep
	// the answer under it.
	const old = await visitor.get(plain);
	expect(await old.body()).toEqual(await marked.body());
	expect(old.headers()['cache-control']).toContain('no-cache');
	expect(marked.headers()['cache-control']).not.toContain('no-cache');

	// On what a visitor takes away, but not on what the artist does.
	const download = `/api/photos/${id}/download`;
	expect(await differ(original, await (await visitor.get(download)).body())).toBe(true);
	expect(await (await page.request.get(download)).body()).toEqual(original);

	await page.getByRole('button', { name: 'Remove it' }).click();
	await expect.poll(shown, { timeout: 15_000 }).toBe(plain);
	expect(await (await visitor.get(plain)).body()).toEqual(before);
	await visitor.dispose();
});
