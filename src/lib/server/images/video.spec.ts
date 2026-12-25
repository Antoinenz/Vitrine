import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FFMPEG_PATH } from '../config';
import type { Mark } from './mark';
import {
	canProcessVideo,
	detailsFrom,
	makeCopy,
	makeFilm,
	posterOf,
	probe,
	servedSize
} from './video';

describe('servedSize', () => {
	it('is at most Full HD, whichever way up, and never larger than it was', () => {
		expect(servedSize({ width: 3840, height: 2160 })).toEqual({ width: 1920, height: 1080 });
		expect(servedSize({ width: 2160, height: 3840 })).toEqual({ width: 1080, height: 1920 });
		expect(servedSize({ width: 640, height: 480 })).toEqual({ width: 640, height: 480 });
		// Square is held by its short side.
		expect(servedSize({ width: 3000, height: 3000 })).toEqual({ width: 1080, height: 1080 });
	});

	it('is even, which the encoder insists on', () => {
		expect(servedSize({ width: 641, height: 361 })).toEqual({ width: 642, height: 362 });
	});
});

describe('detailsFrom', () => {
	it('reads what an iPhone writes, on its own clock', () => {
		expect(
			detailsFrom({
				creation_time: '2026-01-02T20:30:00.000000Z',
				'com.apple.quicktime.creationdate': '2026-01-03T09:30:00+1300',
				'com.apple.quicktime.make': 'Apple',
				'com.apple.quicktime.model': 'iPhone 17 Pro',
				'com.apple.quicktime.location.ISO6709': '-36.8485+174.7633+012.000/'
			})
		).toEqual({
			camera: 'Apple iPhone 17 Pro',
			takenAt: '2026-01-03T09:30:00.000Z',
			location: { lat: -36.8485, lon: 174.7633 }
		});
	});

	it('does not believe a clock that was never set', () => {
		expect(detailsFrom({ creation_time: '1904-01-01T00:00:00.000000Z' })).toEqual({});
		expect(detailsFrom({})).toEqual({});
	});
});

