import { test, expect, type Page } from '@playwright/test';
import { BASE, FORM, jpeg, makeCollection, saveSettings, signIn, upload } from './helpers';

/**
 * The forms an artist edits the gallery with.
 *
 * Mostly about what is left in them *after* saving. A form that quietly empties
 * itself looks saved, is saved, and destroys everything the next time the
 * button is pressed.
 */

test.beforeEach(async ({ page }) => {
	await signIn(page);
	await expect(page).toHaveURL('/');
	await page.waitForLoadState('networkidle');
});

const fields = (page: Page) =>
	page
		.locator('form.settings')
		.evaluate((form) =>
			[...new FormData(form as HTMLFormElement)].map(([name, value]) => `${name}=${value}`)
		);

test('saving a collection’s settings leaves them in the form', async ({ page }) => {
	const collection = await makeCollection(page, 'Kept Settings');
	await saveSettings(page, collection, {
		description: 'Kept words',
		visibility: 'unlisted',
		downloadsEnabled: 'on',
		metadataFields: 'camera'
	});

	// Both ways of arriving, because they fail differently: loaded from the
	// server the fields went back to their first values, and reached by a link
	// they had none to go back to.
	const arrivals = [
		() => page.goto(`/admin/collections/${collection.id}`),
		async () => {
			await page.goto(`/c/${collection.slug}`);
			await page.waitForLoadState('networkidle');
			await page.getByRole('link', { name: /manage photos/i }).click();
		}
	];

	for (const arrive of arrivals) {
		await arrive();
		await expect(page.locator('#title')).toHaveValue('Kept Settings');
		await page.waitForLoadState('networkidle');
		const before = await fields(page);
		expect(before).toEqual([
			'title=Kept Settings',
			'slug=kept-settings',
			'description=Kept words',
			'visibility=unlisted',
			'downloadsEnabled=on',
			'metadataFields=camera'
		]);

		await page.getByRole('button', { name: 'Save settings' }).click();
		await expect(page.getByText('Saved', { exact: true })).toBeVisible();
		expect(await fields(page)).toEqual(before);
	}
});

test('links can be added, removed and saved', async ({ page }) => {
	await page.getByRole('button', { name: 'Edit profile' }).click();
	const dialog = page.getByRole('dialog', { name: 'Edit profile' });
	const labels = dialog.locator('input[name=linkLabel]');
	const urls = dialog.locator('input[name=linkUrl]');

	await expect(labels).toHaveCount(1);
	await dialog.getByRole('button', { name: 'Add link' }).click();
	await dialog.getByRole('button', { name: 'Add link' }).click();
	await expect(labels).toHaveCount(3);

	for (const [i, name] of ['one', 'two', 'three'].entries()) {
		await labels.nth(i).fill(name);
		await urls.nth(i).fill(`https://example.com/${name}`);
	}
	// The middle one, so that removing the wrong row would show.
	await dialog.getByRole('button', { name: 'Remove link' }).nth(1).click();
	await expect(labels.nth(1)).toHaveValue('three');

	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(dialog.getByText('Saved.')).toBeVisible();
	await expect(page.locator('ul.links a')).toHaveText(['one', 'three']);
	// The two that were kept, and a blank row for the next.
	await expect(labels).toHaveCount(3);

	// Put back, so the other suites find the page as it was.
	await dialog.getByRole('button', { name: 'Remove link' }).first().click();
	await dialog.getByRole('button', { name: 'Remove link' }).first().click();
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(page.locator('ul.links')).toHaveCount(0);
});

test('the footer keeps its note however often it is saved', async ({ page }) => {
	await page.goto('/settings');
	await page.waitForLoadState('networkidle');

	const note = page.locator('#footerNote');
	const save = page.getByRole('button', { name: 'Save footer' });
	await note.fill('Prints on request.');
	await page.getByRole('button', { name: 'Add link' }).click();
	await expect(page.locator('input[name=footerLinkLabel]')).toHaveCount(2);

	for (let i = 0; i < 2; i++) {
		const saved = page.waitForResponse((r) => r.request().method() === 'POST');
		await save.click();
		await saved;
		await expect(page.locator('footer .note')).toHaveText('Prints on request.');
		await expect(note).toHaveValue('Prints on request.');
	}

	await page.reload();
	await expect(note).toHaveValue('Prints on request.');
	await page.waitForLoadState('networkidle');
	await note.fill('');
	await save.click();
	await expect(page.locator('footer .note')).toHaveCount(0);
});

test('selecting text and letting go outside a dialog does not close it', async ({ page }) => {
	await page.getByRole('button', { name: 'Edit profile' }).click();
	const dialog = page.getByRole('dialog', { name: 'Edit profile' });
	const box = (await dialog.locator('#displayName').boundingBox())!;

	await page.mouse.move(box.x + 60, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(5, 5, { steps: 5 });
	await page.mouse.up();
	await expect(dialog).toBeVisible();

	// A click that starts out there is still how it is dismissed.
	await page.mouse.click(5, 5);
	await expect(dialog).toBeHidden();
});

test('a portrait is shown for as long as visitors can see it', async ({ page, playwright }) => {
	const collection = await makeCollection(page, 'Portraits');
	// Narrower than the smallest rendition, so it has no `320.webp` to ask for.
	const [id] = await upload(page, collection, [{ name: 'me.jpg', body: await jpeg(200, 150) }]);
	await saveSettings(page, collection, { visibility: 'public' });

	const profile = { displayName: 'Test Artist', bio: 'Photographs.', accentColor: '#264653' };
	const saveProfile = (avatarPhotoId: string) =>
		page.request.post('/?/profile', { form: { ...profile, avatarPhotoId }, headers: FORM });
	await saveProfile(id);

	const visitor = await playwright.request.newContext({ baseURL: BASE });
	const portrait = async () => {
		const html = await (await visitor.get('/')).text();
		const tag = /<img[^>]*class="avatar[^>]*>/.exec(html)?.[0];
		return tag ? /src="([^"]+)"/.exec(tag)![1] : null;
	};

	const src = await portrait();
	expect(src).toContain(`/i/${id}/`);
	expect((await visitor.get(src!)).status()).toBe(200);
	expect((await visitor.get('/favicon.png')).status()).toBe(200);

	// The same photograph wherever else it is shown small.
	await page.goto(`/admin/collections/${collection.id}`);
	const thumb = await page.locator('.grid img').getAttribute('src');
	expect((await page.request.get(thumb!)).status()).toBe(200);

	// Private: visitors would be sent a picture they are not allowed to load.
	await saveSettings(page, collection, { visibility: 'private' });
	expect(await portrait()).toBeNull();
	await saveSettings(page, collection, { visibility: 'public' });
	expect(await portrait()).toBe(src);

	await page.request.post(`/c/${collection.slug}?/trashPhotos`, {
		form: { ids: id },
		headers: FORM
	});
	expect(await portrait()).toBeNull();
	expect((await visitor.get('/favicon.png')).status()).toBe(404);

	await saveProfile('');
	await visitor.dispose();
});
