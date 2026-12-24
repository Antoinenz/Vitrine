/**
 * Small pieces of HTTP that are easy to get subtly wrong at a call site.
 */

/**
 * A `Content-Disposition` that saves a download under the name it was uploaded
 * with.
 *
 * Header values are bytes, and `new Response` throws on any character above
 * U+00FF. That is not an exotic case: macOS puts a narrow no-break space before
 * "am" and "pm" in every screenshot's name, so those photographs could be
 * uploaded, shown, and never downloaded. So the plain `filename` is reduced to
 * ASCII, for clients that read nothing else, and the real name goes in
 * `filename*`, which every current browser prefers.
 */
export function attachment(name: string): string {
	// `toWellFormed`, because cutting to length can halve a surrogate pair and
	// `encodeURIComponent` throws on what is left.
	const full = name.slice(0, 200).toWellFormed();
	const ascii = full
		.normalize('NFKD')
		.replace(/[^\x20-\x7e]/g, '_')
		.replace(/["\\%]/g, '_');
	// The characters RFC 5987 reserves that `encodeURIComponent` leaves alone.
	const encoded = encodeURIComponent(full).replace(
		/['()*]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
	);

	return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * How long a picture or a film may be kept, by the browser and by whatever is in
 * between.
 *
 * A given address never changes what it answers with, so a browser can keep its
 * copy for ever, and a large grid does not ask again on every visit.
 *
 * A shared cache answers without asking us, so it may only hold what anyone may
 * see. Unlisted work is out, and so is a *public* collection with a share
 * password: visibility says it is listed, not that it is open. `s-maxage` keeps
 * even open work on a short lead there, because a photograph that is trashed or
 * made private has to stop being served, and a CDN only finds out when it asks
 * again. That costs one 304 an hour.
 *
 * `asked` is the watermark the address names and `mark` the one it has. They
 * differ for a page that was already open when that changed. Kept under that
 * address, the answer would be wrong for as long as the cache lasts.
 */
export function mediaCaching(
	collection: { visibility: string; passwordHash: string | null },
	mark: string | null,
	asked: string | null
): string {
	if ((asked ?? '') !== (mark ?? '')) return 'private, no-cache';
	return collection.visibility === 'public' && !collection.passwordHash
		? 'public, max-age=31536000, s-maxage=3600, immutable'
		: 'private, max-age=3600';
}

/**
 * The part of a file a `Range` header asks for, or null for all of it.
 *
 * `'outside'` when there is no such part. Several ranges in one request are
 * allowed for and never sent by a video player, and answering with the whole file
 * is a permitted answer to them.
 */
export function rangeOf(
	header: string | null,
	size: number
): { start: number; end: number } | null | 'outside' {
	const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
	if (!match || (!match[1] && !match[2])) return null;
	// With no beginning it is the last so many bytes.
	const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
	const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
	return start > end || start >= size ? 'outside' : { start, end };
}

/** The same name with another extension, for a file that has been re-encoded. */
export function withExtension(name: string, extension: string): string {
	return name.replace(/\.[^./\\]*$/, '') + extension;
}

/**
 * A `next` address, but only when it leads back into this site.
 *
 * Resolved the way a browser will resolve it, rather than by looking at how it
 * starts. Browsers read a backslash as a slash and drop tabs and newlines, so
 * `/\evil.example` begins like a local path and lands on another site. Checking
 * the prefix let that through and made the sign-in form an open redirect.
 */
export function localPath(next: string | null, origin: string): string | null {
	if (!next?.startsWith('/')) return null;

	let target: URL;
	try {
		target = new URL(next, origin);
	} catch {
		return null;
	}
	if (target.origin !== origin) return null;

	return target.pathname + target.search + target.hash;
}
