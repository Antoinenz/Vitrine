import { reachable } from '../reachable';
import { refreshPage } from '../refresh-page';
import { mediaType } from './files';
import { afterFailure } from './failure';
import { forget, holdTab, save, savedFile, takeOver } from './saved';

/**
 * The upload queue.
 *
 * Module-level rather than component state, and that is the whole reason this
 * file exists. Uploads used to live inside `Uploader.svelte` on the admin page,
 * where the component and the upload had the same lifetime. Now that photos can
 * be dropped anywhere, the artist can drop sixty files and immediately navigate
 * — to another collection, back to the gallery — and unmounting the component
 * that owned the queue would abort every transfer in flight. State that outlives
 * the page has to live outside the page.
 *
 * One request per file, not a single multipart POST, and several for a large one. That buys real per-file
 * progress, a failure that costs one file instead of the batch, and a retry that
 * doesn't re-send everything.
 *
 * ## Being interrupted
 *
 * Sixty photographs take minutes, and something will happen in them. None of it
 * should need the artist to work out which ones made it:
 *
 * - **The page goes away.** The files are kept in the browser (`saved.ts`) and
 *   the next page of the gallery to open carries on.
 * - **The connection goes, or the server restarts.** Nothing has failed, so
 *   nothing is marked as failed. The queue waits, asks every few seconds, and
 *   carries on when there is an answer.
 * - **Something that would stop every file the same way**, a session that ran
 *   out or a full disk, stops the queue once and says so, instead of sending
 *   sixty files to be refused one at a time.
 *
 * Sending something again is always safe. Every upload has an id of its own and
 * the server recognises one it already has.
 */

/**
 * Browsers cap connections per origin anyway, and more parallel uploads would
 * only starve the server's encoder of CPU while making each file take longer to
 * land. Three keeps the pipe full without fighting the ingest worker.
 */
const CONCURRENCY = 3;

/** How often to ask whether the server is back. */
const RECONNECT_MS = 3000;

/**
 * How long a transfer may stand still before it is given up and sent again.
 *
 * A laptop that slept, or moved to another network, leaves a request that will
 * never fail and never finish. Generous, because it also has to cover the end:
 * a proxy may take in the whole file before passing any of it on.
 */
const STALLED_MS = 120_000;

export type UploadStatus = 'queued' | 'uploading' | 'done' | 'error';

export type UploadItem = {
	/**
	 * Its own identity, not the file's. The same photograph can be sent twice, to
	 * one collection or two, and both have to be told apart, in the panel and by
	 * the server.
	 */
	id: string;
	file: File;
	name: string;
	type: string;
	/** Which collection this file is bound for, captured at enqueue time. */
	slug: string;
	progress: number;
	status: UploadStatus;
	error?: string;
	/** How often it has failed with the server there and answering. */
	attempts: number;
	/** Whether a reload would find it again. */
	kept: boolean;
	/** Not before this time, after a failure. */
	notBefore: number;
};

/**
 * Never reassigned — only mutated — so it can be exported directly. Reassigning
 * an exported `$state` binding is a compile error in Svelte 5, and it would also
 * break every consumer's reference.
 */
export const items = $state<UploadItem[]>([]);

type Hold = {
	/** Waiting for the server to be reachable again. */
	offline: boolean;
	/** Why the queue has stopped until the artist does something, if it has. */
	stopped: { reason: string; signedOut: boolean } | null;
};

export const hold = $state<Hold>({ offline: false, stopped: null });

/** Files still going up, or waiting to. */
export function activeCount(): number {
	return items.filter((i) => i.status === 'uploading' || i.status === 'queued').length;
}

/** Whether anything is on its way at this moment, as opposed to waiting. */
export function sending(): boolean {
	return items.some((i) => i.status === 'uploading');
}

export function failedItems(): UploadItem[] {
	return items.filter((i) => i.status === 'error');
}

/**
 * Whether leaving the page would interrupt something.
 *
 * Not while the queue has stopped and every file is kept: signing in again is
 * exactly what is being asked for, and warning against it would be perverse.
 */
export function worthStayingFor(): boolean {
	return items.some(
		(i) => i.status === 'uploading' || (i.status === 'queued' && (hold.stopped === null || !i.kept))
	);
}

/** `crypto.randomUUID` is missing over plain HTTP, which a LAN address is. */
function newId(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	bytes[6] = (bytes[6] & 0x0f) | 0x40;
	bytes[8] = (bytes[8] & 0x3f) | 0x80;
	const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
	return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}

const tab = newId();
let order = 0;
let announced = false;

function announce() {
	if (announced) return;
	announced = true;
	holdTab(tab);
}

