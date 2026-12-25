import sharp, { type Sharp } from 'sharp';
import { rgbaToThumbHash } from 'thumbhash';
import { readable } from './heic';
import { overlays, type Mark } from './mark';
import { DERIVATIVE_WIDTHS, IMAGE_FORMATS, type ImageFormat } from '../config';

/**
 * Rendition generation.
 *
 * Every output here is re-encoded from the original by sharp, which strips all
 * metadata by default. That is the property that keeps the public-facing files
 * clean: whatever the artist chooses to *display*, the served images themselves
 * carry no EXIF and no GPS coordinates.
 */

export interface Rendition {
	width: number;
	height: number;
	format: ImageFormat;
	data: Buffer;
}

export interface ProcessedImage {
	width: number;
	height: number;
	/** ThumbHash bytes, base64 — ~25 bytes, small enough to inline in HTML. */
	thumbhash: string;
	/** Average colour, used as the backdrop while an image decodes. */
	dominantColor: string;
	renditions: Rendition[];
}

/**
 * Encoder settings.
 *
 * Quality is a touch higher than a typical web default because this is a
 * photography portfolio — visible ringing around high-contrast edges is worse
 * here than a slightly larger file.
 *
 * `effort` is the CPU/size trade-off. AVIF's default effort (4) is slow enough
 * to be a problem when a self-hoster drops 200 photos onto a small VPS, so it's
 * lowered; the size penalty is a few percent.
 */
const ENCODERS: Record<ImageFormat, (p: Sharp) => Sharp> = {
	avif: (p) => p.avif({ quality: 58, effort: 3, chromaSubsampling: '4:2:0' }),
	webp: (p) => p.webp({ quality: 80, effort: 4 }),
	jpeg: (p) => p.jpeg({ quality: 82, progressive: true, mozjpeg: true })
};

/**
 * ThumbHash requires an image of at most 100×100. The aspect ratio is preserved
 * so the placeholder matches the photo's shape rather than being squared off.
 */
async function computeThumbhash(image: Sharp): Promise<string> {
	const { data, info } = await image
		.clone()
		.resize(100, 100, { fit: 'inside', withoutEnlargement: true })
		.ensureAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });

	const hash = rgbaToThumbHash(info.width, info.height, data);
	return Buffer.from(hash).toString('base64');
}

async function computeDominantColor(image: Sharp): Promise<string> {
	const { dominant } = await image.clone().stats();
	const hex = (n: number) => n.toString(16).padStart(2, '0');
	return `#${hex(dominant.r)}${hex(dominant.g)}${hex(dominant.b)}`;
}

/**
 * Caps libvips' internal thread pool.
 *
 * sharp parallelises each operation across cores by default. Combined with the
 * worker running several photos at once, that oversubscribes CPU and multiplies
 * peak memory — the usual cause of a bulk upload OOM-ing a small VPS. Per-image
 * concurrency is limited here; overall throughput comes from WORKER_CONCURRENCY.
 */
sharp.concurrency(1);

/**
 * The widths to make for a photograph this wide.
 *
 * The ladder, and then the photograph's own width when the ladder stops well
 * short of it. The steps are far apart at the top, so without that a scan
 * 3700px wide was never shown at more than 2048, and close to half of what the
 * artist uploaded could not be seen by zooming in on it.
 */
export function widthsFor(width: number): number[] {
	const widths: number[] = DERIVATIVE_WIDTHS.filter((w) => w <= width);
	const widest = widths.at(-1) ?? 0;
	const most = DERIVATIVE_WIDTHS[DERIVATIVE_WIDTHS.length - 1];
	// Also what a photograph narrower than the first step is served as.
	if (width < most && width > widest * 1.1) widths.push(width);
	return widths;
}

/** A photograph ready to be made smaller: opened, and the right way up. */
interface Source {
	base: Sharp;
	width: number;
	height: number;
}

