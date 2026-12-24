import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isNewer, trustedSum } from './updates';

describe('which version is newer', () => {
	it.each([
		['0.2.0', '0.1.9', true],
		['0.10.0', '0.9.0', true],
		['1.0.0', '1.0.0', false],
		['0.9.9', '1.0.0', false]
	])('%s against %s', (a, b, expected) => expect(isNewer(a, b)).toBe(expected));
});

describe('trusting a release', () => {
	const { privateKey, publicKey } = generateKeyPairSync('ed25519');
	const key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
	const sum = 'ab'.repeat(32);
	const list = `${sum}  vitrine-0.2.0-linux-x64.tar.gz\n`;
	const signature = sign(null, Buffer.from(list), privateKey).toString('base64');

	it('takes the sum from a list with the right signature', () => {
		expect(trustedSum(list, `${signature}\n`, 'vitrine-0.2.0-linux-x64.tar.gz', key)).toBe(sum);
	});

	it('refuses a list that was changed, or signed by somebody else', () => {
		const changed = list.replace('ab', 'cd');
		expect(() => trustedSum(changed, signature, 'vitrine-0.2.0-linux-x64.tar.gz', key)).toThrow(
			/not signed/
		);
		// The key that is really used.
		expect(() => trustedSum(list, signature, 'vitrine-0.2.0-linux-x64.tar.gz')).toThrow(
			/not signed/
		);
	});

	it('refuses a genuine list for another version', () => {
		expect(() => trustedSum(list, signature, 'vitrine-0.3.0-linux-x64.tar.gz', key)).toThrow(
			/does not say/
		);
	});
});