/** One at a time, so sixty photographs are not all being copied at once. */
let saving: Promise<unknown> = Promise.resolve();

function keep(item: UploadItem) {
	announce();
	const { id, file, type, slug } = item;
	const place = Date.now() * 1000 + order++;
	saving = saving.then(async () => {
		// Small ones are often finished before their turn comes.
		if (!isPending(id)) return;
		const kept = await save({ id, file, type, slug, tab, order: place });
		if (!isPending(id)) await forget(id);
		else if (kept) items.find((i) => i.id === id)!.kept = true;
	});
}

function isPending(id: string): boolean {
	const item = items.find((i) => i.id === id);
	return item !== undefined && item.status !== 'done' && !refused.has(id);
}

/** Refused for good by the server, so there is no use in offering them again. */
// Nothing on screen reads it, so it has no need to be reactive.
// eslint-disable-next-line svelte/prefer-svelte-reactivity
const refused = new Set<string>();

/**
 * Accepts files for a collection.
 *
 * What is neither a photograph nor a video is dropped silently rather than queued and rejected by the server:
 * dragging a folder in usually sweeps up a `.DS_Store` or a sidecar file, and
 * showing those as failures would make a clean upload look broken.
 */
export function enqueue(files: Iterable<File>, slug: string): number {
	let added = 0;
	for (const file of files) {
		const type = mediaType(file);
		if (!type) continue;
		add({ id: newId(), file, type, slug }, false);
		keep(items[items.length - 1]);
		added++;
	}

	if (added > 0) pump();
	return added;
}

function add(upload: Pick<UploadItem, 'id' | 'file' | 'type' | 'slug'>, kept: boolean) {
	items.push({
		...upload,
		name: upload.file.name,
		progress: 0,
		status: 'queued',
		attempts: 0,
		kept,
		notBefore: 0
	});
}

let resumed = false;

/**
 * Carries on with whatever was interrupted: by this page being loaded again, or
 * by having to sign in again.
 */
export function resume() {
	if (hold.stopped) carryOn();
	if (resumed) return;
	resumed = true;

	void takeOver(tab, (uploads) => {
		announce();
		for (const upload of uploads) add(upload, true);
		pump();
	});
}

/** Starts again after the queue stopped itself. */
export function carryOn() {
	hold.stopped = null;
	pump();
}

type Answer = {
	status: number;
	message?: string;
	/** How much of a file sent in pieces has arrived. */
	size?: number;
};

// eslint-disable-next-line svelte/prefer-svelte-reactivity -- never shown
const requests = new Map<string, XMLHttpRequest>();

/**
 * The most that goes into one request.
 *
 * Anything larger is sent in pieces of this size. A proxy in front of the gallery
 * usually has a limit of its own, 100 MB at Cloudflare, and a connection that
 * drops should cost one piece and not a whole video.
 */
const PIECE = 32 * 1024 * 1024;

/** Sends one file. Status 0 is no answer at all. */
async function send(item: UploadItem, file: File): Promise<Answer> {
	const finish =
		`/api/collections/${encodeURIComponent(item.slug)}/upload` +
		`?name=${encodeURIComponent(item.name)}&id=${item.id}`;
	if (file.size <= PIECE) return request(item, 'POST', finish, file);

	const part = `/api/uploads/${item.id}`;
	// Some of it may be there from before.
	let answer = await request(
		item,
		'GET',
		`${part}?type=${encodeURIComponent(item.type)}&of=${file.size}`
	);
	while (answer.size !== undefined && answer.size < file.size) {
		const offset = answer.size;
		item.progress = offset / file.size;
		answer = await request(
			item,
			'PUT',
			`${part}?offset=${offset}`,
			file.slice(offset, offset + PIECE),
			{ offset, of: file.size }
		);
		// It is getting there, however often it has had to stop.
		if ((answer.size ?? 0) > offset) item.attempts = 0;
	}
	if (answer.size === undefined) return answer;
	return request(item, 'POST', `${finish}&parts=${file.size}`);
}

/** One request, reporting how far along the file it is. */
function request(
	item: UploadItem,
	method: string,
	url: string,
	body?: Blob,
	{ offset, of }: { offset: number; of: number } = { offset: 0, of: body?.size ?? 0 }
): Promise<Answer> {
	return new Promise((resolve) => {
		// Cancelled between two pieces.
		if (!items.some((i) => i.id === item.id)) return resolve({ status: 0 });

		const xhr = new XMLHttpRequest();
		requests.set(item.id, xhr);

		// XHR rather than fetch: fetch still has no upload progress event, and
		// progress is the entire point of showing this UI.
		xhr.open(method, url);
		xhr.setRequestHeader('content-type', item.type);

		let stalled: ReturnType<typeof setTimeout>;
		const alive = () => {
			clearTimeout(stalled);
			stalled = setTimeout(() => xhr.abort(), STALLED_MS);
		};
		alive();

		xhr.upload.addEventListener('progress', (e) => {
			alive();
			if (of > 0) item.progress = Math.min(1, (offset + e.loaded) / of);
		});

		// Whichever way it ended. Without an answer the status is 0.
		xhr.addEventListener('loadend', () => {
			clearTimeout(stalled);
			requests.delete(item.id);
			resolve({ status: xhr.status, ...said(xhr) });
		});

		xhr.send(body);
	});
}

