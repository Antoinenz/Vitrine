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
