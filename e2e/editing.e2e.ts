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
		() => page.goto(`/c/${collection.slug}?settings`),
		async () => {
			await page.goto(`/c/${collection.slug}`);
			await page.waitForLoadState('networkidle');
			await page.getByRole('button', { name: 'Settings', exact: true }).click();
		}
	];

	for (const arrive of arrivals) {
		await arrive();
		await expect(page.locator('#title')).toHaveValue('Kept Settings');
		await page.waitForLoadState('networkidle');
		const before = await fields(page);
		expect(before).toEqual([
			'title=Kept Settings',
			'description=Kept words',
			'slug=kept-settings',
			'datedAt=',
			'visibility=unlisted',
			'password=',
			'downloadsEnabled=on',
			'metadataFields=camera'
		]);

		await page.getByRole('button', { name: 'Save settings' }).click();
		await expect(page.locator('form.settings')).toHaveCount(0);
		await page.getByRole('button', { name: 'Settings', exact: true }).click();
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
	await page.goto(`/c/${collection.slug}`);
	await page.waitForLoadState('networkidle');
	await page.locator('[data-photo]').click({ button: 'right' });
	await page.getByRole('button', { name: 'Caption…' }).click();
	const thumb = await page.locator('.which img').getAttribute('src');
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

test('a mistake in the settings is explained, and Cancel throws it away', async ({ page }) => {
	await makeCollection(page, 'Taken Address');
	const collection = await makeCollection(page, 'Wants It Too');
	// The address the settings used to have.
	await page.goto(`/admin/collections/${collection.id}`);
	await expect(page).toHaveURL(`/c/${collection.slug}?settings`);
	await page.waitForLoadState('networkidle');

	const dialog = page.getByRole('dialog', { name: 'Collection settings' });
	await dialog.locator('#slug').fill('taken-address');
	await dialog.getByRole('button', { name: 'Save settings' }).click();
	await expect(dialog.getByRole('alert')).toHaveText(/already uses \/c\/taken-address/);
	await expect(dialog.locator('#slug')).toHaveValue('taken-address');

	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(page).toHaveURL(`/c/${collection.slug}`);
	await page.getByRole('button', { name: 'Settings', exact: true }).click();
	await expect(dialog.locator('#slug')).toHaveValue('wants-it-too');
	await expect(dialog.getByRole('alert')).toHaveCount(0);

	// A new address takes the page with it.
	await dialog.locator('#slug').fill('its-own-address');
	await dialog.getByRole('button', { name: 'Save settings' }).click();
	await expect(page).toHaveURL('/c/its-own-address');
	await expect(dialog).toBeHidden();
	expect((await page.request.get(`/c/${collection.slug}`)).status()).toBe(404);
});

test('photographs are reordered and captioned where they are', async ({ page }) => {
	const collection = await makeCollection(page, 'Arranged Here');
	const [a, b, c] = await upload(page, collection, [
		{ name: 'a.jpg', body: await jpeg() },
		{ name: 'b.jpg', body: await jpeg() },
		{ name: 'c.jpg', body: await jpeg() }
	]);
	await page.goto(`/c/${collection.slug}`);
	await page.waitForLoadState('networkidle');

	const order = () =>
		page
			.locator('[data-photo]')
			.evaluateAll((all) => all.map((el) => (el as HTMLElement).dataset.photo));
	const saved = async () => {
		const html = await (await page.request.get(`/c/${collection.slug}`)).text();
		return [...html.matchAll(/data-photo="([^"]+)"/g)].map((m) => m[1]);
	};
	expect(await order()).toEqual([a, b, c]);

	await page.getByRole('button', { name: 'Reorder', exact: true }).click();
	// They shake, which is never still enough for Playwright to click on one.
	await page.addStyleTag({ content: '.grid figure { animation: none !important; }' });
	await page.getByRole('button', { name: 'Move a.jpg later' }).click();
	await expect.poll(saved).toEqual([b, a, c]);
	expect(await order()).toEqual([b, a, c]);

	await page.locator(`[data-photo="${c}"]`).dragTo(page.locator(`[data-photo="${b}"]`));
	await expect.poll(saved).toEqual([c, b, a]);
	expect(await order()).toEqual([c, b, a]);
	await page.getByRole('button', { name: 'Done' }).click();

	await page.locator(`[data-photo="${a}"]`).click({ button: 'right' });
	await page.getByRole('button', { name: 'Caption…' }).click();
	await page.locator('#caption').fill('Above the lake');
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page.locator('figcaption')).toHaveText('Above the lake');
});

