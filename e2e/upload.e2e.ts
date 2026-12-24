import { test, expect, type Page } from '@playwright/test';
import sharp from 'sharp';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BASE, jpeg as makeJpeg, makeCollection, upload } from './helpers';

/**
 * Uploading, in a real browser.
 *
 * Drag-and-drop cannot be tested any other way: `DataTransfer`, the `Files`
 * type list, and the browser's rule that a drop is refused unless `dragover`
 * calls `preventDefault` are all browser behaviours with no HTTP equivalent.
 * The seeding in `global-setup` POSTs to the endpoint directly and would pass
 * happily with every drop handler in the app deleted.
 *
 * These run signed in, so owner chrome is on the page. They must not assert
 * bare `[data-photo]` counts the way the anonymous suites do.
 */

const EMAIL = 'e2e@test.com';
const PASSWORD = 'rotatedpassword123';

async function signIn(page: Page) {
	await page.goto('/login');
	/**
	 * Filled only once the page is settled, and checked before submitting.
	 *
	 * This suite failed here perhaps one run in three, always at sign-in and
	 * never on a re-run, and it survived two wrong diagnoses — a rate limit, and
	 * a machine too busy to answer in five seconds. The page state at the moment
	 * of failure gave it away: the **email box was empty**, the password box was
	 * full, and there was no error message anywhere. Nothing had been rejected;
	 * nothing had been submitted.
	 *
	 * Filling begins before hydration finishes, and hydration replaces the input
	 * — so the first value typed is discarded and the second survives. Waiting
	 * for the page to settle and then confirming both boxes still hold what was
	 * typed removes the race rather than widening the window it hides in.
	 */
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

/** A real JPEG, so the file survives the ingest worker rather than failing it. */
async function jpeg(): Promise<Buffer> {
	return sharp({
		create: { width: 600, height: 400, channels: 3, background: { r: 40, g: 90, b: 140 } }
	})
		.jpeg()
		.toBuffer();
}

/**
 * Dispatches a genuine file drag onto the window.
 *
 * Playwright has no native drop-a-file API, so the `DataTransfer` is built in
 * the page. This is what exercises the `types.includes('Files')` guard and the
 * `preventDefault` on `dragover` — both of which are invisible to any test that
 * calls the upload endpoint directly.
 */
async function dropFile(page: Page, name: string, base64: string, mimeType = 'image/jpeg') {
	/**
	 * Wait for the page to settle before dispatching.
	 *
	 * The drop handlers are attached during hydration, and a `DragEvent`
	 * dispatched before that lands on a window with nothing listening — no error,
	 * no upload, nothing to attribute it to. It failed only in a full run, where
	 * the machine is busy enough for hydration to lag the test.
	 */
	await page.waitForLoadState('networkidle');

	await page.evaluate(
		async ({ name, base64, mimeType }) => {
			const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
			const file = new File([bytes], name, { type: mimeType });
			const dt = new DataTransfer();
			dt.items.add(file);

			for (const type of ['dragenter', 'dragover', 'drop']) {
				window.dispatchEvent(
					new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true })
				);
			}
		},
		{ name, base64, mimeType }
	);
}

/**
 * Creates a scratch collection and opens its workbench — which is where the
 * uploader lives this pass; it moves onto `/c/[slug]` with the rest of the
 * inline controls, and these tests follow it there.
 *
 * Deliberately **not** the seeded `sierra`. The transition and viewer suites
 * assert that exactly six photographs are on that page, so uploading into it
 * would break them from another file — the worst kind of failure to attribute.
 * A fresh collection is also private by default, so it cannot alter the
 * anonymous artist page either.
 */
async function newWorkbench(page: Page, title: string) {
	// Created from the artist page, which is the only place it can be done now,
	// and named in place rather than in a dialog.
	await page.goto('/');
	await page.getByRole('button', { name: 'New collection', exact: true }).click();
	const field = page.getByRole('textbox', { name: 'Collection name' });
	await field.fill(title);
	await field.press('Enter');

	// Creating no longer navigates, so go to the collection, then the workbench.
	await page
		.getByRole('link', { name: new RegExp(title, 'i') })
		.first()
		.click();
	await page.getByRole('link', { name: /manage photos/i }).click();
	await expect(page.getByRole('button', { name: /upload photos/i })).toBeVisible();
}

