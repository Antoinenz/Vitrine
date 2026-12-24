import { describe, expect, it } from 'vitest';
import { appendPart, storeOriginal } from './storage';
import { bodyOf, kindOf } from './uploads';

describe('kindOf', () => {
	it('tells a photograph from a video, and refuses the rest', () => {
		expect(kindOf('image/jpeg; charset=binary', 10)).toBe('photo');
		const refused = (status: number) => expect.objectContaining({ status });
		expect(() => kindOf('text/html', 10)).toThrow(refused(415));
		expect(() => kindOf('image/jpeg', 2 ** 40)).toThrow(refused(413));
	});
});

describe('bodyOf', () => {
	/** As it is when the request is larger than the server allows. */
	const refused = () => {
		const body = new ReadableStream({ start: (c) => c.error(new Error('too large')) });
		const init = { method: 'PUT', body, duplex: 'half' } as RequestInit;
		return bodyOf(new Request('http://gallery.test', init));
	};

	it('does not take the server with it when it fails before it is read', async () => {
		for (const store of [storeOriginal, appendPart.bind(null, crypto.randomUUID(), 0)]) {
			const body = refused();
			await new Promise((resolve) => setTimeout(resolve, 20));
			await expect(store(body as never, 'a.jpg' as never)).rejects.toThrow('too large');
		}
	});
});
