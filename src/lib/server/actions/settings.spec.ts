import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDb } from '../db/index';
import { users, collections, type User } from '../db/schema';
import { verifyPassword } from '../auth';
import { findOwnedById } from '../collections';
import { saveSettings } from './collection';

let dir: string;
let db: ReturnType<typeof createDb>['db'];

const user = { id: 'u1' } as User;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'vitrine-settings-'));
	db = createDb(join(dir, 'test.db')).db;
	db.insert(users).values({ id: 'u1', email: 'a@b.c', passwordHash: 'x' }).run();
	db.insert(collections)
		.values([
			{ id: 'c1', ownerId: 'u1', slug: 'sierra', title: 'Sierra', sortKey: 'a' },
			{ id: 'c2', ownerId: 'u1', slug: 'coast', title: 'Coast', sortKey: 'b' }
		])
		.run();
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const save = (fields: Record<string, string>, id = 'c1') => {
	const data = new FormData();
	for (const [name, value] of Object.entries({ title: 'Sierra', slug: 'sierra', ...fields })) {
		data.append(name, value);
	}
	return saveSettings(user, id, data, db);
};
const stored = () => findOwnedById('u1', 'c1', db)!;

describe('saving a collection’s settings', () => {
	it('keeps the share password until it is changed or removed', async () => {
		await save({ password: 'sharepass' });
		expect(await verifyPassword(stored().passwordHash!, 'sharepass')).toBe(true);

		// It cannot be shown back, so the field comes in empty every other time.
		await save({ password: '', description: 'Late light.' });
		expect(stored().passwordHash).not.toBeNull();

		await save({ password: '', clearPassword: 'on' });
		expect(stored().passwordHash).toBeNull();
	});

	it('refuses what cannot be saved, and then saves none of it', async () => {
		const refused = [
			save({ title: ' ' }),
			save({ slug: 'coast' }),
			save({ slug: 'login', description: 'x' }),
			save({ visibility: 'everyone' }),
			save({ password: 'short' }),
			save({ datedAt: '2026-13-45' })
		];
		for (const attempt of refused) await expect(attempt).rejects.toThrow();
		expect(stored()).toMatchObject({ title: 'Sierra', slug: 'sierra', description: '' });
	});

	it('is not open to anybody else', async () => {
		const data = new FormData();
		data.append('title', 'Mine now');
		await expect(saveSettings({ id: 'u2' } as User, 'c1', data, db)).rejects.toThrow(
			/no longer exists/
		);
	});

	it('remembers when the work was first shown', async () => {
		await save({ visibility: 'public' });
		const first = stored().publishedAt;
		expect(first).toBeInstanceOf(Date);
		await save({ visibility: 'unlisted' });
		expect(stored().publishedAt).toEqual(first);
		await save({ visibility: 'private' });
		expect(stored().publishedAt).toBeNull();
	});

	it('takes a date, and gives it up again', async () => {
		await save({ datedAt: '2019-06-21' });
		expect(stored().datedAt).toEqual(new Date('2019-06-21T00:00:00Z'));
		await save({ datedAt: '' });
		expect(stored().datedAt).toBeNull();
	});
});
