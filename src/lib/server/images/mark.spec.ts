import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { MARK_POSITIONS } from '$lib/watermark';
import { overlays, type Mark } from './mark';

const mark = async (width: number, height: number, looks: Partial<Mark> = {}): Promise<Mark> => ({
	image: await sharp({ create: { width, height, channels: 4, background: '#fff' } })
		.png()
		.toBuffer(),
	position: 'centre',
	size: 60,
	opacity: 100,
	version: 'v',
	...looks
});
const black = (width: number, height: number) =>
	sharp({ create: { width, height, channels: 3, background: '#000' } });

describe('putting a watermark on a picture', () => {
	it('is accepted by sharp whatever the shapes are', async () => {
		// It refuses a layer even one pixel larger than what it goes on.
		for (const [width, height] of [
			[640, 427],
			[90, 700],
			[1200, 60],
			[3, 3]
		]) {
			for (const position of MARK_POSITIONS) {
				for (const [w, h] of [
					[900, 60],
					[50, 800],
					[1, 1]
				]) {
					const layers = await overlays(await mark(w, h, { position }), { width, height });
					await expect(
						black(width, height).composite(layers).raw().toBuffer()
					).resolves.toBeTruthy();
				}
			}
		}
	});

	it('is as strong as it was asked to be', async () => {
		const layers = await overlays(await mark(100, 50, { opacity: 50 }), {
			width: 300,
			height: 200
		});
		const { data } = await black(300, 200)
			.composite(layers)
			.removeAlpha()
			.raw()
			.toBuffer({ resolveWithObject: true });
		expect(data[(100 * 300 + 150) * 3]).toBeGreaterThan(110);
		expect(data[(100 * 300 + 150) * 3]).toBeLessThan(145);
		expect(data[0]).toBe(0);
	});
});
