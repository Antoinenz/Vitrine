import { describe, it, expect } from 'vitest';
import { droppedFiles, mediaType } from './files';

describe('mediaType', () => {
	it('believes the browser when it says something', () => {
		expect(mediaType({ name: 'a.jpg', type: 'image/jpeg' })).toBe('image/jpeg');
		expect(mediaType({ name: 'notes.jpg', type: 'text/plain' })).toBeNull();
	});

	it('goes by the name when it does not', () => {
		expect(mediaType({ name: 'IMG_0001.HEIC', type: '' })).toBe('image/heic');
		expect(mediaType({ name: 'IMG_0002.MOV', type: '' })).toBe('video/quicktime');
		expect(mediaType({ name: '.DS_Store', type: '' })).toBeNull();
		expect(mediaType({ name: 'jpg', type: '' })).toBe('image/jpeg');
	});
});

/** Enough of the browser's directory interface to put a tree in a drop. */
type Tree = { [name: string]: Tree | null };

function entry(name: string, tree: Tree | null): unknown {
	if (tree === null) {
		return {
			name,
			isFile: true,
			isDirectory: false,
			file: (ok: (f: File) => void) => ok(new File(['x'], name))
		};
	}
	// Three at a time, as a browser hands over a hundred at a time.
	const batches = Object.entries(tree).map(([n, t]) => entry(n, t));
	return {
		name,
		isFile: false,
		isDirectory: true,
		createReader: () => ({ readEntries: (ok: (e: unknown[]) => void) => ok(batches.splice(0, 3)) })
	};
}

const drop = (tree: Tree) =>
	droppedFiles({
		items: Object.entries(tree).map(([name, t]) => ({
			kind: 'file',
			webkitGetAsEntry: () => entry(name, t),
			getAsFile: () => new File(['x'], name)
		}))
	} as unknown as DataTransfer);

describe('droppedFiles', () => {
	it('finds everything in a folder, in the order it is numbered', async () => {
		const { files, folder } = await drop({
			'Milford Sound': {
				'IMG_10.jpg': null,
				'IMG_9.jpg': null,
				Extras: { 'a.jpg': null },
				'IMG_1.jpg': null,
				'._IMG_1.jpg': null,
				'IMG_2.jpg': null
			}
		});

		expect(files.map((f) => f.name)).toEqual([
			'IMG_1.jpg',
			'IMG_2.jpg',
			'IMG_9.jpg',
			'IMG_10.jpg',
			'a.jpg'
		]);
		expect(folder).toBe('Milford Sound');
	});

	it('claims no folder name for loose files, or for several folders', async () => {
		expect(await drop({ 'a.jpg': null, 'b.jpg': null })).toMatchObject({ folder: null });

		const two = await drop({ One: { 'a.jpg': null }, Two: { 'b.jpg': null } });
		expect(two.files).toHaveLength(2);
		expect(two.folder).toBeNull();
	});
});
