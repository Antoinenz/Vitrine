import { AwsClient } from 'aws4fetch';
import { openAsBlob } from 'node:fs';
import { basename } from 'node:path';
import { S3 } from './config';

/**
 * A place for originals that is not this server.
 *
 * Anything that speaks S3: Amazon's own, Cloudflare R2, Backblaze B2, MinIO at
 * home. Four requests are all it takes, so there is one small package to sign them
 * and no SDK.
 */
export interface Bucket {
	name: string;
	/** How many bytes there are under this key, or null when there is nothing. */
	size(key: string): Promise<number | null>;
	put(key: string, path: string): Promise<void>;
	get(key: string): Promise<ReadableStream<Uint8Array>>;
	delete(key: string): Promise<void>;
}

/** The bucket did not do what it was asked, whoever's fault that is. */
export class BucketError extends Error {
	constructor(what: string, options?: ErrorOptions) {
		super(`The bucket ${what}`, options);
		this.name = 'BucketError';
	}
}

/** Long enough for a slow answer, short enough that somebody is still waiting. */
const ANSWER_MS = 30_000;

export interface BucketOptions {
	bucket: string;
	endpoint: string;
	region: string;
	accessKeyId: string;
	secretAccessKey: string;
	/** In front of every key, for a bucket that is used for other things too. */
	prefix: string;
}

export function openBucket(options: BucketOptions): Bucket {
	const { bucket, endpoint, prefix, region, accessKeyId, secretAccessKey } = options;
	const client = new AwsClient({
		accessKeyId,
		secretAccessKey,
		region,
		service: 's3',
		// A second or two in all. Whoever asked has retries of their own.
		retries: 3
	});
	const address = (key: string) =>
		[endpoint.replace(/\/+$/, ''), bucket, ...`${prefix}${key}`.split('/')]
			.filter(Boolean)
			.map((part, i) => (i === 0 ? part : encodeURIComponent(part)))
			.join('/');

	async function ask(method: string, key: string, init: RequestInit = {}): Promise<Response> {
		let response: Response;
		try {
			response = await client.fetch(address(key), { method, ...init });
		} catch (err) {
			throw new BucketError('cannot be reached', { cause: err });
		}
		if (response.ok || response.status === 404) return response;

		// `<Code>AccessDenied</Code>` says more than 403 does.
		const why = /<Code>(\w+)<\/Code>/.exec(await response.text().catch(() => ''))?.[1];
		// Except to a HEAD, whose answer has no body to say it in.
		const guess = response.status === 403 ? 'the key is wrong, or may not do this' : null;
		throw new BucketError(`refused: ${why ?? guess ?? response.status}`);
	}

	return {
		name: bucket,

		async size(key) {
			const response = await ask('HEAD', key, { signal: AbortSignal.timeout(ANSWER_MS) });
			return response.ok ? Number(response.headers.get('content-length')) : null;
		},

		async put(key, path) {
			const response = await ask('PUT', key, {
				// Read from the disk as it is sent, however large it is.
				body: await openAsBlob(path),
				headers: {
					'content-type': 'application/octet-stream',
					// Every original is named after its own checksum. The bucket works it
					// out for itself and refuses a file that arrived any different.
					'x-amz-checksum-sha256': Buffer.from(basename(key).split('.')[0], 'hex').toString(
						'base64'
					)
				}
			});
			await response.body?.cancel();
			if (!response.ok) throw new BucketError('does not exist');
		},

		async get(key) {
			const response = await ask('GET', key);
			if (!response.ok || !response.body) throw new BucketError(`does not have ${key}`);
			return response.body;
		},

		async delete(key) {
			// Already gone is what was wanted.
			const response = await ask('DELETE', key, { signal: AbortSignal.timeout(ANSWER_MS) });
			await response.body?.cancel();
		}
	};
}

/** The one this gallery is set up with, if any. */
export const bucket: Bucket | null = S3 && openBucket(S3);
