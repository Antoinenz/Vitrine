import { error } from '@sveltejs/kit';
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
