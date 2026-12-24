/**
 * Whether the gallery can be reached at the moment.
 *
 * `navigator.onLine` does not know. It reports whether there is a network, not
 * whether this server is at the other end of it, and a gallery that is being
 * restarted, or sits behind a tunnel that dropped, is as gone as a pulled cable.
 *
 * A different address every time, because a CDN in front may hold a copy of
 * this one and go on answering for a server that is not there.
 */
export async function reachable(): Promise<boolean> {
	try {
		const answer = await fetch(`/robots.txt?${Date.now()}`, {
			method: 'HEAD',
			cache: 'no-store',
			signal: AbortSignal.timeout(10_000)
		});
		return answer.ok;
	} catch {
		return false;
	}
}
