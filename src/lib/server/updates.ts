import { spawn } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream, createWriteStream, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { DATA_DIR, UPDATE_FEED, UPDATE_PUBLIC_KEY } from './config';
import { DiskFullError, requireRoomFor } from './storage';

/**
 * Newer versions of Vitrine: finding out about them, and installing them.
 *
 * This half downloads one, makes sure it is genuine and unpacks it. Then it asks
 * `launcher.js`, which started this server, to change over. The launcher is what
 * brings the old version back when the new one does not work.
 *
 * A release is a file per kind of machine, a list of their SHA-256 sums, and an
 * Ed25519 signature of that list. The key that signs is not on GitHub's side of
 * the download, so somebody who can put a file there still cannot get it to run
 * here.
 */

const VERSIONS_DIR = join(DATA_DIR, 'versions');

/**
 * Read from beside the running build, the same as the migrations are and as the
 * launcher does, so that the two never disagree about what this is.
 */
const VERSION = ((): string => {
	try {
		return JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')).version;
	} catch {
		return '0.0.0';
	}
})();

interface Release {
	version: string;
	/** What is new, for people. */
	page: string;
	published: string;
	assets: { name: string; url: string; bytes: number }[];
}

export type Phase = 'idle' | 'downloading' | 'unpacking' | 'restarting';

export interface UpdateStatus {
	version: string;
	/** Why this install cannot update itself, or null when it can. */
	obstacle: string | null;
	/** Newer than this one, or null. */
	available: { version: string; page: string; published: string } | null;
	/** The newest was looked for and could not be found out. */
	unreachable: boolean;
	phase: Phase;
	/** From 0 to 1, while downloading. */
	progress: number;
	/** What went wrong with the last attempt. */
	problem: string | null;
}

/** Something that went wrong which the artist can be told as it is. */
export class UpdateError extends Error {}

export function isNewer(a: string, b: string): boolean {
	const [x, y] = [a, b].map((v) => v.split('.').map(Number));
	const at = x.findIndex((n, i) => n !== y[i]);
	return at !== -1 && x[at] > y[at];
}

// ------------------------------------------------------------------- finding

const LOOK_AGAIN_MS = 60 * 60 * 1000;
let found: { release: Release | null; at: number; unreachable: boolean } | null = null;

const get = (url: string, headers: Record<string, string> = {}, ms = 15_000) =>
	fetch(url, {
		headers: { 'user-agent': 'vitrine', ...headers },
		signal: AbortSignal.timeout(ms)
	});

async function ask(): Promise<Release | null> {
	const answer = await get(UPDATE_FEED, { accept: 'application/vnd.github+json' });
	// There has not been a release yet.
	if (answer.status === 404) return null;
	if (!answer.ok) throw new Error(`The release feed answered ${answer.status}`);

	const release = await answer.json();
	const version = String(release.tag_name).replace(/^v/, '');
	// Also what keeps anything odd out of a path later on.
	if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
	return {
		version,
		page: String(release.html_url ?? ''),
		published: String(release.published_at ?? ''),
		assets: (release.assets ?? []).map(
			(asset: { name: string; browser_download_url: string; size: number }) => ({
				name: asset.name,
				url: asset.browser_download_url,
				bytes: asset.size
			})
		)
	};
}

/**
 * The newest release, asked for at most once an hour.
 *
 * Only ever because the artist is looking at the settings. A gallery that nobody
 * is running into does not need to tell GitHub that it exists.
 */
async function newest(again = false): Promise<Release | null> {
	if (UPDATE_FEED === 'off') return null;
	if (again || !found || Date.now() - found.at > LOOK_AGAIN_MS) {
		try {
			found = { release: await ask(), at: Date.now(), unreachable: false };
		} catch (err) {
			console.warn('[vitrine] Could not look for updates:', (err as Error).message);
			found = { release: found?.release ?? null, at: Date.now(), unreachable: true };
		}
	}
	return found.release;
}

// ------------------------------------------------------------------- status

let phase: Phase = 'idle';
let progress = 0;
let problem: string | null = null;

/** The name releases use for the kind of machine this is, or null. */
function platform(): string | null {
	if (process.platform !== 'linux' || !['x64', 'arm64'].includes(process.arch)) return null;
	// Alpine and its like need builds of their own, which there are not.
	const { header } = process.report.getReport() as { header: { glibcVersionRuntime?: string } };
	return header.glibcVersionRuntime ? `linux-${process.arch}` : null;
}
const PLATFORM = platform();

function obstacle(): string | null {
	if (UPDATE_FEED === 'off') return 'Updating from here is switched off on this server.';
	if (!PLATFORM) return 'There are no ready-made updates for this kind of machine.';
	if (!process.env.VITRINE_LAUNCHER || !process.send) {
		return 'It was not started with launcher.js, which is what puts an update in place.';
	}
	return null;
}

/** What the launcher had to say about the last attempt, if that failed. */
async function lastFailure(): Promise<{ version: string; reason: string } | null> {
	try {
		const { failed } = JSON.parse(await readFile(join(VERSIONS_DIR, 'state.json'), 'utf8'));
		return failed ?? null;
	} catch {
		return null;
	}
}

export async function updateStatus(again = false): Promise<UpdateStatus> {
	const release = await newest(again);
	const available = release && isNewer(release.version, VERSION) ? release : null;

	let wrong = problem;
	if (!wrong && phase === 'idle' && available) {
		const failed = await lastFailure();
		if (failed?.version === available.version) {
			wrong =
				`Version ${failed.version} was tried and did not work here, so this one was put back ` +
				`with everything as it was. ${failed.reason}`;
		}
	}

	return {
		version: VERSION,
		obstacle: obstacle(),
		available: available && {
			version: available.version,
			page: available.page,
			published: available.published
		},
		unreachable: !!found?.unreachable,
		phase,
		progress,
		problem: wrong
	};
}

