/** "12 photographs", "1 video", or "12 photographs, 1 video". */
export function countOf(photographs: number, videos: number): string {
	const some = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
	if (videos === 0) return some(photographs, 'photograph');
	if (photographs === 0) return some(videos, 'video');
	return `${some(photographs, 'photograph')}, ${some(videos, 'video')}`;
}

/** How long it lasts, as a player writes it: "0:07", "12:30", "1:02:03". */
export function lasting(seconds: number): string {
	const all = Math.max(0, Math.round(seconds));
	const two = (n: number) => String(n).padStart(2, '0');
	const [h, m, s] = [Math.floor(all / 3600), Math.floor(all / 60) % 60, all % 60];
	return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}