test('choosing a file uploads it and reports progress', async ({ page }) => {
	await signIn(page);
	await newWorkbench(page, 'Chosen Files');

	await page.locator('input[type=file]').setInputFiles({
		name: 'chosen.jpg',
		mimeType: 'image/jpeg',
		buffer: await jpeg()
	});

	// The panel is fixed and lives in the layout, not the page — it has to appear
	// without a navigation.
	await expect(page.getByText('chosen.jpg')).toBeVisible();
	await expect(page.getByText('Uploaded')).toBeVisible({ timeout: 15_000 });
});

test('dropping a file anywhere in the window uploads it to the open collection', async ({
	page
}) => {
	await signIn(page);
	await newWorkbench(page, 'Dropped Files');

	const base64 = (await jpeg()).toString('base64');
	await dropFile(page, 'dropped.jpg', base64);

	await expect(page.getByText('dropped.jpg')).toBeVisible();
	await expect(page.getByText('Uploaded')).toBeVisible({ timeout: 15_000 });
});

/**
 * The positive counterpart to the two negative tests below.
 *
 * Without this one they would both pass if the veil were deleted outright, or
 * never rendered at all — which is exactly the sort of hole that makes a suite
 * feel safe while testing nothing.
 */
test('dragging files over the window names where they will land', async ({ page }) => {
	await signIn(page);
	await newWorkbench(page, 'Veil Check');

	await page.evaluate(() => {
		const dt = new DataTransfer();
		dt.items.add(new File([new Uint8Array([1])], 'x.jpg', { type: 'image/jpeg' }));
		for (const type of ['dragenter', 'dragover']) {
			window.dispatchEvent(
				new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true })
			);
		}
	});

	await expect(page.getByText('Drop to upload')).toBeVisible();
	// Anchored, because the title also appears in the heading, the breadcrumb and
	// the settings form — this must be the veil's own line, not any of those.
	await expect(page.getByText(/^to Veil Check$/)).toBeVisible();
});

test('dragging a photo to reorder does not raise the upload veil', async ({ page }) => {
	await signIn(page);
	await newWorkbench(page, 'Reorder Guard');

	/**
	 * The regression this guards: photo reordering drags a `text/plain` payload,
	 * and a drop handler that engages on any drag at all would black out the
	 * window every time the artist tried to rearrange a collection.
	 */
	await page.evaluate(() => {
		const dt = new DataTransfer();
		dt.setData('text/plain', 'some-photo-id');
		for (const type of ['dragenter', 'dragover']) {
			window.dispatchEvent(
				new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true })
			);
		}
	});

	await expect(page.getByText('Drop to upload')).toHaveCount(0);
});

test('a visitor gets no upload handlers at all', async ({ page }) => {
	await page.goto('/c/sierra');

	const base64 = (await jpeg()).toString('base64');
	await dropFile(page, 'not-mine.jpg', base64);

	// No veil, no queue panel: the overlay is never mounted for a visitor.
	await expect(page.getByText('Drop to upload')).toHaveCount(0);
	await expect(page.getByText('not-mine.jpg')).toHaveCount(0);
});

/**
 * The drop target follows the page, not the app.
 *
 * The gallery has no collection to put files in, so a drop there makes one; a
 * collection page does, so files land straight in it. Both were reachable only
 * from the workbench before, which is the page this overhaul is removing — so
 * these pin the behaviour to where it is going rather than where it was.
 */
test('a photograph dropped on a collection page lands in that collection', async ({ page }) => {
	await signIn(page);

	await page.goto('/');
	await page.getByRole('button', { name: 'New collection', exact: true }).click();
	const field = page.getByRole('textbox', { name: 'Collection name' });
	await field.fill('Dropped Here');
	await field.press('Enter');

	// The collection's own page, not the workbench.
	await page.goto('/c/dropped-here');
	await expect(page.getByText('This collection is empty')).toBeVisible();

	const base64 = (await jpeg()).toString('base64');
	await dropFile(page, 'onto-collection.jpg', base64);

	await expect(page.getByText('onto-collection.jpg')).toBeVisible();
	await expect(page.getByText('Uploaded')).toBeVisible({ timeout: 15_000 });
});

