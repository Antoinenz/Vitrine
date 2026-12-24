/**
 * Working out which files somebody means.
 */

const BY_EXTENSION: Record<string, string> = {
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	png: 'image/png',
	webp: 'image/webp',
	avif: 'image/avif',
	tif: 'image/tiff',
	tiff: 'image/tiff',
	heic: 'image/heic',
	heif: 'image/heif',
	mp4: 'video/mp4',
	m4v: 'video/x-m4v',
	mov: 'video/quicktime',
	webm: 'video/webm',
	mkv: 'video/x-matroska',
	'3gp': 'video/3gpp'
};

/**
 * The type of a photograph or video, or null when it is neither.
 *
 * The name is asked when the browser does not know. That is not only for
 * obscure formats: Chrome and Firefox give a HEIC photograph no type at all on
 * most systems, so photographs straight off a phone were being dropped without
 * a word, as though nothing had happened.
 */
export function mediaType(file: { name: string; type: string }): string | null {
	if (file.type) return /^(image|video)\//.test(file.type) ? file.type : null;
	return BY_EXTENSION[file.name.split('.').pop()?.toLowerCase() ?? ''] ?? null;
}

/** What was dropped, and the folder it came in if it was exactly one. */
export type Dropped = { files: File[]; folder: string | null };

/** The way files are numbered: `IMG_9` before `IMG_10`. */
const byName = new Intl.Collator(undefined, { numeric: true });

function fileOf(entry: FileSystemFileEntry): Promise<File | null> {
	// One unreadable file should not lose the rest of the folder.
	return new Promise((resolve) => entry.file(resolve, () => resolve(null)));
}

async function childrenOf(folder: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
	const reader = folder.createReader();
	const all: FileSystemEntry[] = [];
	// Handed over in batches of a hundred or so, and finished only when a batch
	// comes back empty. Reading once would silently cut a large folder short.
	for (;;) {
		const batch = await new Promise<FileSystemEntry[]>((resolve) =>
			reader.readEntries(resolve, () => resolve([]))
		);
		if (batch.length === 0) return all;
		all.push(...batch);
	}
}

async function filesIn(entry: FileSystemEntry): Promise<File[]> {
	// Hidden files, chiefly the `._IMG_1234.jpg` companions macOS leaves on
	// memory cards: named like photographs and holding no picture.
	if (entry.name.startsWith('.')) return [];

	if (entry.isFile) {
		const file = await fileOf(entry as FileSystemFileEntry);
		return file ? [file] : [];
	}

	const children = await childrenOf(entry as FileSystemDirectoryEntry);
	// A folder is listed in whatever order the disk keeps it. Its own photographs
	// first, then its subfolders', each by name.
	children.sort((a, b) =>
		a.isFile === b.isFile ? byName.compare(a.name, b.name) : a.isFile ? -1 : 1
	);

	const files: File[] = [];
	for (const child of children) files.push(...(await filesIn(child)));
	return files;
}

/**
 * Every file in a drop, looking inside folders.
 *
 * `dataTransfer.files` lists a dropped folder as a single unreadable item with
 * no type, so reading only that made dropping a folder do nothing at all.
 *
 * Call this straight from the event handler. The list of items is emptied as
 * soon as the handler returns, so everything needed from it is taken before the
 * first `await`.
 */
export async function droppedFiles(transfer: DataTransfer): Promise<Dropped> {
	const items = Array.from(transfer.items)
		.filter((item) => item.kind === 'file')
		.map((item) => ({ entry: item.webkitGetAsEntry?.() ?? null, file: item.getAsFile() }));

	const files: File[] = [];
	for (const { entry, file } of items) {
		if (entry?.isDirectory) files.push(...(await filesIn(entry)));
		else if (file) files.push(file);
	}

	const only = items.length === 1 ? items[0].entry : null;
	return { files, folder: only?.isDirectory ? only.name : null };
}
