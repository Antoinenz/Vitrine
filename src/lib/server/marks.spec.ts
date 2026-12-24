import { beforeEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { db } from './db';
import { users, type User } from './db/schema';
import { findWatermark, markFor, removeWatermark, saveWatermark } from './marks';

const user = { id: 'u1' } as User;

beforeEach(() => {
	db.delete(users).run();
	db.insert(users).values({ id: 'u1', email: 'a@b.c', passwordHash: 'x' }).run();
});

const png = async (width = 60, background = '#fff') =>
	'data:image/png;base64,' +
	(
		await sharp({ create: { width, height: 20, channels: 4, background } })
			.png()
			.toBuffer()
	).toString('base64');

const save = (fields: Record<string, string>) => {
	const data = new FormData();
	const all = { position: 'centre', size: '20', opacity: '50', ...fields };
	for (const [name, value] of Object.entries(all)) data.append(name, value);
	return saveWatermark(user, data);
};

describe('saving the watermark', () => {
	it('keeps the picture when only its place changes, but is a different watermark', async () => {
		await save({ image: await png(), text: '© Somebody' });
		const first = findWatermark('u1')!;
		await save({ position: 'tiled', text: '© Somebody' });
		const second = findWatermark('u1')!;

		expect(second.image).toEqual(first.image);
		expect(second.version).not.toBe(first.version);
		// Going back is going back, so nothing is made that a browser already has.
		await save({ text: '© Somebody' });
		expect(findWatermark('u1')!.version).toBe(first.version);
	});

	it('refuses what is not a picture', async () => {
		await expect(save({})).rejects.toThrow(/first/);
		await expect(save({ image: 'https://example.com/a.png' })).rejects.toThrow(/could not be used/);
		await expect(
			save({ image: `data:image/png;base64,${Buffer.from('hello').toString('base64')}` })
		).rejects.toThrow(/could not be read/);
		await expect(save({ image: await png(), position: 'elsewhere' })).rejects.toThrow(/position/);
		expect(findWatermark('u1')).toBeUndefined();
	});

	it('brings what it is given within bounds', async () => {
		await save({ image: await png(3000), size: '900', opacity: '-4' });
		const { image, size, opacity } = findWatermark('u1')!;
		expect((await sharp(image).metadata()).width).toBe(1600);
		expect([size, opacity]).toEqual([60, 10]);
	});

	it('is only for the collections that ask', async () => {
		const collection = { ownerId: 'u1', watermark: true };
		expect(markFor(collection)).toBeNull();
		await save({ image: await png() });
		expect(markFor(collection)).not.toBeNull();
		expect(markFor({ ...collection, watermark: false })).toBeNull();
		removeWatermark(user);
		expect(markFor(collection)).toBeNull();
	});
});
