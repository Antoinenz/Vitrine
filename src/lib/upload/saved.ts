/**
 * Uploads that have not finished, kept where a reload cannot lose them.
 *
 * A page cannot ask for a file it was given before: the picker and the drop
 * hand it over once, to that page. So the photographs themselves are copied
 * into the browser's own database until each is safely on the server, and
 * whichever page of the gallery opens next carries on with them.
 *
 * Every function here gives up quietly. A private window may refuse to store
 * files, and a disk may have no room for a second copy of them, and in both
 * cases the upload itself is still perfectly able to finish.
 */

export type SavedUpload = {
	id: string;
	file: File;
	type: string;
	slug: string;
	/** Which tab is sending it. */
	tab: string;
	/** Keeps the order they were chosen in, which is the order they are shown in. */
	order: number;
};

const DB_NAME = 'vitrine-uploads';
const STORE = 'files';

/** A tab is known by a lock it holds for as long as it exists. */
const lockName = (tab: string) => `vitrine-upload-tab:${tab}`;

let database: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
	database ??= new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, 1);
		request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	return database;
}

/** Runs one transaction, and resolves once what it did is on disk. */
async function transact<T>(
	mode: IDBTransactionMode,
	work: (store: IDBObjectStore) => IDBRequest<T> | void
): Promise<T | undefined> {
	const db = await open();
	return new Promise((resolve, reject) => {
		const tx = db.transaction(STORE, mode);
		const request = work(tx.objectStore(STORE));
		tx.oncomplete = () => resolve(request?.result);
		tx.onabort = () => reject(tx.error);
	});
}

/**
 * Too large to keep a second copy of.
 *
 * It would take as long as sending it, and as much of the disk again. A video
 * this size still survives a dropped connection, and has to be chosen again after
 * a reload.
 */
const MOST_KEPT = 500 * 1024 * 1024;

/** Whether the copy was kept. */
export async function save(upload: SavedUpload): Promise<boolean> {
	if (upload.file.size > MOST_KEPT) return false;
	try {
		await transact('readwrite', (store) => store.put(upload));
		return true;
	} catch {
		return false;
	}
}

export async function forget(id: string): Promise<void> {
	await transact('readwrite', (store) => store.delete(id)).catch(() => undefined);
}

/** The kept copy, for when the original can no longer be read. */
export async function savedFile(id: string): Promise<File | null> {
	const row = await transact<SavedUpload>('readonly', (store) => store.get(id)).catch(() => null);
	return row?.file ?? null;
}

async function belongingTo(tab: string): Promise<SavedUpload[]> {
	const rows = await transact<SavedUpload[]>('readonly', (store) => store.getAll());
	return (rows ?? []).filter((row) => row.tab === tab).sort((a, b) => a.order - b.order);
}

/** Announces this tab, so that no other takes over what it is sending. */
export function holdTab(tab: string): void {
	void navigator.locks?.request(lockName(tab), () => new Promise(() => {})).catch(() => undefined);
}

/**
 * Takes over what other tabs left unfinished, handing each lot to `found`.
 *
 * Another tab may still be sending them. Its lock says so, and asking for that
 * lock is also how to be told the moment it closes: the browser grants it then,
 * to one tab only, so two that are both waiting cannot both take the files.
 *
 * Browsers offer locks only over HTTPS. Without them everything is taken at
 * once, and the worst that can happen is a file sent twice, which the server
 * recognises.
 */
export async function takeOver(
	tab: string,
	found: (uploads: SavedUpload[]) => void
): Promise<void> {
	let owners: Set<string>;
	try {
		const rows = await transact<SavedUpload[]>('readonly', (store) => store.getAll());
		owners = new Set((rows ?? []).map((row) => row.tab));
	} catch {
		return;
	}
	owners.delete(tab);

	for (const owner of owners) {
		const claim = async () => {
			const left = await belongingTo(owner);
			for (const row of left) await save({ ...row, tab });
			if (left.length > 0) found(left);
		};
		const claimed = navigator.locks ? navigator.locks.request(lockName(owner), claim) : claim();
		void Promise.resolve(claimed).catch(() => undefined);
	}
}
