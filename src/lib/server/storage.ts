import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, unlink, stat, statfs, rm } from 'node:fs/promises';
import { dirname, join, resolve, sep, extname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { bucket } from './bucket';
import { ORIGINALS_DIR, DERIVATIVES_DIR, DATA_DIR } from './config';

/**
 * Content-addressed file storage, on the local filesystem.
 *
 * An original may have moved on to a bucket since. `originals.ts` is how to read one
 * wherever it is, and `moving.ts` is what moves them.
 *
 * Originals are keyed by the SHA-256 of their contents, sharded two levels deep
 * (`ab/cd/abcd….jpg`) so no directory ends up with tens of thousands of entries
 * — some filesystems degrade badly there, and it makes manual inspection
 * bearable. Content addressing also means re-uploading the same file costs no
 * extra disk.
 *
 * Everything lives under DATA_DIR so a backup is a single directory copy.
 */

/** Where in-progress uploads land before they're hashed and moved into place. */
export const TMP_DIR = join(DATA_DIR, 'tmp');

export interface StoredFile {
	/** Path relative to the originals root, e.g. `ab/cd/abcd….jpg`. */
	storageKey: string;
	bytes: number;
	sha256: string;
	/**
	 * CRC-32 of the contents. Computed here because we're already streaming the
	 * bytes; it later lets the ZIP endpoint emit STORE entries with a known
	 * checksum and therefore an exact Content-Length.
	 */
	crc32: number;
	/** True when an identical file was already stored and this upload was discarded. */
	deduplicated: boolean;
}

/**
 * Rejects keys that would escape their root.
 *
 * Storage keys come from our own database rather than user input, but this is
 * the function that turns a string into a filesystem path — a single bug or
 * malicious row elsewhere shouldn't become arbitrary file read. Cheap to check,
 * catastrophic to omit.
 */
function safeJoin(root: string, key: string): string {
	if (key.includes('\0')) throw new Error('Invalid storage key');
	const full = resolve(root, key);
	if (full !== root && !full.startsWith(root + sep)) {
		throw new Error(`Storage key escapes its root: ${key}`);
	}
	return full;
}

/** Normalises an extension to a safe, lowercase `.ext`, or '' if implausible. */
function safeExtension(filename: string): string {
	const ext = extname(filename).toLowerCase();
	return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '';
}

function shardedKey(sha256: string, ext: string): string {
	return join(sha256.slice(0, 2), sha256.slice(2, 4), sha256 + ext);
}

/** Thrown when an upload exceeds the configured size limit mid-stream. */
export class UploadTooLargeError extends Error {
	constructor(limit: number) {
		super(`Upload exceeds the ${Math.floor(limit / 1024 / 1024)}MB limit`);
		this.name = 'UploadTooLargeError';
	}
}

/** Thrown when there is nowhere left to put an upload. */
export class DiskFullError extends Error {
	constructor() {
		super('The server’s disk is full');
		this.name = 'DiskFullError';
	}
}

/**
 * Kept free, over and above the photograph itself.
 *
 * Its renditions are still to come, and the database is on the same disk. An
 * upload that takes the last of the space succeeds, and then everything after
 * it fails: the processing, and the next thing the artist tries to save.
 */
const DISK_RESERVE_BYTES = 256 * 1024 * 1024;

/** Refuses, before a byte is written, an upload that would fill the disk. */
export async function requireRoomFor(bytes: number, reserve = DISK_RESERVE_BYTES): Promise<void> {
	await mkdir(DATA_DIR, { recursive: true });
	const { bavail, bsize } = await statfs(DATA_DIR);
	if (bavail * bsize < bytes + reserve) throw new DiskFullError();
}

/**
 * A pass-through that accumulates size, SHA-256 and CRC-32 as bytes flow by, so
 * a large upload is hashed in one pass without ever being held in memory.
 *
 * `maxBytes` is enforced here rather than from the Content-Length header alone,
 * because that header is client-supplied: a client can understate it and keep
 * sending. Failing on the chunk that crosses the limit caps what a single
 * request can write to disk.
 */
function createDigestStream(maxBytes?: number) {
	const sha = createHash('sha256');
	let bytes = 0;
	let crc = 0;

	const stream = new Transform({
		transform(chunk: Buffer, _enc, done) {
			bytes += chunk.length;
			if (maxBytes !== undefined && bytes > maxBytes) {
				done(new UploadTooLargeError(maxBytes));
				return;
			}
			sha.update(chunk);
			crc = crc32(chunk, crc);
			done(null, chunk);
		}
	});

	return {
		stream,
		digest: () => ({ sha256: sha.digest('hex'), bytes, crc32: crc >>> 0 })
	};
}

/**
 * Streams `source` to disk and files it under its content hash.
 *
 * The hash isn't known until the last byte has been read, so the data is
 * written to a temporary file first and moved into place afterwards. The move
 * is a rename within the same filesystem, which is atomic — a reader can never
 * observe a half-written original.
 */
export async function storeOriginal(
	source: AsyncIterable<Uint8Array> | NodeJS.ReadableStream,
	originalName: string,
	maxBytes?: number
): Promise<StoredFile> {
	await mkdir(TMP_DIR, { recursive: true });

	const tmpPath = join(TMP_DIR, `upload-${crypto.randomUUID()}`);
	const { stream: digestStream, digest } = createDigestStream(maxBytes);

	try {
		await pipeline(source, digestStream, createWriteStream(tmpPath));
	} catch (err) {
		await unlink(tmpPath).catch(() => {});
		// A quota reads the same to whoever is uploading: no room.
		const { code } = err as NodeJS.ErrnoException;
		if (code === 'ENOSPC' || code === 'EDQUOT') throw new DiskFullError();
		throw err;
	}

	return fileAway(tmpPath, digest(), originalName);
}

/** Moves a finished file from the temporary directory to where its contents say. */
async function fileAway(
	tmpPath: string,
	{ sha256, bytes, crc32: crc }: { sha256: string; bytes: number; crc32: number },
	originalName: string
): Promise<StoredFile> {
	if (bytes === 0) {
		await unlink(tmpPath).catch(() => {});
		throw new Error('Uploaded file is empty');
	}

	const storageKey = shardedKey(sha256, safeExtension(originalName));
	const finalPath = safeJoin(ORIGINALS_DIR, storageKey);

	// Identical content already stored — keep the existing copy and drop ours.
	if (await exists(finalPath)) {
		await unlink(tmpPath).catch(() => {});
		return { storageKey, bytes, sha256, crc32: crc, deduplicated: true };
	}

	await mkdir(dirname(finalPath), { recursive: true });
	await rename(tmpPath, finalPath);

	return { storageKey, bytes, sha256, crc32: crc, deduplicated: false };
}

/*
 * Large files arrive in pieces.
 *
 * A proxy in front of the gallery has a limit of its own for one request, which
 * at Cloudflare is 100 MB and cannot be raised without paying. A video is easily
 * more than that. Pieces also mean that a connection which drops at 90% costs the
 * last piece and not the whole file.
 *
 * What has arrived is one file that only ever grows, so how much of it there is
 * says everything there is to know about how far along it is. `id` is made up of
 * UUIDs by the caller.
 */
const partPath = (id: string) => safeJoin(TMP_DIR, `part-${id}`);

/** How much of a file has arrived. */
export async function partSize(id: string): Promise<number> {
	return (await stat(partPath(id)).catch(() => null))?.size ?? 0;
}

/** The piece does not begin where the last one ended, which is at `size`. */
export class MisplacedPartError extends Error {
	constructor(readonly size: number) {
		super('This piece does not follow the last one');
	}
}

/** Another piece of the same file is still being written. */
export class PartBusyError extends Error {}

const appending = new Set<string>();

/** Adds a piece to the end of a file, and says how much there is of it then. */
export async function appendPart(
	id: string,
	offset: number,
	source: NodeJS.ReadableStream,
	maxBytes?: number
): Promise<number> {
	// The request that this one replaces may not know yet that nobody is there.
	if (appending.has(id)) throw new PartBusyError('The last piece is still being written');
	appending.add(id);
	try {
		await mkdir(TMP_DIR, { recursive: true });
		if (offset === 0) await cleanParts();
		const size = await partSize(id);
		if (size !== offset) throw new MisplacedPartError(size);

		let room = maxBytes === undefined ? Infinity : maxBytes - offset;
		const limit = new Transform({
			transform(chunk: Buffer, _enc, done) {
				room -= chunk.length;
				if (room < 0) done(new UploadTooLargeError(maxBytes!));
				else done(null, chunk);
			}
		});
		// Kept as far as it got if this fails. The next piece carries on from there.
		await pipeline(source, limit, createWriteStream(partPath(id), { flags: 'a' }));
		return await partSize(id);
	} catch (err) {
		const { code } = err as NodeJS.ErrnoException;
		if (code === 'ENOSPC' || code === 'EDQUOT') throw new DiskFullError();
		throw err;
	} finally {
		appending.delete(id);
	}
}

export async function deletePart(id: string): Promise<void> {
	await rm(partPath(id), { force: true });
}

/** Stores a file whose pieces have all arrived. */
export async function storeParts(id: string, originalName: string): Promise<StoredFile> {
	const { stream, digest } = createDigestStream();
	await pipeline(createReadStream(partPath(id)), stream, async (source) => {
		for await (const chunk of source) void chunk;
	});
	return fileAway(partPath(id), digest(), originalName);
}

/** Where an original is when it is on this server's disk. See `originals.ts`. */
export function originalPath(storageKey: string): string {
	return safeJoin(ORIGINALS_DIR, storageKey);
}

/** Absolute path of a stored rendition. */
export function derivativePath(storageKey: string): string {
	return safeJoin(DERIVATIVES_DIR, storageKey);
}

/**
 * Renditions are keyed by photo id, so all of a photo's variants sit together
 * and can be removed with one recursive delete. They're regenerable, so unlike
 * originals there's nothing to gain from content addressing.
 */
export function derivativeKey(
	photoId: string,
	width: number,
	format: string,
	mark: string | null = null
): string {
	// A watermarked file has a name of its own, so that it can be written while the
	// one it replaces is still being served.
	const name = mark ? `${width}-${mark}` : width;
	return join(photoId.slice(0, 2), photoId, `${name}.${format}`);
}

export async function writeDerivative(storageKey: string, data: Buffer): Promise<number> {
	const path = safeJoin(DERIVATIVES_DIR, storageKey);
	await mkdir(dirname(path), { recursive: true });
	// Written via a temp file and renamed so a concurrent request can never read
	// a partially written image.
	const tmp = `${path}.${process.pid}.tmp`;
	await mkdir(TMP_DIR, { recursive: true });
	const { writeFile } = await import('node:fs/promises');
	await writeFile(tmp, data);
	await rename(tmp, path);
	return data.length;
}

export async function exists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}

