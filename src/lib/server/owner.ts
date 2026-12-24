import { eq } from 'drizzle-orm';
import { db } from './db';
import { users, type User } from './db/schema';

/**
 * Whose gallery this is, or nobody on a fresh install.
 *
 * There is one, which the database sees to. Everything shown belongs to them, and
 * everyone else with an account works on it for them.
 */
export function galleryOwner(): User | undefined {
	return db.select().from(users).where(eq(users.role, 'owner')).get();
}
