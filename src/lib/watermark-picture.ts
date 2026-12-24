/**
 * The watermark's picture, made in the browser.
 *
 * Here rather than on the server because this is where the fonts are. A server in
 * a container often has none, and would draw a name as a row of boxes.
 */

const MOST = 1600;

function sheet(width: number, height: number) {
	const canvas = document.createElement('canvas');
	canvas.width = Math.max(1, Math.round(width));
	canvas.height = Math.max(1, Math.round(height));
	return { canvas, on: canvas.getContext('2d')! };
}

/**
 * Words, in white with a soft shadow.
 *
 * The shadow is what lets one watermark do for a whole collection: white shows on
 * a night sky, and the shadow is what shows on snow.
 */
export function drawWords(words: string, family: string): HTMLCanvasElement {
	const font = (size: number) => `600 ${size}px ${family}`;

	const ruler = sheet(1, 1).on;
	ruler.font = font(100);
	const measured = ruler.measureText(words);
	const size = Math.min(200, (MOST * 0.9 * 100) / Math.max(1, measured.width));
	const scale = size / 100;
	const up = measured.actualBoundingBoxAscent * scale;
	const down = measured.actualBoundingBoxDescent * scale;
	const before = Math.max(0, measured.actualBoundingBoxLeft) * scale;
	const after = Math.max(measured.width, measured.actualBoundingBoxRight) * scale;

	const blur = size * 0.12;
	const room = blur * 1.5;
	const { canvas, on } = sheet(before + after + room * 2, up + down + room * 2);
	on.font = font(size);
	on.fillStyle = '#fff';
	on.shadowColor = 'rgb(0 0 0 / 0.6)';
	on.shadowBlur = blur;
	on.fillText(words, room + before, room + up);
	return canvas;
}

/** A picture the artist chose, no larger than a watermark is ever drawn. */
export async function readPicture(file: File): Promise<HTMLCanvasElement> {
	const url = URL.createObjectURL(file);
	try {
		return await loadPicture(url);
	} finally {
		URL.revokeObjectURL(url);
	}
}

export async function loadPicture(url: string): Promise<HTMLCanvasElement> {
	const image = new Image();
	image.src = url;
	await image.decode();

	// A drawing with no size of its own says it has none.
	const width = image.naturalWidth || 1000;
	const height = image.naturalHeight || 1000;
	const scale = Math.min(1, MOST / Math.max(width, height));
	const { canvas, on } = sheet(width * scale, height * scale);
	on.drawImage(image, 0, 0, canvas.width, canvas.height);
	return canvas;
}
