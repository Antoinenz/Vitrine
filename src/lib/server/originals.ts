import { createWriteStream, rmSync } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, dirname, extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout } from 'node:timers/promises';
import { bucket, BucketError } from './bucket';
import { exists, originalPath, requireRoomFor, TMP_DIR } from './storage';

/**
 * Reading what was uploaded, wherever it is kept.
 *
 * On this server's disk, or in a bucket when one is set up. The disk is always
 * asked first. That is what lets a gallery change from one to the other while it
 * is running: what has not been moved yet is found where it was.
 *
 * Only originals go in a bucket. They are most of what a gallery weighs and hardly
 * ever read. The renditions are what visitors wait for, so they stay next to the
 * server, and can be made again from the originals if they are lost.
 */

/** The ones on the disk that something is working with, and how many times over. */
const lent = new Map<string, number>();

/** Whether there is an original at all. */
export async function hasOriginal(key: string): Promise<boolean> {
	if (await exists(originalPath(key))) return true;
	return bucket !== null && (await bucket.size(key)) !== null;
}

/** An original to send to somebody, or null when it is nowhere. */
export async function openOriginal(key: string): Promise<{ size: number; body: Readable } | null> {
	// Opened before anything else is asked about it, because it may be on its way
	// to the bucket. An open file can be read to the end after it has been removed.
	const file = await open(originalPath(key)).catch(() => null);
	if (file) return { size: (await file.stat()).size, body: file.createReadStream() };

	const size = (await bucket?.size(key)) ?? null;
	if (size === null) return null;
	return { size, body: Readable.fromWeb((await bucket!.get(key)) as never) };
}

/**
 * Lends an original out as a file.
 *
 * What makes the renditions needs to go back and forth in it, and ffmpeg is
 * another program that only knows about files. One from the bucket is here for as
 * long as `use` takes.
 */
export async function withOriginal<T>(key: string, use: (path: string) => Promise<T>): Promise<T> {
	const path = originalPath(key);

	// Said first and looked for second, so it cannot be moved away in between.
	lent.set(key, (lent.get(key) ?? 0) + 1);
	try {
		if (!bucket || (await exists(path))) return await use(path);
	} finally {
		const others = lent.get(key)! - 1;
		if (others) lent.set(key, others);
		else lent.delete(key);
	}

	const borrowed = join(TMP_DIR, `original-${crypto.randomUUID()}${extname(key)}`);
	try {
		await fetchOriginal(key, borrowed);
		return await use(borrowed);
	} finally {
		await rm(borrowed, { force: true });
	}
}

async function fetchOriginal(key: string, to: string): Promise<void> {
	const size = await bucket!.size(key);
	if (size === null) throw new BucketError('does not have this file');
	await requireRoomFor(size);

	await mkdir(dirname(to), { recursive: true });
	const sha = createHash('sha256');
	await pipeline(
		Readable.fromWeb((await bucket!.get(key)) as never),
		async function* (source) {
			for await (const chunk of source) {
				sha.update(chunk as Buffer);
				yield chunk;
			}
		},
		createWriteStream(to)
	);
	if (sha.digest('hex') !== basename(key).split('.')[0]) {
		throw new BucketError('gave back a file that is not the one it was given');
	}
}

/** Puts a copy on this server's disk, which from then on is the one that is used. */
export async function bringBack(key: string): Promise<void> {
	const path = originalPath(key);
	if (await exists(path)) return;

	const arriving = join(TMP_DIR, `original-${crypto.randomUUID()}`);
	try {
		await fetchOriginal(key, arriving);
		await mkdir(dirname(path), { recursive: true });
		await rename(arriving, path);
	} finally {
		await rm(arriving, { force: true });
	}
}

/** Moves one from the disk to the bucket. */
export async function sendAway(key: string): Promise<void> {
	const path = originalPath(key);
	const file = await open(path).catch(() => null);
	if (!file) return;
	const { size } = await file.stat().finally(() => file.close());

	if ((await bucket!.size(key)) !== size) await bucket!.put(key, path);
	// Asked, and not assumed. The next line removes what may be the only other one.
	if ((await bucket!.size(key)) !== size) throw new BucketError('did not keep the whole file');

	while (lent.has(key)) await setTimeout(500);
	rmSync(path, { force: true });
}
