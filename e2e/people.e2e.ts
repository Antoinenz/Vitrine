import { expect, test } from '@playwright/test';
import { BASE, FORM, jpeg, makeCollection, signIn, upload } from './helpers';

test('somebody who is invited can edit, and cannot do what cannot be undone', async ({
	page,
	browser
}) => {
	test.slow();
	await signIn(page);
	const collection = await makeCollection(page, 'Worked On Together');

	await page.goto('/settings#people');
	await page.waitForLoadState('networkidle');
	const people = page.locator('#people');
	await people.getByRole('button', { name: 'Make an invitation' }).click();
	const link = await people.getByLabel(/Send them this link/).inputValue();
	expect(link).toContain(`${BASE}/join/`);
	await expect(people.getByText('Invited as editor')).toBeVisible();

	const theirs = await browser.newContext({ baseURL: BASE });
	const guest = await theirs.newPage();
	await guest.goto(link);
	await guest.waitForLoadState('networkidle');
	await guest.getByLabel('Email').fill('friend@test.com');
	await guest.getByLabel(/^Password/).fill('a password of my own');
	await guest.getByLabel('The same again').fill('a password of my own');
	await guest.getByRole('button', { name: 'Make my account' }).click();
	await expect(guest).toHaveURL(`${BASE}/`);

	// The private collection is there for them, and so are the tools.
	await expect(guest.getByText('Worked On Together')).toBeVisible();
	await expect(guest.getByRole('button', { name: 'New collection', exact: true })).toBeVisible();
	await expect(guest.getByRole('button', { name: 'Edit profile' })).toHaveCount(0);
	await expect(guest.getByRole('link', { name: 'Site settings' })).toHaveCount(0);
	const [id] = await upload(guest, collection, [{ name: 'theirs.jpg', body: await jpeg() }]);

	// Discarding is theirs to do, and deleting for good is not, asked for directly either.
	await guest.request.post(`/c/${collection.slug}?/trashPhotos`, {
		form: { ids: id },
		headers: FORM
	});
	await guest.goto('/trash');
	await expect(guest.getByRole('heading', { name: 'theirs.jpg' })).toBeVisible();
	await expect(guest.getByRole('button', { name: 'Restore' }).first()).toBeVisible();
	await expect(guest.getByRole('button', { name: /Delete for good|Empty the trash/ })).toHaveCount(
		0
	);
	const refused = await guest.request.post('/trash?/purgePhoto', { form: { id }, headers: FORM });
	expect(refused.status()).toBe(403);
	expect((await guest.request.get('/settings')).status()).toBe(403);
	expect((await guest.request.get('/api/updates')).status()).toBe(403);

	// The link has done what it was for.
	const again = await (await browser.newContext({ baseURL: BASE })).newPage();
	await again.goto(link);
	await expect(again.getByText('This invitation has been used')).toBeVisible();

	// An admin from the next page they open, and then nobody at all.
	await page.reload();
	await page.waitForLoadState('networkidle');
	await people.getByLabel('What friend@test.com may do').selectOption('admin');
	await expect.poll(async () => (await guest.request.get('/settings')).status()).toBe(200);
	expect(await (await guest.request.get('/settings')).text()).not.toContain('Make an invitation');

	await people.getByRole('button', { name: 'Remove friend@test.com' }).click();
	await people.getByRole('button', { name: 'Remove', exact: true }).click();
	await expect(people.getByText('friend@test.com')).toHaveCount(0);
	await guest.goto('/');
	await expect(guest.getByRole('link', { name: 'Sign in' })).toBeVisible();
	await expect(guest.getByText('Worked On Together')).toHaveCount(0);
});
