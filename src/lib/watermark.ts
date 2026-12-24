/**
 * Where a watermark goes.
 *
 * Shared by the server, which puts it there, and the settings page, which shows
 * the artist what it will look like. One copy of the arithmetic is what makes the
 * preview true.
 */

export const MARK_POSITIONS = ['bottom-right', 'bottom-left', 'centre', 'tiled'] as const;
export type MarkPosition = (typeof MARK_POSITIONS)[number];

export const MARK_SIZE = { min: 5, max: 60, default: 22 };
export const MARK_OPACITY = { min: 10, max: 100, default: 60 };

/** How far a repeated mark leans, in degrees. Harder to crop between than a row. */
const TILT = 30;

export interface Placement {
	/** Of the middle, because a leaning mark has no useful corner. */
	x: number;
	y: number;
	/** Before leaning. */
	width: number;
	height: number;
	/** Anticlockwise, in degrees. */
	tilt: number;
}

/** The space a rectangle takes up once it leans. */
export function leaning(width: number, height: number, tilt: number) {
	const angle = (tilt * Math.PI) / 180;
	return {
		width: width * Math.cos(angle) + height * Math.sin(angle),
		height: width * Math.sin(angle) + height * Math.cos(angle)
	};
}

/**
 * Every place the mark goes on a picture of this size.
 *
 * `aspect` is the mark's width over its height, and `size` its width in percent.
 */
export function placements(
	picture: { width: number; height: number },
	aspect: number,
	{ position, size }: { position: MarkPosition; size: number }
): Placement[] {
	// Measured against the width, but not the whole of it for a very wide picture,
	// where the mark would be as tall as the photograph.
	const basis = Math.min(picture.width, picture.height * 1.5);
	const margin = basis * 0.03;

	let width = (basis * size) / 100;
	let height = width / aspect;
	// A tall mark is limited by the height instead.
	const tallest = picture.height * 0.6;
	if (height > tallest) {
		height = tallest;
		width = height * aspect;
	}

	const one = { width, height, tilt: 0 };
	const y = picture.height - margin - height / 2;
	switch (position) {
		case 'bottom-right':
			return [{ ...one, x: picture.width - margin - width / 2, y }];
		case 'bottom-left':
			return [{ ...one, x: margin + width / 2, y }];
		case 'centre':
			return [{ ...one, x: picture.width / 2, y: picture.height / 2 }];
		case 'tiled': {
			const box = leaning(width, height, TILT);
			const columns = Math.max(1, Math.floor(picture.width / (box.width * 1.25)));
			const rows = Math.max(1, Math.floor(picture.height / (box.height * 1.6)));
			return Array.from({ length: rows * columns }, (_, i) => ({
				...one,
				tilt: TILT,
				x: (((i % columns) + 0.5) * picture.width) / columns,
				y: ((Math.floor(i / columns) + 0.5) * picture.height) / rows
			}));
		}
	}
}
