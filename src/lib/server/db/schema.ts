import {
	sqliteTable,
	blob,
	text,
	integer,
	index,
	uniqueIndex,
	real
} from 'drizzle-orm/sqlite-core';
import { relations, sql } from 'drizzle-orm';
import type { MarkPosition } from '../../watermark';
import type { InvitedRole, Role } from '../../roles';

/**
 * Timestamps are stored as INTEGER epoch-milliseconds. SQLite has no native
 * date type, and storing numbers keeps ordering, comparison and indexing exact.
 */
const createdAt = () =>
	integer('created_at', { mode: 'timestamp_ms' })
		.notNull()
		.default(sql`(unixepoch() * 1000)`);

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

export const users = sqliteTable(
	'users',
	{
		id: text('id').primaryKey(),
		email: text('email').notNull().unique(),
		passwordHash: text('password_hash').notNull(),
		/**
		 * Set when the account is seeded from ADMIN_PASSWORD on first boot. While
		 * true the admin UI forces a password change, so a deployment that never
		 * rotated the bootstrap credential can't sit exposed indefinitely.
		 */
		mustChangePassword: integer('must_change_password', { mode: 'boolean' })
			.notNull()
			.default(false),
		/**
		 * Everything in the gallery belongs to the one owner, whoever put it there.
		 * The others work on it with them. See `$lib/roles`.
		 */
		role: text('role').$type<Role>().notNull().default('editor'),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('users_one_owner_idx')
			.on(t.role)
			.where(sql`${t.role} = 'owner'`)
	]
);

/** Accounts that nobody has made yet. */
export const invites = sqliteTable('invites', {
	/** The SHA-256 of what is in the link, for the same reason as a session's. */
	id: text('id').primaryKey(),
	role: text('role').$type<InvitedRole>().notNull(),
	expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
	createdAt: createdAt()
});

export const sessions = sqliteTable(
	'sessions',
	{
		/**
		 * The SHA-256 of the session token, never the token itself. A leaked
		 * database therefore yields no usable sessions.
		 */
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull()
	},
	(t) => [index('sessions_user_idx').on(t.userId)]
);

// ---------------------------------------------------------------------------
// Artist profile
// ---------------------------------------------------------------------------

/**
 * One row per user. Split from `users` so that public page rendering never
 * touches the table holding password hashes.
 */
/** How the artist page orders collections. See `profiles.collectionOrder`. */
export const COLLECTION_ORDERS = ['date', 'custom'] as const;
export type CollectionOrder = (typeof COLLECTION_ORDERS)[number];

