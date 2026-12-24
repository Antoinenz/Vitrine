import { eq } from 'drizzle-orm';
import { db } from './db';
import { photos } from './db/schema';
import { bucket } from './bucket';
import { bringBack, sendAway } from './originals';
import { deleteOriginal, exists, originalPath } from './storage';

/**
 * Moving originals between this server's disk and the bucket.
 *
 * An upload always lands on the disk. It is answered as soon as it is safe there,
 * and its renditions are made from a file that is at hand. Only then does it go to
 * the bucket, in its own time, so a slow bucket keeps nobody waiting and one that
 * is away loses nothing.
 *
 * What was here before there was a bucket stays until somebody asks for it to be
 * moved, and can be brought back the same way. Either goes one file at a time and
 * can stop anywhere, because each is found wherever it is. Bringing back copies:
 * whoever gives up the bucket empties it, once they have seen everything is here.
 */

export type Direction = 'away' | 'back';

let job: { direction: Direction } | null = null;
let problem: string | null = null;

/** Once they are being brought back, new ones stay as well. */
let staying = false;

/** Every original there is. The trash's too, which can still be restored. */
const everyKey = () =>
	db
		.selectDistinct({ key: photos.storageKey })
		.from(photos) // Not only photoNotTrashed.
		.all()
		.map((row) => row.key);

/** For the settings. Null without a bucket, where there is nothing to say. */
export async function whereOriginalsAre() {
	if (!bucket) return null;
	const keys = everyKey();
	let here = 0;
	for (const key of keys) if (await exists(originalPath(key))) here++;
	return {
		bucket: bucket.name,
		here,
		away: keys.length - here,
		moving: job?.direction ?? null,
		problem
	};
}

/** In a row, after which it is the bucket there is something wrong with. */
const ENOUGH_FAILURES = 3;

/** Starts, instead of whatever was going on, and goes on after the request is answered. */
export function moveOriginals(direction: Direction): void {
	if (!bucket || job?.direction === direction) return;
	const mine = { direction };
	job = mine;
	problem = null;
	staying = direction === 'back';
	if (staying) leaving.clear();

	void (async () => {
		let failures = 0;
		for (const key of everyKey()) {
			if (job !== mine) return;
			try {
				await (direction === 'away' ? send(key) : bringBack(key));
				failures = 0;
			} catch (err) {
				// One that is lost or damaged must not keep the others from moving.
				console.error(`[vitrine] Could not move ${key}: ${(err as Error).message}`);
				if (job === mine) problem = (err as Error).message;
				if (++failures === ENOUGH_FAILURES) return;
			}
		}
	})().finally(() => {
		if (job === mine) job = null;
	});
}

export function stopMoving(): void {
	job = null;
}

async function send(key: string): Promise<void> {
	const wanted = () =>
		db.select({ id: photos.id }).from(photos).where(eq(photos.storageKey, key)).get();
	try {
		await sendAway(key);
	} catch (err) {
		// It may have been deleted for good on its way, which is not a problem.
		if (wanted()) throw err;
	}
	if (!wanted()) await deleteOriginal(key);
}

const RETRY_MS = 5 * 60_000;

/** New ones on their way out. After a restart they are the settings' to move. */
const leaving = new Set<string>();
let sending = false;

/** Sends one that has just been processed for the first time. */
export function sendSoon(key: string): void {
	if (!bucket || staying) return;
	leaving.add(key);
	if (!sending) void sendLeaving();
}

async function sendLeaving(): Promise<void> {
	sending = true;
	for (const key of leaving) {
		leaving.delete(key);
		try {
			await send(key);
		} catch (err) {
			console.error(`[vitrine] Keeping new originals here for now: ${(err as Error).message}`);
			// Behind the others, in case it is this one and not the bucket.
			if (!staying) leaving.add(key);
			setTimeout(() => void sendLeaving(), RETRY_MS).unref();
			return;
		}
	}
	sending = false;
}
