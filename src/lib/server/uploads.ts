import { error } from '@sveltejs/kit';
import { Readable } from 'node:stream';
import { MAX_UPLOAD_BYTES, MAX_VIDEO_BYTES } from './config';
import { canProcessVideo } from './images/video';
import type { Photo } from './db/schema';

/** What is taken in, and how much of it. */

const PHOTOS = new Set([
	'image/jpeg',
	'image/png',
	'image/webp',
	'image/avif',
	'image/tiff',
	'image/heic',
	'image/heif'
]);

const VIDEOS = new Set([
	'video/mp4',
	'video/quicktime',
	'video/webm',
	'video/x-m4v',
	'video/x-matroska',
	'video/3gpp'
]);

export const UPLOAD_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The most that is accepted of one file. */
export const limitOf = (kind: Photo['kind']) =>
	kind === 'video' ? MAX_VIDEO_BYTES : MAX_UPLOAD_BYTES;

/**
 * Whether it is a photograph or a video, refusing what is neither or too large.
 *
 * From what the browser says about it, before any of it has been read. The size
 * it claims is checked again as the bytes arrive.
 */
export function kindOf(contentType: string, bytes: number): Photo['kind'] {
	const type = contentType.split(';')[0].trim().toLowerCase();
	const kind = PHOTOS.has(type) ? 'photo' : VIDEOS.has(type) ? 'video' : null;
	if (!kind) error(415, `Unsupported file type: ${contentType || 'unknown'}`);
	if (kind === 'video' && !canProcessVideo()) {
		error(415, 'This server cannot take videos, because ffmpeg is not installed on it');
	}

	const limit = limitOf(kind);
	if (bytes > limit) {
		error(413, `File is larger than the ${Math.floor(limit / 1024 / 1024)}MB limit`);
	}
	return kind;
}

/**
 * The body of a request, as something to be written to disk.
 *
 * It can fail before anything has begun to read it: the connection goes, or there
 * is more of it than `BODY_SIZE_LIMIT` allows. An error that nobody is listening
 * for stops the whole server, so somebody always is. Whoever reads it is still
 * told.
 */
export function bodyOf(request: Request): Readable {
	if (!request.body) error(400, 'Empty request body');
	const body = Readable.fromWeb(request.body as never);
	body.on('error', () => {});
	return body;
}

/** Explains a refusal by the server underneath, which only the operator can lift. */
export function refusedBySize(err: unknown): never {
	if ((err as { status?: number })?.status === 413) {
		error(413, 'The server’s own BODY_SIZE_LIMIT does not allow this. See the documentation.');
	}
	throw err;
}
