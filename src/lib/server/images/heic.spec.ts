import { describe, it, expect, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { readable } from './heic';
import { processImage, stripMetadata } from './process';
import { extractExif } from './exif';

vi.setConfig({ testTimeout: 30_000 });

/**
 * As an iPhone held upright writes it: stored 640 by 480 and marked to be turned
 * a quarter clockwise, in Display P3. Red, green over blue, grey, in quarters.
 */
const iphone = () => readFile(new URL('./fixtures/iphone.heic', import.meta.url));

async function colourAt(image: Buffer, x: number, y: number): Promise<number[]> {
	const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
	const at =
		(Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) * info.channels;
	return [...data.subarray(at, at + 3)];
}

const near = (colour: number[], wanted: number[]) =>
	colour.every((value, i) => Math.abs(value - wanted[i]) <= 8);

describe('HEIC photographs', () => {
	it('are opened the right way up, in the right colours', async () => {
		const made = await processImage(await iphone());
		expect([made.width, made.height]).toEqual([480, 640]);

		const shown = made.renditions.find((r) => r.width === 480 && r.format !== 'jpeg');
		// What was top left is top right after the turn. The numbers are the P3
		// colours in the file as sRGB; without the profile they would come out as
		// written, 200 50 50 and 50 50 200.
		expect(await colourAt(shown!.data, 0.75, 0.25)).toSatisfy((c) => near(c, [218, 24, 40]));
		expect(await colourAt(shown!.data, 0.25, 0.25)).toSatisfy((c) => near(c, [50, 50, 208]));
	});

	it('say which camera took them', async () => {
		const { exif } = await extractExif(await iphone());
		expect(exif).toMatchObject({ camera: 'Apple iPhone 15', aperture: 'f/1.8', iso: 64 });
		expect(exif.takenAt).toBe('2026-12-01T18:30:00.000Z');
	});

	it('can be handed out as a JPEG without their metadata', async () => {
		const metadata = await sharp(await stripMetadata(await iphone())).metadata();
		expect(metadata).toMatchObject({ format: 'jpeg', width: 480, height: 640 });
		expect(metadata.exif).toBeUndefined();
	});

	it('survive several being opened at once', async () => {
		const file = await iphone();
		const opened = await Promise.all([readable(file), readable(file), readable(file)]);
		for (const one of opened) expect((await sharp(one).metadata()).format).toBe('tiff');
	});

	it('say so when they are damaged', async () => {
		const file = await iphone();
		// The picture is at the end, and the description of it at the start.
		const cut = file.subarray(0, file.length - 1200);
		await expect(readable(cut)).rejects.toThrow(/Could not open this photograph/);
		// And one that cannot be opened does not hold up the next.
		await expect(readable(await iphone())).resolves.toBeInstanceOf(Buffer);
	});

	it('are the only files touched', async () => {
		const blank = sharp({ create: { width: 8, height: 8, channels: 3, background: '#888' } });
		for (const file of [await blank.jpeg().toBuffer(), await blank.avif().toBuffer()]) {
			expect(await readable(file)).toBe(file);
		}
		const junk = Buffer.from('heic');
		expect(await readable(junk)).toBe(junk);
	});
});
