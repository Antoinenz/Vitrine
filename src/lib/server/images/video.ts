import { spawn, spawnSync } from 'node:child_process';
import { constants, setPriority } from 'node:os';
import { dirname, join } from 'node:path';
import type { PhotoExif } from '../db/schema';
import { FFMPEG_PATH } from '../config';
import { overlays, type Mark } from './mark';
import sharp from 'sharp';

/**
 * Turning a video into something every browser can play.
 *
 * With ffmpeg, which is a program of its own and not one of ours: a gallery
 * without it is a gallery of photographs, and says so when a video turns up. What
 * phones record is mostly HEVC, which a good many browsers cannot play at all, so
 * serving the file as it came was never going to be enough.
 */

const FFPROBE_PATH = FFMPEG_PATH.includes('/') ? join(dirname(FFMPEG_PATH), 'ffprobe') : 'ffprobe';

let able: { videos: boolean; tonemaps: boolean } | null = null;

function abilities() {
	if (!able) {
		const filters = spawnSync(FFMPEG_PATH, ['-hide_banner', '-filters'], { encoding: 'utf8' });
		const probes = spawnSync(FFPROBE_PATH, ['-version']).status === 0;
		able = {
			videos: filters.status === 0 && probes,
			tonemaps: / zscale /.test(filters.stdout ?? '') && / tonemap /.test(filters.stdout ?? '')
		};
	}
	return able;
}

/** Whether this server can do anything with a video. Asked once. */
export function canProcessVideo(): boolean {
	return abilities().videos;
}

// ------------------------------------------------------------------- running

const children = new Set<ReturnType<typeof spawn>>();
// Not left behind, working on something nobody is waiting for.
process.once('exit', () => children.forEach((child) => child.kill('SIGKILL')));

function run(program: string, args: string[]): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe'] });
		children.add(child);
		try {
			// A film takes minutes of everything the machine has. The gallery itself
			// comes first.
			if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_LOW);
		} catch {
			// Already over, or not allowed. Either way it is only a courtesy.
		}

		const out: Buffer[] = [];
		let said = '';
		child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
		child.stderr.on('data', (chunk: Buffer) => (said = (said + chunk).slice(-2000)));
		child.once('error', (err) => {
			children.delete(child);
			reject(err);
		});
		child.once('close', (code, signal) => {
			children.delete(child);
			if (code === 0) return resolve(Buffer.concat(out));
			if (signal) return reject(new Error('The server ran out of memory for this video'));
			reject(new Error(said.trim().split('\n').at(-1) || `ffmpeg ended with ${code}`));
		});
	});
}

// ------------------------------------------------------------------- reading

interface Stream {
	codec_type?: string;
	codec_name?: string;
	pix_fmt?: string;
	width?: number;
	height?: number;
	sample_aspect_ratio?: string;
	color_transfer?: string;
	disposition?: { attached_pic?: number };
	side_data_list?: { rotation?: number }[];
}

export interface Probe {
	/** As seen, after turning it the right way up. */
	width: number;
	height: number;
	duration: number;
	codec: string;
	pixels: string;
	bitrate: number;
	/** Stored the right way up already, with square pixels. */
	plain: boolean;
	hdr: boolean;
	exif: PhotoExif;
}

export async function probe(path: string): Promise<Probe> {
	const out = await run(FFPROBE_PATH, [
		...['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format'],
		path
	]);
	const { streams = [], format = {} } = JSON.parse(out.toString()) as {
		streams?: Stream[];
		format?: { duration?: string; bit_rate?: string; tags?: Record<string, string> };
	};
	// A song with a cover has a picture too, and is not a film.
	const film = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
	if (!film?.width || !film.height) throw new Error('There is no picture in this file');

	const turned = film.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0;
	const [across, down] = (film.sample_aspect_ratio ?? '1:1').split(':').map(Number);
	const stretch = across > 0 && down > 0 ? across / down : 1;
	const wide = Math.round(film.width * stretch);
	const sideways = Math.abs(turned) % 180 === 90;

	return {
		width: sideways ? film.height : wide,
		height: sideways ? wide : film.height,
		duration: Number(format.duration) || 0,
		codec: film.codec_name ?? '',
		pixels: film.pix_fmt ?? '',
		bitrate: Number(format.bit_rate) || Infinity,
		plain: turned === 0 && stretch === 1,
		hdr: ['arib-std-b67', 'smpte2084'].includes(film.color_transfer ?? ''),
		exif: detailsFrom(format.tags ?? {})
	};
}

