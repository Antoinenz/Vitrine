import { describe, expect, it } from 'vitest';
import { countOf, lasting } from './video';

describe('countOf', () => {
	it('mentions videos only where there are some', () => {
		expect(countOf(0, 0)).toBe('0 photographs');
		expect(countOf(1, 0)).toBe('1 photograph');
		expect(countOf(12, 1)).toBe('12 photographs, 1 video');
		expect(countOf(0, 2)).toBe('2 videos');
	});
});

describe('lasting', () => {
	it('reads like the clock on a player', () => {
		expect([0.4, 7.2, 59.8, 750, 3723].map(lasting)).toEqual([
			'0:00',
			'0:07',
			'1:00',
			'12:30',
			'1:02:03'
		]);
	});
});
