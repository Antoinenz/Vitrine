import { describe, expect, it } from 'vitest';
import { afterFailure } from './failure';

describe('afterFailure', () => {
	it('waits when the server is not there, however often that happens', () => {
		// A cut connection, and what a tunnel says while the app restarts.
		for (const status of [0, 502, 503, 530]) {
			expect(afterFailure({ status }, 0, false)).toEqual({ then: 'wait' });
			expect(afterFailure({ status }, 40, false)).toEqual({ then: 'wait' });
		}
	});

	it('tries again, more and more slowly, and then says so', () => {
		const delays = [0, 1, 2, 3].map((attempts) => afterFailure({ status: 0 }, attempts, true));
		expect(delays).toEqual([1000, 2000, 4000, 8000].map((delay) => ({ then: 'again', delay })));

		const given = afterFailure({ status: 0 }, 4, true);
		expect(given).toMatchObject({ then: 'fail', final: false });
	});

	it('stops the queue for what every file would run into', () => {
		expect(afterFailure({ status: 401 }, 0, true)).toMatchObject({ then: 'stop', signedOut: true });
		expect(afterFailure({ status: 507, message: 'Full' }, 0, true)).toMatchObject({
			then: 'stop',
			signedOut: false,
			reason: 'Full'
		});
	});

	it('does not send a refused photograph again', () => {
		expect(afterFailure({ status: 415, message: 'HEIC' }, 0, true)).toEqual({
			then: 'fail',
			reason: 'HEIC',
			final: true
		});
		// A proxy's own page, with no message in it to show.
		expect(afterFailure({ status: 413 }, 0, true)).toMatchObject({ then: 'fail', final: true });
	});

	it('keeps a photograph whose collection has gone', () => {
		// It may be in the trash, and come back.
		expect(afterFailure({ status: 404, message: 'Not found' }, 0, true)).toMatchObject({
			then: 'fail',
			final: false
		});
	});
});