function said(xhr: XMLHttpRequest): { message?: string; size?: number } {
	try {
		const { message, size } = JSON.parse(xhr.responseText);
		return { message, size };
	} catch {
		return {};
	}
}

async function upload(item: UploadItem): Promise<void> {
	// The second time round, from the copy. The original may have been on a
	// memory card that has since been taken out.
	const file = (item.attempts > 0 && item.kept && (await savedFile(item.id))) || item.file;
	const answer = await send(item, file);

	// Cancelled while it was going up.
	if (!items.some((i) => i.id === item.id)) return;

	if (answer.status >= 200 && answer.status < 300) {
		item.progress = 1;
		item.status = 'done';
		void forget(item.id);
		return;
	}

	item.progress = 0;
	const answered = answer.status >= 400 && answer.status < 500;
	const next = afterFailure(answer, item.attempts, answered || (await reachable()));

	switch (next.then) {
		case 'wait':
			item.status = 'queued';
			void waitForServer();
			break;
		case 'again':
			item.attempts++;
			item.notBefore = Date.now() + next.delay;
			item.status = 'queued';
			setTimeout(pump, next.delay + 50);
			break;
		case 'stop':
			item.status = 'queued';
			hold.stopped = { reason: next.reason, signedOut: next.signedOut };
			break;
		case 'fail':
			item.status = 'error';
			item.error = next.reason;
			if (next.final) {
				refused.add(item.id);
				void forget(item.id);
			}
			break;
	}
}

async function waitForServer() {
	if (hold.offline) return;
	hold.offline = true;

	while (activeCount() > 0 && !(await reachable())) {
		await new Promise<void>((resolve) => {
			const done = () => {
				clearTimeout(timer);
				removeEventListener('online', done);
				resolve();
			};
			const timer = setTimeout(done, RECONNECT_MS);
			addEventListener('online', done);
		});
	}

	hold.offline = false;
	pump();
}

let running = 0;

/** Starts as many as there is room for. Safe to call at any time. */
function pump() {
	while (running < CONCURRENCY && !hold.offline && !hold.stopped) {
		const now = Date.now();
		const item = items.find((i) => i.status === 'queued' && i.notBefore <= now);
		if (!item) return;

		item.status = 'uploading';
		running++;
		void upload(item).finally(() => {
			running--;
			pump();
			// Refreshes whatever page is showing — the photo grid, the processing
			// badges, the stack on the artist page — in one round trip.
			// Not when signed out: the page would become one that a visitor sees, or
			// no page at all, and take the explanation with it.
			if (running === 0 && !hold.stopped?.signedOut) void refreshPage();
		});
	}
}

export function retry(item: UploadItem) {
	item.status = 'queued';
	item.attempts = 0;
	item.notBefore = 0;
	item.error = undefined;
	refused.delete(item.id);
	pump();
}

/** Empties the panel of everything that is over with, one way or the other. */
export function clearFinished() {
	for (let i = items.length - 1; i >= 0; i--) {
		if (items[i].status !== 'done' && items[i].status !== 'error') continue;
		void forget(items[i].id);
		items.splice(i, 1);
	}
}

/**
 * Drops everything that has not been sent. What has arrived stays.
 *
 * Resolves once the copies are gone too, for signing out on somebody else's
 * computer.
 */
export async function cancelAll(): Promise<void> {
	const unsent = items.filter((i) => i.status !== 'done');
	const ids = unsent.map((i) => i.id);
	const begun = unsent.filter((i) => i.file.size > PIECE).map((i) => i.id);
	for (let i = items.length - 1; i >= 0; i--) {
		if (items[i].status !== 'done') items.splice(i, 1);
	}
	hold.stopped = null;

	for (const id of ids) requests.get(id)?.abort();
	// Nobody is coming back for what there is of these.
	for (const id of begun) {
		void fetch(`/api/uploads/${id}`, { method: 'DELETE', keepalive: true }).catch(() => undefined);
	}
	await saving;
	await Promise.all(ids.map(forget));
}