test('a photograph dropped on the gallery is held for a new collection', async ({ page }) => {
	await signIn(page);
	await page.goto('/');

	const base64 = (await jpeg()).toString('base64');
	await dropFile(page, 'onto-gallery.jpg', base64);

	// The gallery has nowhere to put it, so it makes somewhere — and goes there,
	// because a dropped folder is a finished instruction with nothing left to name.
	await expect(page).toHaveURL(/\/c\//, { timeout: 15_000 });
	await expect(page.getByText('onto-gallery.jpg')).toBeVisible();
});

test('a slow upload does not take the cover from a photograph already there', async ({ page }) => {
	await signIn(page);
	const collection = await makeCollection(page, 'Cover Race');
	const cookies = await page.context().cookies();

	/**
	 * Half a photograph, so the server has read the collection, found it empty,
	 * and is waiting for the rest. The queue sends three at once, which makes
	 * this the ordinary case rather than a contrived one.
	 */
	const body = await makeJpeg(800, 600);
	const slow = httpRequest(`${BASE}/api/collections/${collection.slug}/upload?name=slow.jpg`, {
		method: 'POST',
		headers: {
			origin: BASE,
			cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; '),
			'content-type': 'image/jpeg',
			'content-length': body.length
		}
	});
	const answered = new Promise<number>((resolve, reject) => {
		slow.on('response', (res) => {
			res.resume();
			resolve(res.statusCode!);
		});
		slow.on('error', reject);
	});
	slow.write(body.subarray(0, 100));
	await page.waitForTimeout(500);

	const [first] = await upload(page, collection, [{ name: 'first.jpg', body: await makeJpeg() }]);

	slow.end(body.subarray(100));
	expect(await answered).toBe(201);

	const html = await (await page.request.get(`/admin/collections/${collection.id}`)).text();
	expect(/coverPhotoId:"([^"]+)"/.exec(html)?.[1]).toBe(first);
});

test('photographs turn up by themselves once they are processed', async ({ page }) => {
	await signIn(page);
	const collection = await makeCollection(page, 'Turns Up');
	await page.goto(`/c/${collection.slug}`);
	await page.waitForLoadState('networkidle');

	// Large enough that the renditions are not finished before the upload is
	// answered, which is when the page used to look, once, and give up.
	await page.locator('input[type=file]').setInputFiles({
		name: 'large.jpg',
		mimeType: 'image/jpeg',
		buffer: await makeJpeg(5000, 3500)
	});

	await expect(page.locator('[data-photo]')).toHaveCount(1, { timeout: 20_000 });
	await expect(page.getByText('This collection is empty')).toHaveCount(0);
	await expect(page.getByText('processing…')).toHaveCount(0);
});

test('refreshing for new photographs leaves an open one on screen', async ({ page }) => {
	await signIn(page);
	const collection = await makeCollection(page, 'Still Looking');
	await upload(page, collection, [{ name: 'first.jpg', body: await makeJpeg() }]);
	await page.goto(`/c/${collection.slug}`);
	await page.waitForLoadState('networkidle');

	await page.locator('[data-photo] a').first().click();
	await expect(page.locator('.position')).toHaveText('1 / 1');

	await dropFile(page, 'second.jpg', (await makeJpeg(3000, 2000)).toString('base64'));
	await expect(page.locator('.position')).toHaveText('1 / 2', { timeout: 20_000 });
	await expect(page.locator('.viewer')).toBeVisible();
});

test('losing the connection for a moment does not reload the page', async ({ page }) => {
	await signIn(page);
	const collection = await makeCollection(page, 'Dropped Line');
	await page.goto(`/admin/collections/${collection.id}`);
	await page.waitForLoadState('networkidle');
	await page.locator('#description').fill('Not saved yet');

	// Down from just after the photograph is safely on the server.
	let down = false;
	await page.route('**/*', (route) => (down ? route.abort() : route.continue()));
	page.on('response', (response) => {
		if (response.url().includes('/upload?')) down = true;
	});
	await page.locator('input[type=file]').setInputFiles({
		name: 'big.jpg',
		mimeType: 'image/jpeg',
		buffer: await makeJpeg(3000, 2000)
	});
	await expect(page.getByText('Uploaded', { exact: true })).toBeVisible({ timeout: 15_000 });
	await page.waitForTimeout(3000);

	await expect(page.locator('#description')).toHaveValue('Not saved yet');
	await expect(page.locator('aside.panel')).toBeVisible();
});

