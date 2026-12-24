import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'vitrine-people-'));

let people: typeof import('./people');
let guards: typeof import('../guards');
let auth: typeof import('../auth');
let db: (typeof import('../db'))['db'];
let schema: typeof import('../db/schema');

beforeAll(async () => {
	process.env.DATA_DIR = dir;
	people = await import('./people');
	guards = await import('../guards');
	auth = await import('../auth');
	db = (await import('../db')).db;
	schema = await import('../db/schema');
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeEach(() => {
	db.delete(schema.users).run();
	db.delete(schema.invites).run();
	db.insert(schema.users)
		.values({ id: 'o', email: 'owner@b.c', passwordHash: 'x', role: 'owner' })
		.run();
});

const account = (id: string) =>
	db
		.select()
		.from(schema.users)
		.all()
		.find((u) => u.id === id)!;
const as = (id: string): App.Locals => ({ user: account(id), session: null });
const PASSWORD = 'long enough to use';

describe('an invitation', () => {
	it('makes one account, with the role it was for', async () => {
		const token = people.invite('admin');
		expect(people.findInvite(token)).toBe('admin');
		// What is stored is no use to somebody who reads the database.
		expect(JSON.stringify(people.listInvites())).not.toContain(token);

		const id = await people.accept(token, ' New@Person.nz ', PASSWORD);
		expect(account(id)).toMatchObject({ email: 'new@person.nz', role: 'admin' });
		expect(await auth.verifyPassword(account(id).passwordHash, PASSWORD)).toBe(true);

		await expect(people.accept(token, 'other@person.nz', PASSWORD)).rejects.toThrow(/no longer/);
	});

	it('is not used up by a mistake', async () => {
		const token = people.invite('editor');
		await expect(people.accept(token, 'owner@b.c', PASSWORD)).rejects.toThrow(/already/);
		await expect(people.accept(token, 'a@b.c', 'short')).rejects.toThrow(/12 characters/);
		await expect(people.accept(token, 'nobody', PASSWORD)).rejects.toThrow(/email/);
		expect(people.findInvite(token)).toBe('editor');
	});

	it('stops working when it is withdrawn or too old', () => {
		const withdrawn = people.invite('editor');
		people.withdrawInvite(people.listInvites()[0].id);
		expect(people.findInvite(withdrawn)).toBeNull();

		const old = people.invite('editor');
		db.update(schema.invites)
			.set({ expiresAt: new Date(Date.now() - 1) })
			.run();
		expect(people.findInvite(old)).toBeNull();
		expect(people.listInvites()).toEqual([]);
	});

	it('cannot be for a second owner', () => {
		expect(() => people.invite('owner')).toThrow(people.PeopleInputError);
	});
});

describe('what somebody may do', () => {
	beforeEach(() => {
		const others = (['admin', 'editor'] as const).map((role) => ({
			id: role,
			email: `${role}@b.c`,
			passwordHash: 'x',
			role
		}));
		db.insert(schema.users).values(others).run();
	});

	it('follows from their role, and is always done to the owner’s gallery', () => {
		for (const id of ['o', 'admin', 'editor']) {
			expect(guards.requireEditor(as(id)).id).toBe('o');
			expect(guards.requireAccount(as(id)).id).toBe(id);
		}
		expect(guards.requireAdmin(as('admin')).id).toBe('o');
		expect(guards.requireOwner(as('o')).id).toBe('o');

		const forbidden = expect.objectContaining({ status: 403 });
		expect(() => guards.requireAdmin(as('editor'))).toThrow(forbidden);
		expect(() => guards.requireApi(as('editor'), 'admin')).toThrow(forbidden);
		expect(() => guards.requireOwner(as('admin'))).toThrow(forbidden);
	});

	it('can be changed or taken away, except from the owner', () => {
		people.changeRole('editor', 'admin');
		expect(account('editor').role).toBe('admin');

		const token = auth.generateSessionToken();
		auth.createSession(token, 'editor');
		people.removePerson('editor');
		expect(auth.validateSessionToken(token).user).toBeNull();

		people.changeRole('o', 'editor');
		people.removePerson('o');
		expect(account('o').role).toBe('owner');
	});
});
