import { join, isAbsolute, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

/**
 * Central runtime configuration, read from the environment.
 *
 * Uses `process.env` rather than `$env/dynamic/private` so the same module works
 * inside SvelteKit request handlers *and* in standalone scripts (migrations,
 * seeding, the derivative worker) that run outside the Vite/Kit runtime.
 */

/**
 * Loads `.env` into `process.env`.
 *
 * Vite reads `.env` for its own `$env/*` modules but does **not** put those
 * values into `process.env`. Since this module reads `process.env` — so it
 * keeps working outside SvelteKit — a development server would otherwise
 * ignore the `.env` file entirely, which is precisely the file the README tells
 * contributors to create. The symptom is unpleasant: the app boots, reports
 * that ADMIN_EMAIL is unset, and creates no account.
 *
 * Real environment variables take precedence, so a value passed by Docker or
 * the shell is never overwritten by a stale `.env` left in the working
 * directory. In production, `.env` is normally absent and this is a no-op.
 */
function loadDotEnv(): void {
	try {
		const parsed = parseEnv(readFileSync(join(process.cwd(), '.env'), 'utf8'));
		for (const [key, value] of Object.entries(parsed)) {
			if (process.env[key] === undefined) process.env[key] = value as string;
		}
	} catch {
		// No `.env`, or unreadable — the environment alone is authoritative.
	}
}

loadDotEnv();

function str(name: string, fallback: string): string {
	const v = process.env[name];
	return v === undefined || v === '' ? fallback : v;
}

function int(name: string, fallback: number): number {
	const v = process.env[name];
	if (v === undefined || v === '') return fallback;
	const n = Number(v);
	if (!Number.isFinite(n)) {
		throw new Error(`Environment variable ${name} must be a number, got "${v}"`);
	}
	return n;
}

/** Root of all mutable state. A backup is "copy this directory". */
export const DATA_DIR = resolve(str('DATA_DIR', './data'));

/**
 * `DATABASE_URL` may be absolute or relative; when relative it is resolved
 * inside DATA_DIR so a single volume mount captures database and images alike.
 */
const rawDbUrl = str('DATABASE_URL', 'vitrine.db');
export const DATABASE_PATH = isAbsolute(rawDbUrl) ? rawDbUrl : join(DATA_DIR, rawDbUrl);

export const ORIGINALS_DIR = join(DATA_DIR, 'originals');
export const DERIVATIVES_DIR = join(DATA_DIR, 'derivatives');

/**
 * Rendition widths. A photo is never upscaled, so sources narrower than a given
 * width simply don't get that rendition.
 *
 * 320 doubles as the filmstrip thumbnail; 3840 covers 4K displays at full-bleed.
 */
export const DERIVATIVE_WIDTHS = [320, 640, 1280, 2048, 3840] as const;

/**
 * A bucket for originals, when there is one.
 *
 * Only ever from the environment. The secret is not something to have in a
 * database that gets copied about as a backup.
 */
function s3() {
	const bucket = str('S3_BUCKET', '');
	if (!bucket) return null;

	const accessKeyId = str('S3_ACCESS_KEY_ID', '');
	const secretAccessKey = str('S3_SECRET_ACCESS_KEY', '');
	if (!accessKeyId || !secretAccessKey) {
		throw new Error('S3_BUCKET needs S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY as well');
	}
	const region = str('S3_REGION', 'auto');
	return {
		bucket,
		region,
		accessKeyId,
		secretAccessKey,
		endpoint: str('S3_ENDPOINT', `https://s3.${region}.amazonaws.com`),
		prefix: str('S3_PREFIX', '')
	};
}
export const S3 = s3();

export type ImageFormat = 'avif' | 'webp' | 'jpeg';

/**
 * AVIF encoding is genuinely expensive — on a small VPS a 4K encode can take
 * seconds of CPU per rendition. Self-hosters on modest hardware can drop to
 * `webp` alone; the browser picks whatever is offered via <picture>.
 */
export const IMAGE_FORMATS: ImageFormat[] = str('IMAGE_FORMATS', 'avif,webp')
	.split(',')
	.map((f) => f.trim().toLowerCase())
	.filter((f): f is ImageFormat => f === 'avif' || f === 'webp' || f === 'jpeg');

if (IMAGE_FORMATS.length === 0) {
	throw new Error('IMAGE_FORMATS must list at least one of: avif, webp, jpeg');
}

/** Largest accepted upload, per file. */
export const MAX_UPLOAD_BYTES = int('MAX_UPLOAD_MB', 100) * 1024 * 1024;

/** The same for a video. It arrives in pieces, so nothing in front needs to allow it. */
export const MAX_VIDEO_BYTES = int('MAX_VIDEO_MB', 2048) * 1024 * 1024;

/** Only needed for videos. Without it the gallery is photographs only. */
export const FFMPEG_PATH = str('FFMPEG_PATH', 'ffmpeg');

/**
 * How many photos are processed concurrently. Each sharp pipeline can hold a
 * decoded 4K bitmap plus its encode buffers, so this is the main lever on peak
 * memory during a bulk upload.
 */
export const WORKER_CONCURRENCY = int('WORKER_CONCURRENCY', 2);

/**
 * Where to ask what the newest version is, and the key it has to be signed with.
 *
 * Changed by a fork that makes releases of its own. `UPDATE_FEED=off` means never
 * asking, for an install that is kept up to date some other way.
 */
export const UPDATE_FEED = str(
	'UPDATE_FEED',
	'https://api.github.com/repos/Antoinenz/Vitrine/releases/latest'
);
export const UPDATE_PUBLIC_KEY = str(
	'UPDATE_PUBLIC_KEY',
	'MCowBQYDK2VwAyEAkqG7GqGO5SjDVA9tYOu8kxnZaS2DSTDb1rvdtGYBHj8='
);

/** Session lifetime, and the point at which an active session is renewed. */
export const SESSION_TTL_MS = int('SESSION_TTL_DAYS', 30) * 24 * 60 * 60 * 1000;

/** Bootstrap credentials, applied only when no user exists yet. */
export const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

export const IS_PRODUCTION = process.env.NODE_ENV === 'production';