test('a link clicked while photographs are being processed still works', async ({ page }) => {
	await signIn(page);
	const collection = await makeCollection(page, 'Walk Away');
	await page.goto(`/c/${collection.slug}`);
	await page.waitForLoadState('networkidle');
	await dropFile(page, 'big.jpg', (await makeJpeg(6000, 4000)).toString('base64'));
	await expect(page.getByText('Uploaded', { exact: true })).toBeVisible({ timeout: 15_000 });

	// Slow enough that a refresh is certain to fall due before the page arrives.
	await page.route('**/admin/collections/**/__data.json*', async (route) => {
		await new Promise((done) => setTimeout(done, 5000));
		await route.continue();
	});
	await page.getByRole('link', { name: /manage photos/i }).click();
	await expect(page).toHaveURL(/\/admin\/collections\//, { timeout: 10_000 });
});

test('refreshing for new photographs leaves half-typed settings alone', async ({ page }) => {
	await signIn(page);
	const collection = await makeCollection(page, 'Half Typed');
	await page.goto(`/admin/collections/${collection.id}`);
	await page.waitForLoadState('networkidle');

	await page.locator('#description').fill('Not saved yet');
	await page.locator('[name=zipEnabled]').check();
	await page.locator('#visibility').selectOption('unlisted');
	await page.locator('input[type=file]').setInputFiles({
		name: 'large.jpg',
		mimeType: 'image/jpeg',
		buffer: await makeJpeg(5000, 3500)
	});

	await expect(page.locator('.grid img')).toHaveCount(1, { timeout: 20_000 });
	await expect(page.locator('#description')).toHaveValue('Not saved yet');
	await expect(page.locator('[name=zipEnabled]')).toBeChecked();
	await expect(page.locator('#visibility')).toHaveValue('unlisted');
});

test('the same photograph can be sent twice', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));

	await signIn(page);
	const collection = await makeCollection(page, 'Sent Twice');
	await page.goto(`/admin/collections/${collection.id}`);
	await page.waitForLoadState('networkidle');

	// From disk, so that both really are the one file, with the one date.
	const dir = mkdtempSync(join(tmpdir(), 'vitrine-twice-'));
	const file = join(dir, 'same.jpg');
	writeFileSync(file, await makeJpeg());

	const uploaded = page.locator('aside.panel').getByText('Uploaded', { exact: true });
	await page.locator('input[type=file]').setInputFiles(file);
	await expect(uploaded).toHaveCount(1, { timeout: 15_000 });
	await page.locator('input[type=file]').setInputFiles(file);
	await expect(uploaded).toHaveCount(2, { timeout: 15_000 });

	expect(errors).toEqual([]);
	rmSync(dir, { recursive: true });
});

/**
 * Through the browser's own drag machinery, because a `DataTransfer` built in
 * the page can hold files and not folders. That is exactly the difference that
 * hid this: every test drop worked, and no real folder did.
 */
test('a folder dropped on the gallery becomes a collection of the same name', async ({ page }) => {
	await signIn(page);
	await page.waitForLoadState('networkidle');

	const dir = mkdtempSync(join(tmpdir(), 'vitrine-folder-'));
	const folder = join(dir, 'Milford Sound');
	mkdirSync(join(folder, 'Extras'), { recursive: true });
	writeFileSync(join(folder, 'IMG_10.jpg'), await makeJpeg());
	writeFileSync(join(folder, 'IMG_9.jpg'), await makeJpeg());
	writeFileSync(join(folder, 'Extras', 'more.jpg'), await makeJpeg());
	writeFileSync(join(folder, 'notes.txt'), 'not a photograph');

	const cdp = await page.context().newCDPSession(page);
	for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
		await cdp.send('Input.dispatchDragEvent', {
			type,
			x: 300,
			y: 300,
			data: { items: [], files: [folder], dragOperationsMask: 1 }
		});
	}

	await expect(page).toHaveURL(/\/c\/milford-sound$/, { timeout: 15_000 });
	await expect(page.getByRole('heading', { name: 'Milford Sound', level: 1 })).toBeVisible();
	await expect(page.locator('[data-photo]')).toHaveCount(3, { timeout: 20_000 });
	expect(await page.locator('aside.panel .name').allInnerTexts()).toEqual([
		'IMG_9.jpg',
		'IMG_10.jpg',
		'more.jpg'
	]);
	rmSync(dir, { recursive: true });
});

test('a HEIC photograph is shown like any other', async ({ page }) => {
	await signIn(page);
	const collection = await makeCollection(page, 'From A Phone');
	await page.goto(`/c/${collection.slug}`);

	const file = readFileSync('src/lib/server/images/fixtures/iphone.heic').toString('base64');
	// No type, which is what a browser says about HEIC on most systems.
	await dropFile(page, 'IMG_0001.HEIC', file, '');

	const image = page.locator('[data-photo] img');
	await expect(image).toBeVisible({ timeout: 20_000 });
	// Taken upright, so taller than wide.
	await expect
		.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalHeight > el.naturalWidth))
		.toBe(true);
});