/** Removes one rendition, once nothing refers to it any more. */
export async function deleteDerivative(storageKey: string): Promise<void> {
	await rm(safeJoin(DERIVATIVES_DIR, storageKey), { force: true });
}

/** Removes every rendition belonging to a photo. */
export async function deleteDerivatives(photoId: string): Promise<void> {
	const dir = safeJoin(DERIVATIVES_DIR, join(photoId.slice(0, 2), photoId));
	// Again if the worker writes another one in the middle of it, when the
	// directory turns out not to be empty after all.
	await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

/**
 * Deletes an original.
 *
 * Because storage is content-addressed, two photo rows can legitimately point
 * at the same file (the same image uploaded to two collections). The caller
 * must confirm no other row references this key before calling — otherwise
 * deleting one photo would blank the other.
 */
export async function deleteOriginal(storageKey: string): Promise<void> {
	await rm(safeJoin(ORIGINALS_DIR, storageKey), { force: true });
	// The photograph is gone either way. A bucket that is away for a moment leaves
	// a file nobody will ask for, which is no reason to fail.
	await bucket?.delete(storageKey).catch((err: Error) => {
		console.error(`[vitrine] Left ${storageKey} behind: ${err.message}`);
	});
}

/** The film made from a video, next to its renditions and deleted with them. */
export function filmKey(photoId: string, mark: string | null = null): string {
	return join(photoId.slice(0, 2), photoId, `film${mark ? `-${mark}` : ''}.mp4`);
}

/** The full-size video that visitors download. `ext` has its dot. */
export function copyKey(photoId: string, ext: string, mark: string | null = null): string {
	return join(photoId.slice(0, 2), photoId, `copy${mark ? `-${mark}` : ''}${ext}`);
}

/** Runs `make` with a path to write to, and moves what it wrote into place. */
export async function writeFilm(
	storageKey: string,
	make: (path: string) => Promise<void>
): Promise<void> {
	const path = safeJoin(DERIVATIVES_DIR, storageKey);
	const tmp = join(TMP_DIR, `film-${crypto.randomUUID()}`);
	await mkdir(TMP_DIR, { recursive: true });
	try {
		await make(tmp);
		await mkdir(dirname(path), { recursive: true });
		await rename(tmp, path);
	} finally {
		await rm(tmp, { force: true });
		await rm(`${tmp}.png`, { force: true });
	}
}

/** How long half of an upload is kept for whoever was sending it to come back. */
const PART_KEPT_MS = 2 * 24 * 60 * 60 * 1000;

/** Clears what somebody started sending and never came back to. */
async function cleanParts(): Promise<void> {
	for (const name of await readdir(TMP_DIR)) {
		if (!name.startsWith('part-')) continue;
		const path = join(TMP_DIR, name);
		const info = await stat(path).catch(() => null);
		if (info && Date.now() - info.mtimeMs > PART_KEPT_MS) await rm(path, { force: true });
	}
}

/**
 * Clears abandoned temp files, e.g. from an upload interrupted by a restart.
 *
 * Not the pieces of a large one. The restart may well be an update, and the
 * browser will carry on from where it was.
 */
export async function cleanTempFiles(): Promise<void> {
	await mkdir(TMP_DIR, { recursive: true });
	for (const name of await readdir(TMP_DIR)) {
		if (name.startsWith('part-')) continue;
		await rm(join(TMP_DIR, name), { recursive: true, force: true });
	}
	await cleanParts();
}