export const profiles = sqliteTable('profiles', {
	userId: text('user_id')
		.primaryKey()
		.references(() => users.id, { onDelete: 'cascade' }),
	displayName: text('display_name').notNull().default(''),
	/** Short "about me" shown at the top of the artist page. */
	bio: text('bio').notNull().default(''),
	avatarPhotoId: text('avatar_photo_id'),
	/** `[{ label, url }]` — ordered, so the artist controls link order. */
	socialLinks: text('social_links', { mode: 'json' })
		.$type<{ label: string; url: string }[]>()
		.notNull()
		.default([]),
	accentColor: text('accent_color').notNull().default('#1c1917'),

	/** Id from `$lib/licences`, shown in the footer. */
	licence: text('licence').notNull().default('all-rights-reserved'),
	/** A short line in the footer — a print enquiry address, a studio note. */
	footerNote: text('footer_note').notNull().default(''),
	/** `[{ label, url }]`, ordered, shown beside the legal links. */
	footerLinks: text('footer_links', { mode: 'json' })
		.$type<{ label: string; url: string }[]>()
		.notNull()
		.default([]),

	/**
	 * How the artist page orders collections.
	 *
	 * `date` sorts by `collections.datedAt`, newest first — the right default for
	 * a body of work that accumulates, since a new series belongs at the top
	 * without anyone having to arrange anything. `custom` uses `sortKey`.
	 */
	collectionOrder: text('collection_order').$type<CollectionOrder>().notNull().default('date'),

	/**
	 * The motion customiser's values, as overrides of the shipped defaults.
	 *
	 * Sparse on purpose — only what the operator changed — so a default improved
	 * in a later release still reaches every value they never touched. Read it
	 * through `resolveMotion`, which fills the gaps and survives keys that a newer
	 * or older version no longer knows.
	 */
	motion: text('motion', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({})
});

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

export type Visibility = 'public' | 'unlisted' | 'private';

/** EXIF fields the artist may expose. Anything absent is never sent to a client. */
export const METADATA_FIELDS = [
	'camera',
	'lens',
	'focalLength',
	'aperture',
	'shutterSpeed',
	'iso',
	'takenAt',
	'location'
] as const;
export type MetadataField = (typeof METADATA_FIELDS)[number];

export const collections = sqliteTable(
	'collections',
	{
		id: text('id').primaryKey(),
		/**
		 * Present from day one so adding multi-artist support later is a routing
		 * change rather than a data migration.
		 */
		ownerId: text('owner_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		slug: text('slug').notNull(),
		title: text('title').notNull(),
		description: text('description').notNull().default(''),

		visibility: text('visibility').$type<Visibility>().notNull().default('private'),
		/**
		 * Optional argon2 hash for a shareable client gallery. Independent of
		 * `visibility`: an unlisted collection can also carry a password.
		 */
		passwordHash: text('password_hash'),

		coverPhotoId: text('cover_photo_id'),

		/**
		 * Fractional ordering key. Reordering rewrites one row instead of
		 * renumbering the whole collection. See `lib/server/sort-key.ts`.
		 */
		sortKey: text('sort_key').notNull(),

		downloadsEnabled: integer('downloads_enabled', { mode: 'boolean' }).notNull().default(false),
		zipEnabled: integer('zip_enabled', { mode: 'boolean' }).notNull().default(false),
		/** Re-encode downloads to drop EXIF (notably GPS) from originals. */
		stripExifOnDownload: integer('strip_exif_on_download', { mode: 'boolean' })
			.notNull()
			.default(false),

		/** Put the owner's watermark on what visitors are served. See `watermarks`. */
		watermark: integer('watermark', { mode: 'boolean' }).notNull().default(false),

		/** Allow-list of EXIF fields rendered publicly. */
		metadataFields: text('metadata_fields', { mode: 'json' })
			.$type<MetadataField[]>()
			.notNull()
			.default([]),

		/**
		 * The date the artist ascribes to the work, not the date the row was made.
		 *
		 * A collection is usually uploaded long after it was shot, so `createdAt`
		 * is the wrong thing to order a body of work by. This is editable, and it
		 * drives the default gallery order.
		 *
		 * Nullable deliberately: SQLite cannot `ADD COLUMN` with a non-constant
		 * default, and null already carries the meaning "never set, fall back to
		 * `createdAt`" — which the ordering expresses with `coalesce`.
		 */
		datedAt: integer('dated_at', { mode: 'timestamp_ms' }),

		publishedAt: integer('published_at', { mode: 'timestamp_ms' }),

		/**
		 * Set when the collection is moved to the trash; null means it is live.
		 *
		 * Nothing outside `lib/server/collections.ts` may query this table, so that
		 * every read carries the `is null` check. A read path that forgets it does
		 * not merely show a stale row — it serves a collection the artist believes
		 * they have deleted, at a URL they may already have given to a client.
		 */
		deletedAt: integer('deleted_at', { mode: 'timestamp_ms' }),

		createdAt: createdAt(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.notNull()
			.default(sql`(unixepoch() * 1000)`)
	},
	(t) => [
		// Slugs are unique per owner rather than globally, so introducing a second
		// artist later can't collide with the first one's slugs.
		uniqueIndex('collections_owner_slug_idx').on(t.ownerId, t.slug),
		index('collections_visibility_idx').on(t.visibility),
		index('collections_sort_idx').on(t.ownerId, t.sortKey),
		index('collections_dated_idx').on(t.ownerId, t.datedAt),
		// Every read filters on this, and the trash view sorts by it.
		index('collections_deleted_idx').on(t.ownerId, t.deletedAt)
	]
);

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------

export type PhotoStatus = 'pending' | 'processing' | 'ready' | 'failed';

/** Normalised EXIF. Extraction happens once at upload; this is the stored shape. */
export type PhotoExif = Partial<{
	camera: string;
	lens: string;
	focalLength: string;
	aperture: string;
	shutterSpeed: string;
	iso: number;
	takenAt: string;
	location: { lat: number; lon: number };
}>;

export const photos = sqliteTable(
	'photos',
	{
		id: text('id').primaryKey(),
		collectionId: text('collection_id')
			.notNull()
			.references(() => collections.id, { onDelete: 'cascade' }),

		/** Content-addressed path of the untouched upload. */
		storageKey: text('storage_key').notNull(),
		originalName: text('original_name').notNull(),
		contentType: text('content_type').notNull(),
		bytes: integer('bytes').notNull(),
		width: integer('width').notNull().default(0),
		height: integer('height').notNull().default(0),

		/**
		 * A video is a photograph with a film behind it: its poster goes through
		 * everything a photograph does, and is all the grid, the stacks and the link
		 * previews ever need to know about.
		 */
		kind: text('kind').$type<'photo' | 'video'>().notNull().default('photo'),
		/** In seconds. Videos only, as is the next one. */
		duration: real('duration'),
		/** The film as it is served: H.264, whatever was uploaded. Null until it is made. */
		videoKey: text('video_key'),
		/**
		 * The video at its full size, for visitors to download where they may not have
		 * the original as it is. Null when they may, and until it is made.
		 */
		copyKey: text('copy_key'),
		/** How often making that was begun, so that it is not begun for ever. */
		copyTries: integer('copy_tries').notNull().default(0),
		/**
		 * How large a photograph is once it has been made again for visitors to
		 * download, and with which watermark that was: a version, or empty for none.
		 * Making it differently means forgetting these.
		 */
		downloadBytes: integer('download_bytes'),
		downloadAs: text('download_as'),

		/** ThumbHash bytes, base64. ~25 bytes: inlined, so placeholders cost no request. */
		thumbhash: text('thumbhash'),
		dominantColor: text('dominant_color'),

		/**
		 * CRC-32 of the original, computed once during ingest. Storing it lets the
		 * ZIP endpoint emit STORE-mode entries with a known checksum, which is what
		 * makes an exact Content-Length (and therefore a real progress bar)
		 * possible without buffering the archive.
		 */
		crc32: integer('crc32'),

		/** Full extracted EXIF. Projected through the allow-list before it leaves the server. */
		exif: text('exif', { mode: 'json' }).$type<PhotoExif>(),

		/**
		 * The version of the watermark its renditions carry, or null for none.
		 *
		 * Compared with what the collection asks for now to find the photographs that
		 * have to be made again, and part of the address of every rendition, so that a
		 * copy cached before the change is never shown after it.
		 */
		mark: text('mark'),

		caption: text('caption').notNull().default(''),
		altText: text('alt_text').notNull().default(''),

		sortKey: text('sort_key').notNull(),

		/**
		 * Set when the photograph is moved to the trash; null means it is live.
		 *
		 * Same rule as `collections.deleted_at`, for the same reason: nothing in
		 * this gallery is destroyed by a single click. See `photo-store.ts` for
		 * how reads are kept honest.
		 */
		deletedAt: integer('deleted_at', { mode: 'timestamp_ms' }),

		status: text('status').$type<PhotoStatus>().notNull().default('pending'),
		/** Populated when `status = 'failed'` so the admin UI can show a reason. */
		error: text('error'),

		createdAt: createdAt()
	},
	(t) => [
		index('photos_collection_sort_idx').on(t.collectionId, t.sortKey),
		// Every read filters on this, and the trash lists by it.
		index('photos_deleted_idx').on(t.deletedAt),
		// Drives the boot-time requeue of work interrupted by a restart.
		index('photos_status_idx').on(t.status)
	]
);

/**
 * Generated renditions. Kept in their own table (rather than a JSON blob on
 * `photos`) so a format can be added or re-encoded without rewriting photo rows,
 * and so serving a given width is a single indexed lookup.
 */
export const derivatives = sqliteTable(
	'derivatives',
	{
		id: text('id').primaryKey(),
		photoId: text('photo_id')
			.notNull()
			.references(() => photos.id, { onDelete: 'cascade' }),
		width: integer('width').notNull(),
		height: integer('height').notNull(),
		format: text('format').$type<'avif' | 'webp' | 'jpeg'>().notNull(),
		storageKey: text('storage_key').notNull(),
		bytes: integer('bytes').notNull()
	},
	(t) => [uniqueIndex('derivatives_photo_width_format_idx').on(t.photoId, t.width, t.format)]
);

// ---------------------------------------------------------------------------
// Watermark
// ---------------------------------------------------------------------------

/**
 * The mark an artist puts on their photographs, one per artist.
 *
 * Always a picture, whether it began as a logo or as words. The browser draws the
 * words, because it has every typeface and script the artist can type in, and a
 * server in a container usually has no fonts at all. The words are kept so that
 * they can be edited.
 *
 * In the database rather than a file: it is small, there is one, and it is then
 * in every backup of the thing that refers to it.
 */
export const watermarks = sqliteTable('watermarks', {
	userId: text('user_id')
		.primaryKey()
		.references(() => users.id, { onDelete: 'cascade' }),
	/** Empty when it was made from a picture. */
	text: text('text').notNull().default(''),
	/** PNG with transparency. */
	image: blob('image', { mode: 'buffer' }).notNull(),
	position: text('position').$type<MarkPosition>().notNull(),
	/** Width as a percentage of the photograph. */
	size: integer('size').notNull(),
	/** Percent. */
	opacity: integer('opacity').notNull(),
	/** A short hash of all of the above. */
	version: text('version').notNull()
});

export type Watermark = typeof watermarks.$inferSelect;

// ---------------------------------------------------------------------------
// Legal / informational pages
// ---------------------------------------------------------------------------

export const LEGAL_SLUGS = ['terms', 'privacy'] as const;
export type LegalSlug = (typeof LEGAL_SLUGS)[number];

/**
 * Operator-authored pages linked from the footer.
 *
 * Stored per install rather than shipped as fixed text: what a privacy policy
 * has to say depends entirely on who is running the gallery, where they are,
 * and what they actually collect. Shipping one would be wrong for almost every
 * operator, and worse, would look authoritative.
 *
 * A page with empty content is treated as absent — the footer doesn't link it
 * and the route 404s — so an install can never publish boilerplate its operator
 * hasn't read and agreed to.
 */
export const legalPages = sqliteTable('legal_pages', {
	slug: text('slug').$type<LegalSlug>().primaryKey(),
	title: text('title').notNull(),
	content: text('content').notNull().default(''),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
		.notNull()
		.default(sql`(unixepoch() * 1000)`)
});

export type LegalPage = typeof legalPages.$inferSelect;

// ---------------------------------------------------------------------------
// Relations
// ---------------------------------------------------------------------------

export const usersRelations = relations(users, ({ one, many }) => ({
	profile: one(profiles, { fields: [users.id], references: [profiles.userId] }),
	collections: many(collections)
}));

export const collectionsRelations = relations(collections, ({ one, many }) => ({
	owner: one(users, { fields: [collections.ownerId], references: [users.id] }),
	photos: many(photos)
}));

export const photosRelations = relations(photos, ({ one, many }) => ({
	collection: one(collections, {
		fields: [photos.collectionId],
		references: [collections.id]
	}),
	derivatives: many(derivatives)
}));

export const derivativesRelations = relations(derivatives, ({ one }) => ({
	photo: one(photos, { fields: [derivatives.photoId], references: [photos.id] })
}));

export type User = typeof users.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type Profile = typeof profiles.$inferSelect;
export type Collection = typeof collections.$inferSelect;
export type Photo = typeof photos.$inferSelect;
export type Derivative = typeof derivatives.$inferSelect;