test('a caption is written while looking at the photograph', async ({ page, playwright }) => {
	const collection = await makeCollection(page, 'Told Stories');
	const [a, b] = await upload(page, collection, [
		{ name: 'a.jpg', body: await jpeg() },
		{ name: 'b.jpg', body: await jpeg() }
	]);
	await saveSettings(page, collection, { visibility: 'unlisted' });
	await page.goto(`/c/${collection.slug}`);
	await page.waitForLoadState('networkidle');
	await page.locator(`[data-photo="${a}"] a`).click();

	const viewer = page.getByRole('dialog', { name: /photograph 1 of 2/ });
	const dialog = page.getByRole('dialog', { name: 'Caption' });
	const field = dialog.getByLabel('Caption', { exact: true });
	await viewer.getByRole('button', { name: 'Add caption' }).click();
	await expect(field).toBeFocused();

	// Every key the viewer has a use for, which are all needed to write.
	await page.keyboard.type('i c - 0 + =');
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('Home');
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await expect(viewer).toBeVisible();

	await page.keyboard.press('c');
	await expect(field).toHaveValue('');
	const story = 'First light\n\nWe walked up in the dark, and it was worth it.';
	await field.fill(story);
	await field.press('Control+Enter');
	await expect(dialog).toBeHidden();
	await expect(viewer.locator('.caption')).toHaveText(story, { useInnerText: true });
	await expect(page).toHaveURL(`/c/${collection.slug}/${a}`);
	await expect(viewer.getByRole('button', { name: 'Edit caption' })).toBeVisible();
	await expect(page.locator('figcaption')).toHaveText('First light');

	// Opened by its own address, which is another page.
	await page.goto(`/c/${collection.slug}/${b}`);
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: 'Add caption' }).click();
	await field.fill('The way down');
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(dialog).toBeHidden();
	await expect(page.locator('.viewer .caption')).toHaveText('The way down');

	const visitor = await playwright.request.newContext({ baseURL: BASE });
	const html = await (await visitor.get(`/c/${collection.slug}/${a}`)).text();
	expect(html).toContain('<meta property="og:description" content="First light');
	expect(html).toContain('it was worth it.</p>');
	expect(html).not.toMatch(/Edit caption|Add caption|a\.jpg/);
	await visitor.dispose();
});

test('a photograph that cannot be processed says why, to the artist only', async ({
	page,
	playwright
}) => {
	const collection = await makeCollection(page, 'Went Wrong');
	await saveSettings(page, collection, { visibility: 'unlisted' });
	await page.request.post(`/api/collections/${collection.slug}/upload?name=secret-name.jpg`, {
		headers: { ...FORM, 'content-type': 'image/jpeg' },
		data: Buffer.from('not a photograph')
	});

	await expect(async () => {
		await page.goto(`/c/${collection.slug}`);
		await expect(page.getByRole('button', { name: '1 couldn’t be processed' })).toBeVisible({
			timeout: 500
		});
	}).toPass({ timeout: 20_000 });
	await page.waitForLoadState('networkidle');

	const visitor = await playwright.request.newContext({ baseURL: BASE });
	expect(await (await visitor.get(`/c/${collection.slug}`)).text()).not.toContain('secret-name');
	await visitor.dispose();

	await page.getByRole('button', { name: '1 couldn’t be processed' }).click();
	const dialog = page.getByRole('dialog', { name: 'Couldn’t be processed' });
	await expect(dialog.locator('.error')).toHaveText(/unsupported image format/i);
	await dialog.getByRole('button', { name: 'Move secret-name.jpg to trash' }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByRole('button', { name: /couldn’t be processed/ })).toHaveCount(0);
});
