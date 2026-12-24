/**
 * Who may do what.
 *
 * Each one may do everything the one after it may. An editor can do nothing that
 * cannot be undone: what they discard waits in the trash for somebody else.
 */
export const ROLES = ['owner', 'admin', 'editor'] as const;
export type Role = (typeof ROLES)[number];

/** The owner is whoever set the gallery up, and there is one. */
export type InvitedRole = Exclude<Role, 'owner'>;

export const INVITED_ROLES: { id: InvitedRole; label: string; may: string }[] = [
	{
		id: 'editor',
		label: 'Editor',
		may: 'Collections and photographs: add, arrange, change, and move to the trash.'
	},
	{
		id: 'admin',
		label: 'Admin',
		may: 'The same, and the profile, the site settings, updates, and deleting for good.'
	}
];

export const roleLabel = (role: Role) => INVITED_ROLES.find((r) => r.id === role)?.label ?? 'Owner';

/** Whether somebody with this role may do what it takes `needed` to do. */
export const atLeast = (role: Role, needed: Role) => ROLES.indexOf(role) <= ROLES.indexOf(needed);
