import { describe, it, expect } from 'vitest';
import { attachment, localPath, withExtension } from './http';

describe('attachment', () => {
	it('survives every name a camera, a phone or a person might choose', () => {
		// The question is whether the header can be constructed at all, so it is
		// asked of the real class rather than of a pattern.
		for (const name of [
			'IMG_7124.JPG',
			'Screenshot 2026-08-09 at 9.16.16\u202fpm.png',
			'日本の夏.jpg',
			'café.jpg',
			'say "cheese".jpg',
			'line\r\nbreak.jpg',
			'📷'.repeat(150) + '.jpg',
			'a' + '📷'.repeat(150)
		]) {
			const response = new Response(null, {
				headers: { 'content-disposition': attachment(name) }
			});
			expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="[^"]*";/);
		}
	});

	it('keeps the real name where browsers look for it', () => {
		const encoded = attachment("日本 (1) d'été.jpg").split("filename*=UTF-8''")[1];
		expect(decodeURIComponent(encoded)).toBe("日本 (1) d'été.jpg");
		// Quotes and brackets are part of the syntax there, so they must be encoded.
		expect(encoded).not.toMatch(/['()*]/);
	});
});

describe('withExtension', () => {
	it('replaces only the last extension', () => {
		expect(withExtension('a.b.png', '.jpg')).toBe('a.b.jpg');
		expect(withExtension('scan', '.jpg')).toBe('scan.jpg');
	});
});

describe('localPath', () => {
	const origin = 'https://gallery.example';

	it('keeps an address on this site, query and all', () => {
		expect(localPath('/c/sierra?x=1#top', origin)).toBe('/c/sierra?x=1#top');
		expect(localPath('/', origin)).toBe('/');
	});

	it('refuses anything a browser would take elsewhere', () => {
		for (const next of [
			null,
			'',
			'https://evil.example',
			'//evil.example',
			'/\\evil.example',
			'\\\\evil.example',
			'/\t/evil.example',
			'/\n/evil.example',
			'javascript:alert(1)'
		]) {
			expect(localPath(next, origin), JSON.stringify(next)).toBeNull();
		}
	});
});
