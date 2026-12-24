import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import sharp from 'sharp';

/**
 * Opening the photographs an iPhone takes.
 *
 * HEIC is a container sharp understands and a codec, HEVC, that it is shipped
 * without because of its patents. So sharp can say how large the picture is and
 * which colour profile it carries, and cannot produce one pixel of it. libheif,
 * compiled to WebAssembly, does that part, and everything after it is the same
 * as for any other photograph.
 */

/** sharp's own limit, applied before decoding rather than after. */
const MOST_PIXELS = 0x3fff * 0x3fff;

/** Far longer than the largest phone picture needs on slow hardware. */
const TIMEOUT_MS = 120_000;

/**
 * Runs in a thread of its own, for two reasons. Decoding takes a second or more
 * during which the server could not answer anybody. And WebAssembly memory only
 * ever grows, so ending the thread is the one way to give it back.
 *
 * Kept as source rather than a file, because the server is bundled and a file
 * next to this one would not be there afterwards. The library is located by the
 * parent, since source run this way has no location to look from.
 */
const DECODER = `
const { parentPort, workerData } = require('node:worker_threads');
const heif = require(workerData.library);
const images = new heif.HeifDecoder().decode(workerData.file);
const image = images.find((i) => i.is_primary()) ?? images[0];
if (!image) throw new Error('no picture in it');
const result = heif.heif_js_decode_image2(
	image.handle,
	heif.heif_colorspace.heif_colorspace_RGB,
	heif.heif_chroma.heif_chroma_interleaved_RGB
);
if (!result?.channels?.length) throw new Error(result?.message ?? 'damaged');
const { data, stride } = result.channels[0];
const { width, height } = result;
const row = width * 3;
const pixels = new Uint8Array(workerData.offset + row * height);
for (let y = 0; y < height; y++) {
	pixels.set(data.subarray(y * stride, y * stride + row), workerData.offset + y * row);
}
parentPort.postMessage({ width, height, pixels }, [pixels.buffer]);
`;

interface Decoded {
	width: number;
	height: number;
	/** `offset` empty bytes, then RGB. */
	pixels: Uint8Array;
}

function decode(file: Buffer, offset: number): Promise<Decoded> {
	return new Promise((resolve, reject) => {
		const worker = new Worker(DECODER, {
			eval: true,
			workerData: {
				library: createRequire(import.meta.url).resolve('libheif-js/wasm-bundle.js'),
				file,
				offset
			}
		});
		const timer = setTimeout(() => {
			reject(new Error('it took too long'));
			void worker.terminate();
		}, TIMEOUT_MS);
		worker.once('message', resolve);
		worker.once('error', reject);
		worker.once('exit', () => {
			clearTimeout(timer);
			// Does nothing when there has already been an answer.
			reject(new Error('the decoder stopped'));
		});
	});
}

const TIFF_ENTRIES = 11;
const TIFF_HEADER = 8 + 2 + TIFF_ENTRIES * 12 + 4 + 6;

/**
 * Writes a TIFF header into the space left for it in front of the pixels.
 *
 * TIFF because it is the one format that can be produced by writing a few bytes
 * in front of what is already in memory, and that still carries a colour
 * profile. sharp accepts bare pixels too, but then assumes they are sRGB, and
 * every iPhone photograph would come out slightly washed out.
 */
function asTiff({ width, height, pixels }: Decoded, icc: Buffer): Buffer {
	const out = Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength);
	const SHORT = 3;
	const LONG = 4;
	const UNDEFINED = 7;
	const bits = TIFF_HEADER - 6;
	const start = TIFF_HEADER + icc.length;

	out.write('II', 0, 'latin1');
	out.writeUInt16LE(42, 2);
	out.writeUInt32LE(8, 4);
	out.writeUInt16LE(TIFF_ENTRIES, 8);

	let at = 10;
	const entry = (tag: number, type: number, count: number, value: number) => {
		out.writeUInt16LE(tag, at);
		out.writeUInt16LE(type, at + 2);
		out.writeUInt32LE(count, at + 4);
		out.writeUInt32LE(value, at + 8);
		at += 12;
	};
	entry(256, LONG, 1, width);
	entry(257, LONG, 1, height);
	entry(258, SHORT, 3, bits); // bits per sample, too long to sit in the entry
	entry(259, SHORT, 1, 1); // not compressed
	entry(262, SHORT, 1, 2); // RGB
	entry(273, LONG, 1, start);
	entry(277, SHORT, 1, 3); // three samples per pixel
	entry(278, LONG, 1, height); // all rows in one strip
	entry(279, LONG, 1, width * height * 3);
	entry(284, SHORT, 1, 1); // interleaved
	// Present even when there is no profile, so that the header has one size.
	// 65000 is a private tag, which readers skip.
	entry(icc.length ? 34675 : 65000, UNDEFINED, icc.length || 4, icc.length ? TIFF_HEADER : 0);
	out.writeUInt32LE(0, at);

	for (let i = 0; i < 3; i++) out.writeUInt16LE(8, bits + i * 2);
	icc.copy(out, TIFF_HEADER);
	return out;
}

/** What the artist reads beside the photograph. Only the first line is any use. */
function unopened(err: unknown): Error {
	const why = (err instanceof Error ? err.message : String(err)).split('\n')[0];
	return new Error(`Could not open this photograph: ${why}`, { cause: err });
}

/**
 * One at a time, whatever the worker's concurrency. A 48 megapixel photograph
 * takes half a gigabyte for the moment it is being decoded, and two of those at
 * once is a small server's memory gone.
 */
let turn: Promise<unknown> = Promise.resolve();

async function open(file: Buffer, icc: Buffer): Promise<Buffer> {
	try {
		// A strip has to start on an even byte, as does the profile before it.
		const profile = icc.length % 2 ? Buffer.concat([icc, Buffer.alloc(1)]) : icc;
		return asTiff(await decode(file, TIFF_HEADER + profile.length), profile);
	} catch (err) {
		throw unopened(err);
	}
}

/**
 * The file as something sharp can open: a HEIC photograph decoded, and anything
 * else exactly as it came.
 *
 * Decided by what the file is rather than what it is called. Phones and
 * messengers rename these to `.jpg` regularly.
 *
 * What comes back for a HEIC is upright already and carries no metadata, so EXIF
 * has to be read from the original.
 */
export async function readable(file: Buffer): Promise<Buffer> {
	// Everything in this family of formats says `ftyp` here, AVIF included.
	if (file.toString('latin1', 4, 8) !== 'ftyp') return file;

	const metadata = await sharp(file)
		.metadata()
		.catch((err: unknown) => {
			throw unopened(err);
		});
	if (metadata.compression !== 'hevc') return file;
	if (metadata.width * metadata.height > MOST_PIXELS) {
		throw new Error('This photograph has too many pixels to open');
	}

	const mine = turn.then(() => open(file, metadata.icc ?? Buffer.alloc(0)));
	turn = mine.catch(() => {});
	return mine;
}
