import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { db } from './db';
import { watermarks, type User, type Watermark } from './db/schema';
import type { Mark } from './images/mark';
import { MARK_OPACITY, MARK_POSITIONS, MARK_SIZE, type MarkPosition } from '$lib/watermark';

/**
 * The artist's watermark. There is one for the whole site, and each collection
 * says whether its photographs carry it.
 */

/** Thrown for anything the artist can fix by editing the form. */
export class WatermarkInputError extends Error {}

export function findWatermark(ownerId: string): Watermark | undefined {
	return db.select().from(watermarks).where(eq(watermarks.userId, ownerId)).get();
}

/**
 * The mark on what a collection's visitors download, or null.
 *
 * A collection can ask for a watermark while there is none. Nothing happens until
 * there is one, and then it is what was asked for all along.
 */
export function markFor(collection: { ownerId: string; watermark: boolean }): Mark | null {
	return collection.watermark ? (findWatermark(collection.ownerId) ?? null) : null;
}

const MOST_BYTES = 4 * 1024 * 1024;
const MOST_PIXELS = 1600;

/** The picture sent by the settings page, as a PNG no larger than it need be. */
async function pictureFrom(value: string): Promise<Buffer | null> {
	if (!value) return null;
	const encoded = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(value)?.[1];
	if (!encoded || encoded.length > MOST_BYTES) {
		throw new WatermarkInputError('That picture could not be used. Try a smaller PNG.');
	}
	try {
		// Made again rather than stored as sent, so that what is kept is certainly a
		// picture and carries nothing else.
		return await sharp(Buffer.from(encoded, 'base64'), { limitInputPixels: 4096 * 4096 })
			.resize(MOST_PIXELS, MOST_PIXELS, { fit: 'inside', withoutEnlargement: true })
			.ensureAlpha()
			.png()
			.toBuffer();
	} catch (err) {
		throw new WatermarkInputError('That picture could not be read.', { cause: err });
	}
}

/** Saves the watermark. Without a new picture, the one there is is kept. */
export async function saveWatermark(user: User, data: FormData): Promise<void> {
	const number = (name: string, { min, max }: { min: number; max: number }) => {
		const value = Math.round(Number(data.get(name)));
		if (!Number.isFinite(value)) throw new WatermarkInputError('That is not a number.');
		return Math.min(max, Math.max(min, value));
	};

	const position = String(data.get('position') ?? '') as MarkPosition;
	if (!MARK_POSITIONS.includes(position)) throw new WatermarkInputError('Unknown position.');

	const image =
		(await pictureFrom(String(data.get('image') ?? ''))) ?? findWatermark(user.id)?.image;
	if (!image) throw new WatermarkInputError('Type some words or choose a picture first.');

	const looks = {
		image,
		position,
		size: number('size', MARK_SIZE),
		opacity: number('opacity', MARK_OPACITY)
	};
	const version = createHash('sha256')
		.update(image)
		.update(`${looks.position} ${looks.size} ${looks.opacity}`)
		.digest('hex')
		.slice(0, 8);

	const values = {
		...looks,
		text: String(data.get('text') ?? '')
			.trim()
			.slice(0, 120),
		version
	};
	db.insert(watermarks)
		.values({ userId: user.id, ...values })
		.onConflictDoUpdate({ target: watermarks.userId, set: values })
		.run();
}

/** Forgets the watermark. The photographs that carry it are made again without. */
export function removeWatermark(user: User): void {
	db.delete(watermarks).where(eq(watermarks.userId, user.id)).run();
}
