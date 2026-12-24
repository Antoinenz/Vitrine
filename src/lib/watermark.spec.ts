import { describe, expect, it } from 'vitest';
import { leaning, MARK_POSITIONS, MARK_SIZE, placements } from './watermark';

const PICTURES = [
	{ width: 2048, height: 1365 },
	{ width: 1365, height: 2048 },
	{ width: 4096, height: 700 },
	{ width: 640, height: 640 }
];

describe('placing a watermark', () => {
	it('keeps every one inside the picture', () => {
		for (const picture of PICTURES) {
			for (const position of MARK_POSITIONS) {
				for (const aspect of [0.4, 1, 6, 14]) {
					for (const size of [MARK_SIZE.min, MARK_SIZE.default]) {
						for (const at of placements(picture, aspect, { position, size })) {
							const box = leaning(at.width, at.height, at.tilt);
							expect(at.x - box.width / 2).toBeGreaterThanOrEqual(-1);
							expect(at.y - box.height / 2).toBeGreaterThanOrEqual(-1);
							expect(at.x + box.width / 2).toBeLessThanOrEqual(picture.width + 1);
							expect(at.y + box.height / 2).toBeLessThanOrEqual(picture.height + 1);
							expect(at.width / at.height).toBeCloseTo(aspect);
						}
					}
				}
			}
		}
	});

	it('is the same picture at every size', () => {
		// What a visitor sees must not move as larger renditions arrive.
		for (const position of MARK_POSITIONS) {
			const at = (scale: number) =>
				placements({ width: 1200 * scale, height: 800 * scale }, 5, { position, size: 20 });
			const small = at(1);
			const large = at(2);
			expect(large).toHaveLength(small.length);
			large.forEach((mark, i) => {
				expect(mark.x).toBeCloseTo(small[i].x * 2);
				expect(mark.y).toBeCloseTo(small[i].y * 2);
				expect(mark.width).toBeCloseTo(small[i].width * 2);
			});
		}
	});

	it('repeats when it is asked to', () => {
		expect(
			placements({ width: 2048, height: 1365 }, 5, { position: 'tiled', size: 20 }).length
		).toBeGreaterThan(8);
	});
});
