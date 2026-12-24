import { and, asc, eq, gt, lte, ne } from 'drizzle-orm';
import { db } from '../db';
import { invites, users } from '../db/schema';
import { hashPassword, hashToken, generateSessionToken } from '../auth';
import { INVITED_ROLES, ROLES, type InvitedRole, type Role } from '../../roles';

/**
 * The other people who work on a gallery.
 *
 * By invitation, which is a link that makes one account and then stops working.
 * That way nobody ever has to choose a password for somebody else, or send one,
 * and a gallery needs no email server to have a second person in it.
 *
 * Nothing belongs to them. Taking somebody's account away takes nothing out of the
 * gallery with it.
 */

export const INVITE_DAYS = 7;
export const MIN_PASSWORD = 12;

export class PeopleInputError extends Error {}

const invitedRole = (value: string): InvitedRole => {
	const role = INVITED_ROLES.find((r) => r.id === value);
	if (!role) throw new PeopleInputError('Choose what they may do.');
	return role.id;
};

export function listPeople(): { id: string; email: string; role: Role }[] {
	return db
		.select({ id: users.id, email: users.email, role: users.role })
		.from(users)
		.orderBy(asc(users.createdAt))
		.all()
		.sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role));
}

export function listInvites() {
	db.delete(invites).where(lte(invites.expiresAt, new Date())).run();
	return db.select().from(invites).orderBy(asc(invites.createdAt)).all();
}

/** Makes an invitation. What comes back goes in the link, and is not kept. */
export function invite(role: string): string {
	const token = generateSessionToken();
	db.insert(invites)
		.values({
			id: hashToken(token),
			role: invitedRole(role),
			expiresAt: new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000)
		})
		.run();
	return token;
}

export function withdrawInvite(id: string): void {
	db.delete(invites).where(eq(invites.id, id)).run();
}

const standing = (token: string) =>
	and(eq(invites.id, hashToken(token)), gt(invites.expiresAt, new Date()));

/** What an invitation is for, or null when it is used, withdrawn or too old. */
export function findInvite(token: string): InvitedRole | null {
	return db.select().from(invites).where(standing(token)).get()?.role ?? null;
}

/** Makes the account an invitation is for, and uses it up. Returns its id. */
export async function accept(token: string, email: string, password: string): Promise<string> {
	const address = email.toLowerCase().trim();
	if (!/^\S+@\S+$/.test(address)) throw new PeopleInputError('Enter your email address.');
	if (password.length < MIN_PASSWORD) {
		throw new PeopleInputError(`Use at least ${MIN_PASSWORD} characters for the password.`);
	}
	// Before the work of hashing, and again below: it can be used up meanwhile.
	if (!findInvite(token)) throw new PeopleInputError('This invitation is no longer valid.');
	const passwordHash = await hashPassword(password);

	return db.transaction((tx) => {
		if (tx.select().from(users).where(eq(users.email, address)).get()) {
			throw new PeopleInputError('There is an account with that email address already.');
		}
		const used = tx.delete(invites).where(standing(token)).returning().get();
		if (!used) throw new PeopleInputError('This invitation is no longer valid.');

		const id = crypto.randomUUID();
		tx.insert(users).values({ id, email: address, passwordHash, role: used.role }).run();
		return id;
	});
}

/** The owner is not one of these. Nobody could give the gallery back to them. */
const other = (id: string) => and(eq(users.id, id), ne(users.role, 'owner'));

/** From the next page they open, without having to sign in again. */
export function changeRole(id: string, role: string): void {
	db.update(users)
		.set({ role: invitedRole(role) })
		.where(other(id))
		.run();
}

/** Takes the account away, and with it every place it is signed in. */
export function removePerson(id: string): void {
	db.delete(users).where(other(id)).run();
}
