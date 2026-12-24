import { MAX_LINKS } from './links';

type Link = { label: string; url: string };

/**
 * The rows of a "label and address" list being edited, with a blank one to type
 * in.
 *
 * They were a bare `$derived([...stored, blank])`, which reads as though it can
 * be pushed to. It cannot: only `$state` makes an array's contents reactive, so
 * "Add link" and the remove buttons changed a list nothing was watching. The
 * rows are therefore state, made afresh inside a derived when the stored links
 * change.
 *
 * Compared by content, not identity. Every refresh of the page brings a new
 * array holding the same links, and starting over for that would throw away
 * whatever was half typed.
 */
export function linkRows(stored: () => Link[]) {
	const saved = $derived(JSON.stringify(stored()));

	const rows = $derived.by(() => {
		const links: Link[] = JSON.parse(saved);
		if (links.length < MAX_LINKS) links.push({ label: '', url: '' });
		const editable = $state(links);
		return editable;
	});

	return {
		get rows() {
			return rows;
		},
		get full() {
			return rows.length >= MAX_LINKS;
		},
		add() {
			if (rows.length < MAX_LINKS) rows.push({ label: '', url: '' });
		},
		remove(index: number) {
			rows.splice(index, 1);
			if (rows.length === 0) rows.push({ label: '', url: '' });
		}
	};
}
