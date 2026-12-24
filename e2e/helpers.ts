import { expect, type Page } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

/**
 * Shared setup for the suites that make their own collections.
 *
 * Everything here goes over HTTP rather than through the interface, so a test
 * about downloads does not fail because a button moved. Fresh collections,
 * never the seeded `sierra`: the anonymous suites count the photographs on it.
 */

export const BASE = 'http://localhost:4173';
export const EMAIL = 'e2e@test.com';
export const PASSWORD = 'rotatedpassword123';

/** What a browser's own form post sends; without it SvelteKit answers in JSON. */
export const FORM = { Origin: BASE, Accept: 'text/html' };

/** Signs in by filling the form, once hydration has stopped replacing it. */
export async function signIn(page: Page, next = '') {
	await page.goto('/login' + (next && `?next=${encodeURIComponent(next)}`));
	await page.waitForLoadState('networkidle');

	const email = page.getByLabel('Email');
	const password = page.getByLabel('Password');
	await email.fill(EMAIL);
	await password.fill(PASSWORD);
	await expect(email).toHaveValue(EMAIL);
	await expect(password).toHaveValue(PASSWORD);

	await page.getByRole('button', { name: /sign in/i }).click();
	await page.waitForURL((url) => url.pathname !== '/login');
}

let shade = 0;

/** A JPEG unlike any other made in this run, so no two share a content hash. */
export function jpeg(width = 600, height = 400, camera?: string): Promise<Buffer> {
	shade = (shade + 1) % 256;
	let image = sharp({
		create: { width, height, channels: 3, background: { r: shade, g: 90, b: 140 } }
	});
	if (camera) image = image.withExif({ IFD0: { Make: 'Test', Model: camera } });
	return image.jpeg().toBuffer();
}

/** Whether there is an ffmpeg to make videos with, for the tests as for the gallery. */
export const HAS_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0;

/** A short film with a sound in it, unlike any other in this run. */
export function film(seconds = 3, ...how: string[]): Buffer {
	const dir = mkdtempSync(join(tmpdir(), 'vitrine-e2e-'));
	const path = join(dir, 'film.mov');
	shade = (shade + 1) % 256;
	const colour = `0x${shade.toString(16).padStart(2, '0')}5a8c`;
	try {
		execFileSync('ffmpeg', [
			...['-loglevel', 'error', '-f', 'lavfi', '-i', `color=${colour}:s=640x360:r=25`],
			...['-f', 'lavfi', '-i', 'sine', '-t', String(seconds)],
			...['-metadata', 'location=-36.8485+174.7633/', ...how, path]
		]);
		return readFileSync(path);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** Where the page's own data names the collection it is about. */
export const COLLECTION_ID = /collection:\{id:"([0-9a-f-]{36})"/;

export type Collection = { id: string; slug: string; title: string };

export async function makeCollection(page: Page, title: string): Promise<Collection> {
	await page.request.post('/?/createCollection', { form: { title }, headers: FORM });
	const slug = title.toLowerCase().replaceAll(' ', '-');
	const html = await (await page.request.get(`/c/${slug}`)).text();
	const id = COLLECTION_ID.exec(html)?.[1];
	if (!id) throw new Error(`No collection at /c/${slug}`);
	return { id, slug, title };
}

/** Saves the settings form. Checkboxes left out are switched off. */
export async function saveSettings(
	page: Page,
	collection: Collection,
	fields: Record<string, string>
) {
	const res = await page.request.post(`/c/${collection.slug}?/settings`, {
		form: { title: collection.title, slug: collection.slug, visibility: 'private', ...fields },
		headers: FORM
	});
	expect(res.ok()).toBe(true);
}

/** Uploads photographs and waits until every one is on the page. */
export async function upload(
	page: Page,
	collection: Collection,
	files: { name: string; body: Buffer; type?: string }[]
): Promise<string[]> {
	const ids: string[] = [];
	for (const { name, body, type = 'image/jpeg' } of files) {
		const res = await page.request.post(
			`/api/collections/${collection.slug}/upload?name=${encodeURIComponent(name)}`,
			{ headers: { ...FORM, 'content-type': type }, data: body }
		);
		expect(res.ok()).toBe(true);
		ids.push((await res.json()).id);
	}

	await expect
		.poll(
			async () => {
				const html = await (await page.request.get(`/c/${collection.slug}`)).text();
				// Shown, not merely mentioned: the page also says which one is the cover.
				return ids.filter((id) => html.includes(`data-photo="${id}"`)).length;
			},
			{ timeout: 30_000 }
		)
		.toBe(ids.length);

	return ids;
}