async function open(input: Buffer): Promise<Source> {
	// `rotate()` with no argument applies the EXIF orientation tag and then drops
	// it. Without this, a phone photo taken in portrait renders sideways once the
	// metadata is stripped.
	const base = sharp(await readable(input), { failOn: 'none' }).rotate();

	const metadata = await base.metadata();

	/**
	 * `metadata.width`/`height` are the dimensions as *stored*, before EXIF
	 * orientation is applied — a portrait phone photo commonly reports 4000×3000
	 * with an orientation tag saying "rotate 90°". Since `rotate()` bakes that
	 * rotation into the pixels, the stored numbers would be transposed relative
	 * to what we actually serve.
	 *
	 * That matters well beyond metadata: these values drive the aspect-ratio box
	 * the grid reserves and the target rectangle the Flip transition animates
	 * into, so getting them backwards would visibly break the layout for every
	 * rotated photo. `autoOrient` reports the post-rotation dimensions.
	 */
	const width = metadata.autoOrient?.width || metadata.width || 0;
	const height = metadata.autoOrient?.height || metadata.height || 0;

	if (!width || !height) {
		throw new Error('Could not read image dimensions — file may not be an image');
	}
	return { base, width, height };
}

/**
 * Below this a watermark is a smudge, and there is nothing to protect: it is the
 * size of the prints in a stack. A photograph that has nothing larger is marked
 * whatever its size.
 */
const MARKED_FROM = 640;

async function render(
	source: Source,
	target: number,
	format: ImageFormat,
	mark: Mark | null
): Promise<Rendition> {
	const width = Math.min(target, source.width);
	let image = source.base.clone().resize(width);

	if (mark && (width >= MARKED_FROM || width === source.width)) {
		const height = Math.round((source.height * width) / source.width);
		image = image.composite(await overlays(mark, { width, height }));
	}

	const { data, info } = await ENCODERS[format](image).toBuffer({ resolveWithObject: true });
	return { width: info.width, height: info.height, format, data };
}

/** One rendition by itself, for a photograph that already has the others. */
export async function renderOne(
	input: Buffer,
	width: number,
	format: ImageFormat,
	mark: Mark | null = null
): Promise<Rendition> {
	return render(await open(input), width, format, mark);
}

/** Width of the JPEG generated for link previews. */
export const SOCIAL_WIDTH = 1280;

/**
 * Generates every rendition for one image, plus its placeholder data.
 *
 * Never wider than the source — enlarging a
 * photo produces a bigger file that looks worse than the original.
 */
export async function processImage(
	input: Buffer,
	mark: Mark | null = null
): Promise<ProcessedImage> {
	const source = await open(input);
	const { base, width, height } = source;

	const [thumbhash, dominantColor] = await Promise.all([
		computeThumbhash(base),
		computeDominantColor(base)
	]);

	const renditions: Rendition[] = [];

	// Sequential on purpose: `sharp.concurrency(1)` plus the worker's own
	// parallelism already saturates the CPU. Fanning out here as well would
	// multiply peak memory by the number of widths for no throughput gain.
	for (const target of widthsFor(width)) {
		for (const format of IMAGE_FORMATS) {
			renditions.push(await render(source, target, format, mark));
		}
	}

	/**
	 * Always emit one JPEG for social previews, whatever `IMAGE_FORMATS` says.
	 *
	 * OpenGraph scrapers are far behind browsers on format support — several
	 * still can't decode AVIF or WebP — and an install configured for
	 * `avif,webp` alone would otherwise advertise an `og:image` URL that doesn't
	 * exist. One extra encode per photograph is a small price for link previews
	 * that work.
	 */
	if (!IMAGE_FORMATS.includes('jpeg')) {
		renditions.push(await render(source, SOCIAL_WIDTH, 'jpeg', mark));
	}

	return { width, height, thumbhash, dominantColor, renditions };
}

/**
 * Re-encodes an original to be handed out, without its metadata, for artists who
 * enable downloads but would rather not give away GPS coordinates, and with the
 * watermark where the collection has one.
 *
 * At full size, in the colours it was taken in and in high quality, because this
 * stands in for "the original file". It is still
 * a re-encode, so it is not bit-identical to what was uploaded — the honest
 * trade for stripping embedded location data.
 */
export async function forDownload(input: Buffer, mark: Mark | null = null): Promise<Buffer> {
	const { base, width, height } = await open(input);
	const { space, icc } = await base.metadata();
	// A phone sees more colours than sRGB has. For other spaces than RGB the
	// profile would no longer describe what is in the file.
	const wide = icc && space === 'srgb';
	return (wide ? base.keepIccProfile() : base)
		.composite(mark ? await overlays(mark, { width, height }) : [])
		.jpeg({ quality: 95, chromaSubsampling: '4:4:4', progressive: true, mozjpeg: true })
		.toBuffer();
}
