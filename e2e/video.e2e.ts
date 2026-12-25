import { statSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import {
	BASE,
	film,
	HAS_FFMPEG,
	jpeg,
	makeCollection,
	saveSettings,
	signIn,
	upload
} from './helpers';

test.skip(!HAS_FFMPEG, 'There is no ffmpeg here');

const PLACE = '-36.8485';
const TYPE = 'video/quicktime';

/**
 * The browser the tests run in was built without the codec that every other one
 * has, so it is given the same kind of film in one that it can play.
 */
async function playable(page: Page) {
	const body = film(3, '-c:v', 'libvpx', '-c:a', 'libvorbis', '-f', 'webm');
	await page.route('**/film.mp4*', (route) => route.fulfill({ contentType: 'video/webm', body }));
}

test('a video is in the gallery like a photograph, and plays when asked', async ({ page }) => {
	await signIn(page);
	await playable(page);
	const collection = await makeCollection(page, 'Moving Pictures');
	await upload(page, collection, [
		{ name: 'a.mov', body: film(3), type: TYPE },
		{ name: 'b.jpg', body: await jpeg() }
	]);

	await page.goto(`/c/${collection.slug}`);
	await page.waitForLoadState('networkidle');
	await expect(page.locator('header.head')).toContainText('1 photograph, 1 video');
	await expect(page.locator('[data-photo]').first()).toContainText('0:03');

	await page.locator('[data-photo] a').first().click();
	const viewer = page.getByRole('dialog', { name: /video 1 of 2/ });
	const video = viewer.locator('video');
	await expect(viewer.getByRole('button', { name: 'Play' })).toBeVisible();
	await expect(video).toHaveCount(0);

	const paused = () => video.evaluate((el: HTMLVideoElement) => el.paused);
	await viewer.getByRole('button', { name: 'Play' }).click();
	await expect
		.poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
		.toBeGreaterThan(0);

	// As large as the picture was, and no larger.
	const drawn = await video.boundingBox();
	expect(drawn!.width / drawn!.height).toBeCloseTo(640 / 360, 1);

	await page.keyboard.press('Space');
	await expect.poll(paused).toBe(true);

	// The arrows still go through the collection, and leave no sound behind.
	await page.keyboard.press('ArrowRight');
	await expect(page.getByRole('dialog', { name: /photograph 2 of 2/ })).toBeVisible();
	await expect(video).toHaveCount(0);
	await page.keyboard.press('ArrowLeft');
	await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
	await page.keyboard.press('Space');
	await expect.poll(paused).toBe(false);
});

test('a film is sent a piece at a time, to those who may see it', async ({ page, playwright }) => {
	await signIn(page);
	const collection = await makeCollection(page, 'In Pieces');
	const [id] = await upload(page, collection, [{ name: 'a.mov', body: film(), type: TYPE }]);
	const visitor = await playwright.request.newContext({ baseURL: BASE });
	const src = `/i/${id}/film.mp4`;
	expect((await visitor.get(src)).status()).toBe(404);

	await saveSettings(page, collection, { visibility: 'unlisted' });
	const whole = await visitor.get(src);
	const body = await whole.body();
	expect(whole.headers()).toMatchObject({ 'content-type': 'video/mp4', 'accept-ranges': 'bytes' });
	expect(body.includes(PLACE)).toBe(false);

	const part = await visitor.get(src, { headers: { range: 'bytes=10-19' } });
	expect(part.status()).toBe(206);
	expect(part.headers()['content-range']).toBe(`bytes 10-19/${body.length}`);
	expect(await part.body()).toEqual(body.subarray(10, 20));

	const beyond = await visitor.get(src, { headers: { range: `bytes=${body.length}-` } });
	expect(beyond.status()).toBe(416);
	const known = await visitor.get(src, { headers: { 'if-none-match': whole.headers().etag } });
	expect(known.status()).toBe(304);
});

test('a downloaded video leaves without its metadata when that is asked for', async ({
	page,
	playwright
}) => {
	await signIn(page);
	const collection = await makeCollection(page, 'Taken Away');
	const original = film();
	const [id] = await upload(page, collection, [{ name: 'a.mov', body: original, type: TYPE }]);
	const visitor = await playwright.request.newContext({ baseURL: BASE });
	const options = { visibility: 'unlisted', downloadsEnabled: 'on', zipEnabled: 'on' };

	await saveSettings(page, collection, options);
	expect(await (await visitor.get(`/api/photos/${id}/download`)).body()).toEqual(original);

	// The film first, and the whole of it as soon as there is a copy.
	await saveSettings(page, collection, { ...options, stripExifOnDownload: 'on' });
	const download = () => visitor.get(`/api/photos/${id}/download`);
	expect((await (await download()).body()).includes(PLACE)).toBe(false);
	await expect
		.poll(async () => (await download()).headers()['content-disposition'], { timeout: 20_000 })
		.toContain('a.mov');
	const stripped = await download();
	expect((await stripped.body()).includes(PLACE)).toBe(false);
	const zip = await (await visitor.get(`/api/collections/${collection.slug}/download`)).body();
	expect(zip.includes('taken-away/1.mov')).toBe(true);
	expect(zip.includes(PLACE)).toBe(false);

	// What the artist gets back is what the artist put in.
	expect(await (await page.request.get(`/api/photos/${id}/download`)).body()).toEqual(original);
});

test('a large video carries on from where it was interrupted', async ({ page }, info) => {
	test.slow();
	await signIn(page);
	const collection = await makeCollection(page, 'Longer Than Most');
	await page.goto(`/c/${collection.slug}`);
	await page.waitForLoadState('networkidle');

	// Forty megabytes, so two pieces, and the second is cut off once.
	const path = info.outputPath('long.mov');
	writeFileSync(path, film(4, '-c:v', 'rawvideo', '-pix_fmt', 'uyvy422'));
	expect(statSync(path).size).toBeGreaterThan(33 * 1024 * 1024);
	const offsets: string[] = [];
	await page.route('**/api/uploads/*?offset=*', (route) => {
		offsets.push(new URL(route.request().url()).searchParams.get('offset')!);
		return offsets.length === 2 ? route.abort() : route.continue();
	});
	await page.locator('input[type=file]').first().setInputFiles(path);

	await expect(page.locator('[data-photo]')).toHaveCount(1, { timeout: 60_000 });
	await expect(page.locator('[data-photo]')).toContainText('0:04');
	expect(offsets).toEqual(['0', String(32 * 1024 * 1024), String(32 * 1024 * 1024)]);
});
