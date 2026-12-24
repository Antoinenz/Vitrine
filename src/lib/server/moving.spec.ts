import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import sharp from 'sharp';

/**
 * Originals in a bucket, against something that answers like one: it checks what
 * arrives against its checksum, as the real ones do.
 */
const kept = new Map<string, Buffer>();
const asked: string[] = [];
/** What the bucket does wrong, for as long as a test wants it to. */
let fault: 'away' | 'short' | null = null;
let server: Server;

type Modules = {
	moving: typeof import('./moving');
	originals: typeof import('./originals');
	storage: typeof import('./storage');
	worker: typeof import('./images/worker');
	trash: typeof import('./actions/trash');
	db: (typeof import('./db'))['db'];
	schema: typeof import('./db/schema');
};
let m: Modules;

beforeAll(async () => {
	server = createServer((request, response) => {
		void (async () => {
			const path = decodeURIComponent(request.url!);
			const body = await buffer(request);
			asked.push(`${request.method} ${path}`);
			const answer = (status: number, sent?: Buffer | string, length?: number) => {
				response.writeHead(status, { 'content-length': length ?? sent?.length ?? 0 });
				response.end(sent);
			};
			if (fault === 'away') return answer(403, '<Error><Code>AccessDenied</Code></Error>');
			if (!/Credential=id\/\d+\/auto\/s3\//.test(request.headers.authorization ?? '')) {
				return answer(403);
			}

			if (request.method === 'PUT') {
				const sha = createHash('sha256').update(body).digest('base64');
				if (request.headers['x-amz-checksum-sha256'] !== sha) return answer(400);
				kept.set(path, fault === 'short' ? body.subarray(1) : body);
				return answer(200);
			}
			const file = kept.get(path);
			if (request.method === 'DELETE') {
				kept.delete(path);
				return answer(204);
			}
			if (!file) return answer(404);
			if (request.method === 'HEAD') return answer(200, undefined, file.length);
			answer(200, file);
		})();
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

	process.env.IMAGE_FORMATS = 'webp';
	process.env.S3_BUCKET = 'pictures';
	process.env.S3_ENDPOINT = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	process.env.S3_ACCESS_KEY_ID = 'id';
	process.env.S3_SECRET_ACCESS_KEY = 'secret';
	process.env.S3_PREFIX = 'my gallery/';
	m = {
		moving: await import('./moving'),
		originals: await import('./originals'),
		storage: await import('./storage'),
		worker: await import('./images/worker'),
		trash: await import('./actions/trash'),
		db: (await import('./db')).db,
		schema: await import('./db/schema')
	};
});

afterAll(() => void server.close());

beforeEach(() => {
	kept.clear();
	asked.length = 0;
	fault = null;
	rmSync(join(process.env.DATA_DIR!, 'originals'), { recursive: true, force: true });
	const { users, collections } = m.schema;
	m.db.delete(users).run();
	m.db.insert(users).values({ id: 'u1', email: 'a@b.c', passwordHash: 'x' }).run();
	m.db
		.insert(collections)
		.values({ id: 'c1', ownerId: 'u1', slug: 'c1', title: 'C1', sortKey: 'a0' })
		.run();
});

/** A photograph on the disk. One that has been processed before, unless told otherwise. */
async function add(id: string, status: 'pending' | 'ready' = 'ready') {
	const body = await sharp({
		create: { width: 600, height: 400, channels: 3, background: `#${id.repeat(3)}` }
	})
		.jpeg()
		.toBuffer();
	const { storageKey, bytes } = await m.storage.storeOriginal(Readable.from([body]), 'a.jpg');
	m.db
		.insert(m.schema.photos)
		.values({
			...{ id, collectionId: 'c1', storageKey, bytes, status, sortKey: 'a0' },
			...{ originalName: 'a.jpg', contentType: 'image/jpeg' },
			width: status === 'ready' ? 600 : 0
		})
		.run();
	return { body, key: storageKey, here: () => existsSync(m.storage.originalPath(storageKey)) };
}

const inBucket = (key: string) => kept.get(`/pictures/my gallery/${key}`);
const stopped = () =>
	vi.waitFor(async () => expect((await m.moving.whereOriginalsAre())!.moving).toBe(null), 10_000);
const where = async () => {
	const { here, away, problem } = (await m.moving.whereOriginalsAre())!;
	return { here, away, problem };
};

async function moveAll(direction: 'away' | 'back') {
	m.moving.moveOriginals(direction);
	await stopped();
}

describe('originals in a bucket', () => {
	it('go there when asked, and come back when asked', async () => {
		const photo = await add('1');
		expect(await where()).toEqual({ here: 1, away: 0, problem: null });

		await moveAll('away');
		expect(await where()).toEqual({ here: 0, away: 1, problem: null });
		expect(photo.here()).toBe(false);
		expect(inBucket(photo.key)).toEqual(photo.body);

		await moveAll('back');
		expect(await where()).toEqual({ here: 1, away: 0, problem: null });
		expect(readFileSync(m.storage.originalPath(photo.key))).toEqual(photo.body);
		// Emptying it is up to whoever owns it.
		expect(inBucket(photo.key)).toEqual(photo.body);
	});

	it('are read from wherever they are', async () => {
		const photo = await add('1');
		const read = async () => {
			const { size, body } = (await m.originals.openOriginal(photo.key))!;
			expect(size).toBe(photo.body.length);
			return buffer(body);
		};
		const lent = () => m.originals.withOriginal(photo.key, async (path) => readFileSync(path));

		expect([await read(), await lent()]).toEqual([photo.body, photo.body]);
		await moveAll('away');
		expect([await read(), await lent()]).toEqual([photo.body, photo.body]);
		// What was fetched to be lent out does not stay.
		expect(readdirSync(m.storage.TMP_DIR)).toEqual([]);

		kept.clear();
		expect(await m.originals.hasOriginal(photo.key)).toBe(false);
		expect(await m.originals.openOriginal(photo.key)).toBe(null);
	});

	it('stay when the bucket does not take them', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const photo = await add('1');

		fault = 'away';
		await moveAll('away');
		expect(await where()).toEqual({
			...{ here: 1, away: 0 },
			problem: 'The bucket refused: the key is wrong, or may not do this'
		});

		// Said yes, and kept something else.
		fault = 'short';
		await moveAll('away');
		expect((await where()).problem).toMatch(/did not keep the whole file/);
		expect(photo.here()).toBe(true);

		fault = null;
		await moveAll('away');
		expect(await where()).toEqual({ here: 0, away: 1, problem: null });
		log.mockRestore();
	});

	it('are not believed when they come back changed', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const photo = await add('1');
		await moveAll('away');

		const damaged = Buffer.from(photo.body);
		damaged[100] ^= 1;
		kept.set(`/pictures/my gallery/${photo.key}`, damaged);
		await moveAll('back');
		expect((await where()).problem).toMatch(/not the one it was given/);
		expect(photo.here()).toBe(false);
		log.mockRestore();
	});

	it('do not wait behind one that is lost', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const lost = await add('1');
		const others = [await add('2'), await add('3')];
		await moveAll('away');
		kept.delete(`/pictures/my gallery/${lost.key}`);

		await moveAll('back');
		expect(await where()).toEqual({
			...{ here: 2, away: 1 },
			problem: 'The bucket does not have this file'
		});
		expect(others.every((photo) => photo.here())).toBe(true);
		log.mockRestore();
	});

	it('are not taken away from whoever is reading them', async () => {
		const photo = await add('1');
		await m.originals.withOriginal(photo.key, async (path) => {
			m.moving.moveOriginals('away');
			await vi.waitFor(() => expect(inBucket(photo.key)).toBeDefined());
			await new Promise((resolve) => setTimeout(resolve, 100));
			expect(readFileSync(path)).toEqual(photo.body);
		});
		await stopped();
		expect(photo.here()).toBe(false);
	});

	it('go by themselves once a new photograph is ready', { timeout: 15_000 }, async () => {
		await moveAll('away');
		const old = await add('1');
		const fresh = await add('2', 'pending');
		m.worker.schedule();
		await vi.waitFor(() => expect(fresh.here()).toBe(false), 10_000);

		expect(inBucket(fresh.key)).toEqual(fresh.body);
		// Nobody has asked for the one that was here before.
		expect(old.here()).toBe(true);
	});

	it('are deleted from there with the photograph', async () => {
		const photo = await add('1');
		await moveAll('away');
		const { photos } = m.schema;
		m.db.update(photos).set({ deletedAt: new Date() }).run();
		await m.trash.purgePhoto('u1', '1');
		expect(inBucket(photo.key)).toBeUndefined();
	});
});