describe.skipIf(!canProcessVideo())('making a film', () => {
	let dir: string;
	const at = (name: string) => join(dir, name);
	const ffmpeg = (...args: string[]) =>
		execFileSync(FFMPEG_PATH, ['-loglevel', 'error', '-y', ...args]);

	/** Two seconds of red, with a sound. */
	const record = (name: string, size: string, ...how: string[]) => {
		ffmpeg(
			...['-f', 'lavfi', '-i', `color=red:s=${size}:r=10:d=2`],
			...['-f', 'lavfi', '-i', 'sine=d=2', '-shortest'],
			...how,
			at(name)
		);
		return at(name);
	};

	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'vitrine-video-'));
	});
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	async function made(path: string, mark: Mark | null = null) {
		const found = await probe(path);
		const to = at(`out-${crypto.randomUUID()}`);
		await makeFilm(path, to, found, mark);
		return { found, to, film: await probe(to) };
	}

	it('keeps the picture of what a browser can play already', async () => {
		const path = record('plain.mp4', '320x240', '-c:v', 'libx264', '-pix_fmt', 'yuv420p');
		const { film, to } = await made(path);
		expect(film).toMatchObject({ width: 320, height: 240, codec: 'h264' });
		const picture = (file: string) =>
			execFileSync(FFMPEG_PATH, [
				'-v',
				'error',
				'-i',
				file,
				'-map',
				'0:v',
				'-c',
				'copy',
				'-f',
				'md5',
				'-'
			]);
		expect(picture(to)).toEqual(picture(path));
	});

	it('makes everything else into something it can, without the place it was taken', async () => {
		const place = ['-metadata', 'location=-36.8485+174.7633/'];
		const path = record('other.mov', '2560x1440', '-c:v', 'mpeg4', ...place);
		const { found, film } = await made(path);
		expect(found.exif.location).toEqual({ lat: -36.8485, lon: 174.7633 });
		expect(film).toMatchObject({ width: 1920, height: 1080, codec: 'h264', pixels: 'yuv420p' });
		expect(film.duration).toBeCloseTo(2, 0);
		expect(film.exif).toEqual({});
	});

	it('turns what was held upright the right way up, in the poster as well', async () => {
		const flat = record('flat.mp4', '320x240', '-c:v', 'libx264', '-pix_fmt', 'yuv420p');
		// Written into the file as a phone does it: ffmpeg's own way of asking for
		// this has changed from one version to the next.
		const bytes = readFileSync(flat);
		const matrix = bytes.indexOf('tkhd') + 44;
		[0, 1, 0, -1, 0, 0, 240, 0].forEach((n, i) => bytes.writeInt32BE(n * 65536, matrix + i * 4));
		writeFileSync(at('upright.mp4'), bytes);
		const { found, film } = await made(at('upright.mp4'));
		expect(found).toMatchObject({ width: 240, height: 320, plain: false });
		expect(film).toMatchObject({ width: 240, height: 320, plain: true });

		const poster = await sharp(await posterOf(at('upright.mp4'), found)).metadata();
		expect(poster).toMatchObject({ width: 240, height: 320 });
	});

	it('puts the watermark in the film', async () => {
		const path = record('signed.mp4', '320x240', '-c:v', 'libx264', '-pix_fmt', 'yuv420p');
		const image = await sharp({
			create: { width: 200, height: 100, channels: 4, background: '#0000ff' }
		})
			.png()
			.toBuffer();
		const mark: Mark = { image, position: 'centre', size: 30, opacity: 100, version: 'v' };
		const { film, to } = await made(path, mark);

		const { data, info } = await sharp(await posterOf(to, film))
			.raw()
			.toBuffer({ resolveWithObject: true });
		const pixel = (x: number, y: number) => {
			const i = (y * info.width + x) * info.channels;
			return [data[i], data[i + 2]];
		};
		const [red, blue] = pixel(160, 120);
		expect(blue).toBeGreaterThan(red);
		const [cornerRed, cornerBlue] = pixel(5, 5);
		expect(cornerRed).toBeGreaterThan(cornerBlue);
	});

	it('copies a video for download without its metadata and without a loss', async () => {
		const place = ['-metadata', 'location=-36.8485+174.7633/'];
		const path = record('taken.mov', '640x480', '-c:v', 'mpeg4', ...place);
		const to = at('copy.mov');
		await makeCopy(path, to, await probe(path), null);

		expect(readFileSync(to).includes('-36.8485')).toBe(false);
		expect(await probe(to)).toMatchObject({ width: 640, height: 480, codec: 'mpeg4', exif: {} });
		const streams = (file: string) =>
			execFileSync(FFMPEG_PATH, ['-v', 'error', '-i', file, '-c', 'copy', '-f', 'md5', '-']);
		expect(streams(to)).toEqual(streams(path));
	});

	it('puts the watermark in a copy as large as the original', async () => {
		const path = record('large.mp4', '2560x1440', '-c:v', 'libx264', '-pix_fmt', 'yuv420p');
		const image = await sharp({
			create: { width: 200, height: 100, channels: 4, background: '#0000ff' }
		})
			.png()
			.toBuffer();
		const mark: Mark = { image, position: 'centre', size: 30, opacity: 100, version: 'v' };
		const to = at('large-copy.mp4');
		const found = await probe(path);
		await makeCopy(path, to, found, mark);

		const copy = await probe(to);
		expect(copy).toMatchObject({ width: 2560, height: 1440, codec: 'h264', sound: found.sound });
		const [red, , blue] = await sharp(await posterOf(to, copy))
			.extract({ left: 1280, top: 720, width: 1, height: 1 })
			.raw()
			.toBuffer();
		expect(blue).toBeGreaterThan(red);
	});

	it('says so when there is nothing to see', async () => {
		ffmpeg('-f', 'lavfi', '-i', 'sine=d=1', at('song.m4a'));
		await expect(probe(at('song.m4a'))).rejects.toThrow('There is no picture in this file');
	});
});
