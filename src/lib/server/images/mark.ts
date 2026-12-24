import sharp, { type OverlayOptions } from 'sharp';
import { leaning, placements, type MarkPosition } from '$lib/watermark';

/** What is needed to put a watermark on a picture. */
export interface Mark {
	image: Buffer;
	position: MarkPosition;
	size: number;
	opacity: number;
	version: string;
}

/**
 * The watermark as layers for a picture of this size.
 *
 * Made for each rendition rather than once on the original, so that it is drawn
 * at the size it is seen at and is as sharp on a phone as on a large screen.
 */
export async function overlays(
	mark: Mark,
	picture: { width: number; height: number }
): Promise<OverlayOptions[]> {
	const { width: w, height: h } = await sharp(mark.image).metadata();
	const places = placements(picture, w / h, mark);

	// The same mark however many times it is repeated.
	const { width, height, tilt } = places[0];
	let drawing = sharp(mark.image)
		.resize(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)), { fit: 'fill' })
		.ensureAlpha()
		.linear([1, 1, 1, mark.opacity / 100], [0, 0, 0, 0]);
	if (tilt) {
		// In two steps: sharp turns a picture before it resizes it, whatever order it
		// was asked in.
		drawing = sharp(await drawing.png().toBuffer()).rotate(-tilt, {
			background: { r: 0, g: 0, b: 0, alpha: 0 }
		});
		// A picture too narrow for even one. sharp refuses a layer larger than what
		// it goes on.
		const box = leaning(width, height, tilt);
		if (box.width > picture.width - 2 || box.height > picture.height - 2) {
			drawing = sharp(await drawing.png().toBuffer()).resize(picture.width, picture.height, {
				fit: 'inside'
			});
		}
	}

	const { data, info } = await drawing.png().toBuffer({ resolveWithObject: true });
	const within = (at: number, most: number) => Math.round(Math.max(0, Math.min(at, most)));

	return places.map(({ x, y }) => ({
		input: data,
		left: within(x - info.width / 2, picture.width - info.width),
		top: within(y - info.height / 2, picture.height - info.height)
	}));
}
