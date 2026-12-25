import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';

/**
 * The queue, from an upload on disk to a photograph that can be served.
 *
 * With a data directory of its own, set before anything reads the setting: the
 * worker takes any pending photograph it finds, so it must not share a database
 * with another test file.
 */
const dir = mkdtempSync(join(tmpdir(), 'vitrine-worker-'));

const noFfmpeg = spawnSync('ffmpeg', ['-version']).status !== 0;

type Modules = {
	worker: typeof import('./worker');
	video: typeof import('./video');
	storage: typeof import('../storage');
	trash: typeof import('../actions/trash');
	store: typeof import('../photo-store');
	db: (typeof import('../db'))['db'];
	schema: typeof import('../db/schema');
};
let m: Modules;

beforeAll(async () => {
	process.env.DATA_DIR = dir;
	process.env.IMAGE_FORMATS = 'webp';
	m = {
		worker: await import('./worker'),
		video: await import('./video'),
		storage: await import('../storage'),
		trash: await import('../actions/trash'),
		store: await import('../photo-store'),
		db: (await import('../db')).db,
		schema: await import('../db/schema')
	};
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeEach(() => {
	const { users, collections } = m.schema;
	m.db.delete(users).run();
	m.db.insert(users).values({ id: 'u1', email: 'a@b.c', passwordHash: 'x' }).run();
	m.db
		.insert(collections)
		.values({ id: 'c1', ownerId: 'u1', slug: 'c1', title: 'C1', sortKey: 'a0' })
		.run();
});

async function add(
	id: string,
	status: 'pending' | 'processing' | 'ready' = 'pending',
	width = 700,
	film?: Buffer
) {
	const body =
		film ??
		(await sharp({ create: { width, height: 500, channels: 3, background: '#357' } })
			.jpeg()
			.toBuffer());
	const name = `${id}.${film ? 'mp4' : 'jpg'}`;
	const stored = await m.storage.storeOriginal(Readable.from([body]), name);
	m.db
		.insert(m.schema.photos)
		.values({
			id,
			collectionId: 'c1',
			kind: film ? 'video' : 'photo',
			storageKey: stored.storageKey,
			originalName: name,
			contentType: film ? 'video/mp4' : 'image/jpeg',
			bytes: body.length,
			sortKey: 'a0',
			status
		})
		.run();
}

const status = (id: string) =>
	m.db.select().from(m.schema.photos).where(eq(m.schema.photos.id, id)).get()?.status;
const files = (id: string) =>
	m.db
		.select()
		.from(m.schema.derivatives)
		.where(eq(m.schema.derivatives.photoId, id))
		.all()
		.map((d) => m.storage.derivativePath(d.storageKey));

async function processed(id: string) {
	m.worker.schedule();
	await vi.waitFor(() => expect(status(id)).toBe('ready'), { timeout: 10_000 });
}

describe('the worker', () => {
	it('makes renditions again when they have been deleted', async () => {
		await add('gone');
		await add('kept');
		await processed('gone');
		await processed('kept');
		expect(await m.worker.requeueMissing()).toBe(0);

		// What the documentation says may be done at any time.
		await m.storage.deleteDerivatives('gone');
		expect(await m.worker.requeueMissing()).toBe(1);
		expect(status('kept')).toBe('ready');

		await processed('gone');
		for (const file of files('gone')) expect(await m.storage.exists(file)).toBe(true);
	});

	it('leaves a photograph alone when its original is missing too', async () => {
		await add('p1');
		await processed('p1');
		rmSync(join(dir, 'originals'), { recursive: true });
		await m.storage.deleteDerivatives('p1');

		expect(await m.worker.requeueMissing()).toBe(0);
		expect(status('p1')).toBe('ready');
	});

	it('adds the full width to a photograph made before there was one', async () => {
		await add('older', 'pending', 900);
		await processed('older');
		const widths = () =>
			m.db
				.select()
				.from(m.schema.derivatives)
				.where(eq(m.schema.derivatives.photoId, 'older'))
				.all()
				.filter((d) => d.format === 'webp')
				.map((d) => d.width)
				.sort((a, b) => a - b);
		expect(widths()).toEqual([320, 640, 900]);
		expect(await m.worker.addFullWidths()).toBe(0);

		m.db.delete(m.schema.derivatives).where(eq(m.schema.derivatives.width, 900)).run();
		expect(await m.worker.addFullWidths()).toBe(1);
		// Shown all along, and not queued to be made again.
		expect(status('older')).toBe('ready');
		expect(widths()).toEqual([320, 640, 900]);
		for (const file of files('older')) expect(await m.storage.exists(file)).toBe(true);
	});

	it('puts a watermark on what is already shown, and takes it off again', async () => {
		await add('p1', 'pending', 900);
		await add('p2', 'pending', 900);
		await processed('p1');
		await processed('p2');
		const plain = files('p1');
		const pixel = async (width: number) => {
			const file = files('p1').find((f) => new RegExp(`/${width}(-\\w+)?\\.webp$`).test(f))!;
			// The middle, where the mark is.
			const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({
				resolveWithObject: true
			});
			return data[(Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 3];
		};
		const before = await pixel(900);

		const mark = {
			userId: 'u1',
			image: await sharp({
				create: { width: 80, height: 40, channels: 4, background: '#fff' }
			})
				.png()
				.toBuffer(),
			position: 'centre' as const,
			size: 40,
			opacity: 100,
			version: 'aaaaaaaa'
		};
		m.db.insert(m.schema.watermarks).values(mark).run();
		// Not one collection has asked for it.
		expect(m.worker.markingLeft({ ownerId: 'u1' })).toBe(0);

		m.db.update(m.schema.collections).set({ watermark: true }).run();
		expect(m.worker.markingLeft({ collectionId: 'c1' })).toBe(2);
		// Not while it is in the trash.
		m.store.moveToTrash('c1', ['p2']);
		m.worker.schedule();
		// On show throughout.
		expect(status('p1')).toBe('ready');
		const done = () =>
			vi.waitFor(
				async () => {
					expect(m.worker.markingLeft({ ownerId: 'u1' })).toBe(0);
					expect(status('p1')).toBe('ready');
				},
				{ timeout: 10_000 }
			);
		await done();

		expect(await pixel(900)).toBeGreaterThan(before + 100);
		// Too small for one to be more than a smudge.
		expect(Math.abs((await pixel(320)) - before)).toBeLessThan(10);
		// The ones without it are not left lying about.
		await vi.waitFor(async () => {
			for (const file of plain) expect(await m.storage.exists(file)).toBe(false);
		});
		for (const file of files('p1')) expect(await m.storage.exists(file)).toBe(true);
		expect(await m.worker.addFullWidths()).toBe(0);

		m.trash.restorePhoto('u1', 'p2');
		expect(m.worker.markingLeft({ ownerId: 'u1' })).toBe(1);
		await done();
		expect(files('p2').every((f) => f.includes('-aaaaaaaa.'))).toBe(true);

		m.db.delete(m.schema.watermarks).run();
		m.worker.schedule();
		await done();
		expect(files('p1').sort()).toEqual(plain.sort());
		expect(await pixel(900)).toBe(before);
	});

	it('finds out how large a photograph is when it has to be made again to be downloaded', async () => {
		const size = () => {
			const { downloadBytes, downloadAs } = m.db.select().from(m.schema.photos).get()!;
			return { downloadBytes, downloadAs };
		};
		const set = (values: Partial<typeof m.schema.collections.$inferInsert>) => {
			m.db.update(m.schema.collections).set(values).run();
			m.worker.schedule();
		};
		await add('p1');
		await processed('p1');
		set({ stripExifOnDownload: true });
		// Nobody can download it.
		expect(m.store.listToMeasure()).toEqual([]);

		set({ downloadsEnabled: true });
		expect(m.store.listToMeasure()).toEqual(['p1']);
		await vi.waitFor(() => expect(m.store.listToMeasure()).toEqual([]), { timeout: 10_000 });
		const plain = size();
		expect(plain).toEqual({ downloadBytes: expect.any(Number), downloadAs: '' });

		const image = await sharp({
			create: { width: 200, height: 100, channels: 4, background: 'red' }
		})
			.png()
			.toBuffer();
		const mark = { image, position: 'centre', size: 50, opacity: 100, version: 'v1' } as const;
		m.db
			.insert(m.schema.watermarks)
			.values({ userId: 'u1', text: '', ...mark })
			.run();
		set({ watermark: true });
		await vi.waitFor(() => expect(size().downloadAs).toBe('v1'), { timeout: 10_000 });
		expect(size().downloadBytes).not.toBe(plain.downloadBytes);
		expect(m.store.listToMeasure()).toEqual([]);
	});

	it('gives up on a watermark when the original has gone', async () => {
		await add('p1');
		await processed('p1');
		rmSync(join(dir, 'originals'), { recursive: true });

		m.db.update(m.schema.photos).set({ mark: 'aaaaaaaa' }).run();
		const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
		m.worker.schedule();
		await vi.waitFor(() => expect(m.worker.markingLeft({ ownerId: 'u1' })).toBe(0));
		quiet.mockRestore();
		// Still shown, as it was.
		expect(status('p1')).toBe('ready');
	});

	it('picks up a photograph restored before it was processed', async () => {
		await add('p1', 'processing');
		m.store.moveToTrash('c1', ['p1']);

		// The server restarted while it was in the trash.
		m.worker.requeueInterrupted();
		expect(m.trash.restorePhoto('u1', 'p1')).toBe(true);

		await vi.waitFor(() => expect(status('p1')).toBe('ready'), { timeout: 10_000 });
	});

	it('leaves no files behind for a photograph purged while it was encoding', async () => {
		await add('p1');
		m.worker.schedule();
		await vi.waitFor(() => expect(status('p1')).toBe('processing'), { interval: 1 });

		m.store.moveToTrash('c1', ['p1']);
		await m.trash.purgePhoto('u1', 'p1');

		// Something else through the queue, so the first is known to have finished.
		await add('p2');
		await processed('p2');
		await vi.waitFor(async () => {
			expect(await m.storage.exists(join(dir, 'derivatives', 'p1', 'p1'))).toBe(false);
		});
	});
});

describe('videos', () => {
	const film = (size = '640x360', seconds = 2) => {
		const path = join(dir, 'film.mp4');
		execFileSync('ffmpeg', [
			...['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=s=${size}:r=10:d=${seconds}`],
			...['-pix_fmt', 'yuv420p', path]
		]);
		return readFileSync(path);
	};
	const row = (id: string) =>
		m.db.select().from(m.schema.photos).where(eq(m.schema.photos.id, id)).get()!;

	it.skipIf(noFfmpeg)('come out as a film and a poster', async () => {
		await add('v1', 'pending', 0, film());
		m.worker.schedule();
		await expect.poll(() => status('v1'), { timeout: 20_000 }).toBe('ready');

		const made = row('v1');
		expect(made).toMatchObject({ width: 640, height: 360, duration: 2 });
		expect(await m.storage.exists(m.storage.derivativePath(made.videoKey!))).toBe(true);

		// The film is as disposable as the renditions are, and made again as they are.
		rmSync(m.storage.derivativePath(made.videoKey!));
		expect(await m.worker.requeueMissing()).toBe(1);
	});

	const set = (values: Partial<typeof m.schema.collections.$inferInsert>) => {
		m.db.update(m.schema.collections).set(values).run();
		m.worker.schedule();
	};
	const copy = (id: string) => {
		const { copyKey } = row(id);
		return copyKey && m.storage.derivativePath(copyKey);
	};
	const watermark = async () => {
		const image = await sharp({
			create: { width: 40, height: 20, channels: 4, background: '#fff' }
		})
			.png()
			.toBuffer();
		m.db
			.insert(m.schema.watermarks)
			.values({ userId: 'u1', image, position: 'centre', size: 30, opacity: 80, version: 'v1' })
			.run();
	};

	it.skipIf(noFfmpeg)(
		'have a full-size copy where visitors may not have the original',
		async () => {
			await add('v3', 'pending', 0, film('2560x1440'));
			m.worker.schedule();
			await expect.poll(() => status('v3'), { timeout: 30_000 }).toBe('ready');
			expect(m.store.listCopiesToMake()).toEqual([]);

			// Without its metadata: a file of its own, and the same picture.
			set({ downloadsEnabled: true, stripExifOnDownload: true });
			await expect.poll(() => copy('v3'), { timeout: 30_000 }).toMatch(/copy\.mp4$/);
			const bare = copy('v3')!;
			expect(await m.video.probe(bare)).toMatchObject({ width: 2560, height: 1440 });

			await watermark();
			set({ watermark: true });
			await expect.poll(() => copy('v3'), { timeout: 60_000 }).toMatch(/copy-v1\.mp4$/);
			expect(await m.storage.exists(bare)).toBe(false);
			const marked = copy('v3')!;
			expect(await m.video.probe(marked)).toMatchObject({
				width: 2560,
				height: 1440,
				codec: 'h264'
			});
			expect(row('v3').copyTries).toBe(0);

			// As disposable as the rest, but not worth taking the video off the page for.
			rmSync(marked);
			expect(await m.worker.requeueMissing()).toBe(0);
			expect(m.store.listCopiesToMake()).toEqual(['v3']);
			m.worker.schedule();
			await expect.poll(() => copy('v3'), { timeout: 60_000 }).toBe(marked);

			// Nobody can download it any more.
			set({ downloadsEnabled: false });
			await expect.poll(() => copy('v3')).toBeNull();
			await expect.poll(() => m.storage.exists(marked)).toBe(false);
		}
	);

	it.skipIf(noFfmpeg)('that are new do not wait for the copy of another', async () => {
		await watermark();
		set({ watermark: true, zipEnabled: true });
		await add('long', 'pending', 0, film('1920x1080', 20));
		m.worker.schedule();
		await expect.poll(() => row('long').copyTries, { timeout: 60_000 }).toBe(1);

		await add('new', 'pending', 0, film('320x180', 1));
		m.worker.schedule();
		await expect.poll(() => status('new'), { timeout: 30_000 }).toBe('ready');
		expect(copy('long')).toBeNull();

		await expect.poll(() => copy('long'), { timeout: 60_000 }).toMatch(/copy-v1/);
		await expect.poll(() => copy('new'), { timeout: 30_000 }).toMatch(/copy-v1/);
	});

	it('get no more copies after a few that failed', async () => {
		await watermark();
		await add('bad', 'ready', 0, Buffer.from('not a film'));
		m.db.update(m.schema.photos).set({ mark: 'v1' }).run();
		set({ watermark: true, downloadsEnabled: true });
		await expect.poll(() => row('bad').copyTries, { timeout: 20_000 }).toBe(3);
		expect(m.store.listCopiesToMake()).toEqual([]);

		set({ downloadsEnabled: false });
		await expect.poll(() => row('bad').copyTries).toBe(0);
	});

	it('are given up on when the server has stopped on one twice', async () => {
		await add('v2', 'processing', 0, Buffer.from('a film'));
		await add('p2', 'processing');
		expect(m.worker.requeueInterrupted()).toBe(2);
		expect([status('v2'), status('p2')]).toEqual(['pending', 'pending']);

		m.db.update(m.schema.photos).set({ status: 'processing' }).run();
		expect(m.worker.requeueInterrupted()).toBe(1);
		expect(row('v2')).toMatchObject({ status: 'failed', error: expect.stringMatching(/twice/) });
		expect(status('p2')).toBe('pending');
	});
});