/** What a phone or a camera wrote about the recording, in the shape EXIF is kept in. */
export function detailsFrom(tags: Record<string, string>): PhotoExif {
	const exif: PhotoExif = {};
	const apple = (name: string) => tags[`com.apple.quicktime.${name}`]?.trim();

	const make = apple('make');
	const model = apple('model');
	if (model) exif.camera = make && !model.startsWith(make) ? `${make} ${model}` : model;

	// Apple writes the time on the phone's own clock, which is the one wanted (see
	// `asWritten` in exif.ts). The usual tag is in UTC and there is nothing to be
	// done about that. A camera that was never set says 1904 or 1970.
	const written = (apple('creationdate') ?? tags.creation_time ?? '').slice(0, 19);
	const taken = new Date(`${written}Z`);
	if (!Number.isNaN(taken.getTime()) && taken.getUTCFullYear() > 1980) {
		exif.takenAt = taken.toISOString();
	}

	const place = /^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/.exec(
		apple('location.ISO6709') ?? tags.location ?? ''
	);
	if (place) exif.location = { lat: Number(place[1]), lon: Number(place[2]) };
	return exif;
}

// -------------------------------------------------------------------- making

const LONGEST = 1920;
const SHORTEST = 1080;
/** More than this is sent smaller, even when a browser could play it as it is. */
const MOST_BITS = 12_000_000;

/** The size it is served at: at most Full HD, either way up, and even. */
export function servedSize({ width, height }: { width: number; height: number }) {
	const scale = Math.min(1, LONGEST / Math.max(width, height), SHORTEST / Math.min(width, height));
	const even = (n: number) => Math.max(2, 2 * Math.round((n * scale) / 2));
	return { width: even(width), height: even(height) };
}

/**
 * Bright video made ordinary.
 *
 * Phones record HDR by default. Shown as it is by something that does not know,
 * it comes out grey and flat, so it is brought down properly here.
 */
function toOrdinary(film: Probe): string[] {
	if (!film.hdr || !abilities().tonemaps) return [];
	return [
		'zscale=t=linear:npl=203',
		'format=gbrpf32le',
		'zscale=p=bt709',
		'tonemap=hable:desat=0',
		'zscale=t=bt709:m=bt709:r=tv'
	];
}

const input = (path: string, before: string[] = []) => [
	...['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-threads', '2'],
	...before,
	'-i',
	path
];

/** A frame to stand for the whole of it, whatever is there a second in. */
export async function posterOf(path: string, film: Probe): Promise<Buffer> {
	const at = Math.min(1, film.duration * 0.1);
	const take = (seconds: number) =>
		run(FFMPEG_PATH, [
			...input(path, ['-ss', seconds.toFixed(2)]),
			...['-map', '0:V:0', '-frames:v', '1'],
			...[
				'-vf',
				[`scale=${film.width}:${film.height}`, ...toOrdinary(film), 'format=rgb24'].join()
			],
			...['-f', 'image2pipe', '-c:v', 'png', '-']
		]);

	const poster = await take(at);
	// Some files say they are longer than they are.
	return poster.length > 0 ? poster : take(0);
}

/**
 * Makes the file that visitors are sent.
 *
 * Copied rather than made again when it already is what it would be made into.
 * That takes a second instead of minutes, and loses nothing. Either way what a
 * phone writes into the file, the place above all, is left out of it, and what is
 * needed to start playing is moved to the front, so that it starts at once.
 */
export async function makeFilm(
	path: string,
	to: string,
	film: Probe,
	mark: Mark | null
): Promise<void> {
	const { width, height } = servedSize(film);
	const asItIs =
		!mark &&
		film.codec === 'h264' &&
		film.pixels === 'yuv420p' &&
		film.plain &&
		film.width === width &&
		film.height === height &&
		film.bitrate <= MOST_BITS;

	const common = [
		...['-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn'],
		...['-movflags', '+faststart', '-f', 'mp4', to]
	];
	const sound = ['-c:a', 'aac', '-b:a', '160k', '-ac', '2'];

	if (asItIs) {
		await run(FFMPEG_PATH, [
			...input(path),
			...['-map', '0:V:0', '-map', '0:a:0?', '-c:v', 'copy'],
			...sound,
			...common
		]);
		return;
	}

	const picture = [
		`scale=${width}:${height}`,
		'setsar=1',
		...toOrdinary(film),
		'format=yuv420p'
	].join();
	let layer: string | null = null;
	if (mark) {
		// Beside it, where it is cleared away with it.
		layer = `${to}.png`;
		await sharp({ create: { width, height, channels: 4, background: '#0000' } })
			.composite(await overlays(mark, { width, height }))
			.png()
			.toFile(layer);
	}

	await run(FFMPEG_PATH, [
		...input(path),
		...(layer ? ['-i', layer] : []),
		...['-filter_complex_threads', '1'],
		'-filter_complex',
		layer
			? `[0:V:0]${picture}[film];[film][1:v]overlay=format=auto,format=yuv420p[out]`
			: `[0:V:0]${picture}[out]`,
		...['-map', '[out]', '-map', '0:a:0?'],
		// Quality first, up to what a phone on a train can keep up with.
		...['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-threads', '2'],
		...['-maxrate', '8M', '-bufsize', '16M', '-fpsmax', '60', '-profile:v', 'high'],
		...['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'],
		...sound,
		...common
	]);
}
