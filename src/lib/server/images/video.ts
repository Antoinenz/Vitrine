import { spawn, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { dirname, extname, join } from 'node:path';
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

function run(program: string, args: string[], signal?: AbortSignal): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const child = spawn(program, args, {
			stdio: ['ignore', 'pipe', 'pipe'],
			signal,
			killSignal: 'SIGKILL'
		});
		children.add(child);
		try {
			// A film takes minutes of everything the machine has. The gallery itself
			// comes first.
			if (child.pid) {
				setPriority(child.pid, constants.priority.PRIORITY_LOW);
				// And should the memory run out, this is what has to go.
				writeFileSync(`/proc/${child.pid}/oom_score_adj`, '800');
			}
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
	/** The codec of the sound, or nothing where there is none. */
	sound: string;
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
		sound: streams.find((s) => s.codec_type === 'audio')?.codec_name ?? '',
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

const FULL_HD = { longest: 1920, shortest: 1080 };
/** Beyond this it takes more memory than the servers this runs on have. */
const FOUR_K = { longest: 3840, shortest: 2160 };
/** More than this is sent smaller, even when a browser could play it as it is. */
const MOST_BITS = 12_000_000;

/** The size it is made at: at most Full HD unless told otherwise, either way up, and even. */
export function servedSize(
	{ width, height }: { width: number; height: number },
	{ longest, shortest } = FULL_HD
) {
	const scale = Math.min(1, longest / Math.max(width, height), shortest / Math.min(width, height));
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

const input = (path: string, before: string[] = [], threads = 2) => [
	...['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-threads', String(threads)],
	...before,
	'-i',
	path
];

const SOUND = ['-c:a', 'aac', '-b:a', '160k', '-ac', '2'];

/** Nothing the camera wrote, and what is needed to start playing at the front. */
const bare = (format: string, to: string) => [
	...['-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn'],
	...(['mp4', 'mov', '3gp'].includes(format) ? ['-movflags', '+faststart'] : []),
	...['-f', format, to]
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

	if (asItIs) {
		await run(FFMPEG_PATH, [
			...input(path),
			...['-map', '0:V:0', '-map', '0:a:0?', '-c:v', 'copy'],
			...SOUND,
			...bare('mp4', to)
		]);
		return;
	}

	await encode(path, to, film, mark, {
		width,
		height,
		// Quality first, up to what a phone on a train can keep up with.
		how: ['-crf', '21', '-maxrate', '8M', '-bufsize', '16M', '-fpsmax', '60', ...SOUND]
	});
}

/** Which kind of file it goes into, by what the original is called. */
const CONTAINERS: Record<string, string> = {
	'.mov': 'mov',
	'.webm': 'webm',
	'.mkv': 'matroska',
	'.3gp': '3gp'
};

/** What the name of a copy ends in, which says what kind of file it is. */
export const copyExtension = (original: string, mark: Mark | null) =>
	mark ? '.mp4' : extname(original).toLowerCase() || '.mp4';

/**
 * Makes the file that visitors take away, where they may not have the original.
 *
 * At its own size, and as close to it as makes no difference. Only a watermark
 * has to be drawn into every frame. To leave out what the camera wrote, picture
 * and sound are moved to a new file exactly as they are, which takes seconds.
 */
export async function makeCopy(
	path: string,
	to: string,
	film: Probe,
	mark: Mark | null,
	signal?: AbortSignal
): Promise<void> {
	if (!mark) {
		const container = CONTAINERS[extname(path).toLowerCase()] ?? 'mp4';
		await run(
			FFMPEG_PATH,
			[
				...input(path),
				...['-map', '0:V:0', '-map', '0:a:0?', '-c', 'copy'],
				// Apple's players only know HEVC by this name.
				...(film.codec === 'hevc' && container !== 'matroska' ? ['-tag:v', 'hvc1'] : []),
				...bare(container, to)
			],
			signal
		);
		return;
	}

	// Frames of this size are 12 to 100 MB each, depending on what is being done to
	// them, so as few as possible are kept waiting. The size of the file pays for
	// that rather than the picture. The last one is for dark skies, which are what
	// H.264 is worst at.
	const lean = 'rc-lookahead=5:sliced-threads=1:ref=1:bframes=1:aq-mode=3';
	await encode(path, to, film, mark, {
		...servedSize(film, FOUR_K),
		how: [
			...['-crf', '16', '-x264-params', lean],
			...(film.sound === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '256k'])
		],
		threads: 1,
		signal
	});
}

interface Encoding {
	width: number;
	height: number;
	/** What ffmpeg is told about quality, and about the sound. */
	how: string[];
	/** For reading the original. Each holds on to frames of its own. */
	threads?: number;
	signal?: AbortSignal;
}

/** As H.264, which everything plays, with the watermark drawn in. */
async function encode(
	path: string,
	to: string,
	film: Probe,
	mark: Mark | null,
	{ width, height, how, threads, signal }: Encoding
): Promise<void> {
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

	await run(
		FFMPEG_PATH,
		[
			...input(path, [], threads),
			...(layer ? ['-i', layer] : []),
			...['-filter_complex_threads', '1'],
			'-filter_complex',
			layer
				? `[0:V:0]${picture}[film];[film][1:v]overlay=format=auto,format=yuv420p[out]`
				: `[0:V:0]${picture}[out]`,
			...['-map', '[out]', '-map', '0:a:0?'],
			...['-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2', '-profile:v', 'high'],
			...['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'],
			...how,
			...bare('mp4', to)
		],
		signal
	);
}