// --------------------------------------------------------------- installing

/** The sum a file is meant to have, from a list that is signed. */
export function trustedSum(
	list: string,
	signature: string,
	name: string,
	key = UPDATE_PUBLIC_KEY
): string {
	const genuine = verify(
		null,
		Buffer.from(list),
		createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }),
		Buffer.from(signature.trim(), 'base64')
	);
	if (!genuine) throw new UpdateError('The update is not signed by Vitrine, so it was left alone.');

	// Names carry their version, so an old release cannot be passed off as a new one.
	const line = list.split('\n').find((l) => l.trim().split(/\s+/)[1] === name);
	const sum = line?.trim().split(/\s+/)[0];
	if (!sum || !/^[0-9a-f]{64}$/.test(sum)) {
		throw new UpdateError('That release does not say what its files should be.');
	}
	return sum;
}

async function text(url: string): Promise<string> {
	const answer = await get(url);
	if (!answer.ok) throw new UpdateError('Part of the update could not be downloaded.');
	return answer.text();
}

async function download(url: string, to: string, bytes: number): Promise<string> {
	const answer = await get(url, {}, 30 * 60 * 1000);
	if (!answer.ok || !answer.body) throw new UpdateError('The update could not be downloaded.');

	const sum = createHash('sha256');
	let received = 0;
	await pipeline(
		Readable.fromWeb(answer.body as import('node:stream/web').ReadableStream),
		new Transform({
			transform(chunk: Buffer, _encoding, done) {
				received += chunk.length;
				// Nothing says that what is being sent will ever end.
				if (received > bytes) return done(new UpdateError('The update is not the size it said.'));
				sum.update(chunk);
				progress = received / bytes;
				done(null, chunk);
			}
		}),
		createWriteStream(to)
	);
	return sum.digest('hex');
}

async function unpack(archive: string, into: string): Promise<void> {
	await mkdir(into, { recursive: true });
	const tar = spawn('tar', ['-x', '--no-same-owner', '-C', into], {
		stdio: ['pipe', 'ignore', 'pipe']
	});
	let said = '';
	tar.stderr.on('data', (chunk) => (said += chunk));
	const finished = new Promise<void>((resolve, reject) => {
		tar.once('error', reject);
		tar.once('close', (code) =>
			code === 0 ? resolve() : reject(new Error(said.trim() || `tar ended with ${code}`))
		);
	});
	await Promise.all([pipeline(createReadStream(archive), createGunzip(), tar.stdin), finished]);
}

async function install(release: Release): Promise<void> {
	const name = `vitrine-${release.version}-${PLATFORM}.tar.gz`;
	const asset = (wanted: string) => {
		const found = release.assets.find((a) => a.name === wanted);
		// Published before its files have finished arriving, or not for this machine.
		if (!found) throw new UpdateError(`That release has no ${wanted} yet. Try again later.`);
		return found;
	};
	const archive = asset(name);
	const [list, signature] = await Promise.all([
		text(asset('SHA256SUMS').url),
		text(asset('SHA256SUMS.sig').url)
	]);
	const expected = trustedSum(list, signature, name);

	// Itself, and three or four times that once it is unpacked.
	await requireRoomFor(archive.bytes * 5);
	const staging = join(VERSIONS_DIR, 'incoming');
	await rm(staging, { recursive: true, force: true });
	await mkdir(staging, { recursive: true });
	try {
		const packed = join(staging, name);
		if ((await download(archive.url, packed, archive.bytes)) !== expected) {
			throw new UpdateError('What arrived is not what was sent, so it was thrown away.');
		}

		phase = 'unpacking';
		const unpacked = join(staging, 'app');
		await unpack(packed, unpacked);
		await stat(join(unpacked, 'build/index.js'));

		const place = join(VERSIONS_DIR, release.version);
		await rm(place, { recursive: true, force: true });
		await rename(unpacked, place);
	} finally {
		await rm(staging, { recursive: true, force: true });
	}
}

/**
 * Starts updating to the newest version, and returns before it has.
 *
 * It takes a minute or more, and at the end of it this process is gone. So the
 * page asks how it is going, rather than waiting for an answer that would never
 * come.
 */
export async function startUpdate(): Promise<void> {
	if (phase !== 'idle') return;
	const inTheWay = obstacle();
	if (inTheWay) throw new UpdateError(inTheWay);

	phase = 'downloading';
	progress = 0;
	problem = null;

	const release = await newest(true);
	if (!release || !isNewer(release.version, VERSION)) {
		phase = 'idle';
		throw new UpdateError('There is nothing newer to change to.');
	}

	install(release)
		.then(() => {
			phase = 'restarting';
			console.log(`[vitrine] Version ${release.version} is ready. Restarting into it.`);
			process.send!({ type: 'switch', version: release.version });
		})
		.catch((err: unknown) => {
			console.error('[vitrine] Could not update:', err);
			phase = 'idle';
			const { code } = err as NodeJS.ErrnoException;
			if (err instanceof UpdateError) problem = err.message;
			else if (err instanceof DiskFullError || code === 'ENOSPC') {
				problem = 'There is not enough room on the server’s disk for the update.';
			} else problem = 'The update could not be installed. The server’s log says why.';
		});
}
