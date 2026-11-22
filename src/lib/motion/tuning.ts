/**
 * Every tunable value in the gallery's motion, described once.
 *
 * The motion customiser draws its sliders from this list, the server validates
 * saved values against it, and the export writes `DEFAULTS` back out from it.
 * Three consumers reading one description is what keeps them from drifting: a
 * value added here appears in the panel, is clamped on save and is exported,
 * with nothing else to remember.
 *
 * Shared by client and server, so nothing in here may touch the DOM.
 *
 * ## Why these are the gallery's, not the visitor's
 *
 * Values are stored per install and every visitor sees them. How the gallery
 * moves is the photographer's design decision, like the accent colour, not a
 * personal preference. A visitor's own preference is `prefers-reduced-motion`,
 * and that still wins over everything here.
 */

/** Curves offered for the eased values. GSAP's names, which is what is stored. */
export const EASES = [
	'none',
	'sine.out',
	'power1.out',
	'power2.out',
	'power3.out',
	'power4.out',
	'expo.out',
	'circ.out',
	'back.out(1.4)',
	'elastic.out(1, 0.6)'
] as const;
export type Ease = (typeof EASES)[number];

export type MotionGroup = 'cursor' | 'ambient' | 'transitions' | 'management';

export const GROUPS: { id: MotionGroup; label: string; blurb: string }[] = [
	{
		id: 'cursor',
		label: 'Cursor',
		blurb: 'How a stack of photographs follows the pointer on the gallery page.'
	},
	{
		id: 'ambient',
		label: 'Ambient',
		blurb: 'The slow sway of a stack that nobody is touching.'
	},
	{
		id: 'transitions',
		label: 'Clicks',
		blurb: 'What happens when something is opened: a collection, a photograph, a page.'
	},
	{
		id: 'management',
		label: 'Managing',
		blurb: 'Motion while you are signed in and arranging things. Visitors never see this tab.'
	}
];

interface NumberSpec {
	kind: 'number';
	group: MotionGroup;
	label: string;
	/** One line, shown under the slider. Says what it does, not how. */
	help: string;
	default: number;
	min: number;
	max: number;
	step: number;
	unit: '°' | 'px' | 's' | '×' | '';
}

interface EaseSpec {
	kind: 'ease';
	group: MotionGroup;
	label: string;
	help: string;
	default: Ease;
}

export type MotionSpec = NumberSpec | EaseSpec;

/**
 * The values, in the order the panel shows them.
 *
 * The defaults are the constants the motion modules held before any of this
 * existed, so an install that never opens the panel moves exactly as it did.
 */
export const SPECS = {
	tiltX: {
		kind: 'number',
		group: 'cursor',
		label: 'Tilt, top to bottom',
		help: 'How far a stack leans toward the pointer vertically, at its edge.',
		default: 4,
		min: 0,
		max: 20,
		step: 0.5,
		unit: '°'
	},
	tiltY: {
		kind: 'number',
		group: 'cursor',
		label: 'Tilt, side to side',
		help: 'How far a stack leans toward the pointer horizontally, at its edge.',
		default: 5,
		min: 0,
		max: 20,
		step: 0.5,
		unit: '°'
	},
	magnet: {
		kind: 'number',
		group: 'cursor',
		label: 'Magnet',
		help: 'How far the top print reaches toward the pointer, as a share of the stack.',
		default: 0.16,
		min: 0,
		max: 0.5,
		step: 0.01,
		unit: '×'
	},
	lift: {
		kind: 'number',
		group: 'cursor',
		label: 'Lift',
		help: 'Space opened between prints when the pointer arrives.',
		default: 14,
		min: 0,
		max: 50,
		step: 1,
		unit: 'px'
	},
	follow: {
		kind: 'number',
		group: 'cursor',
		label: 'Follow time',
		help: 'How long the stack takes to catch up with the pointer. Lower feels snappier.',
		default: 0.4,
		min: 0.05,
		max: 1.5,
		step: 0.01,
		unit: 's'
	},
	followEase: {
		kind: 'ease',
		group: 'cursor',
		label: 'Follow curve',
		help: 'The shape of the tilt and lift catching up.',
		default: 'power3.out'
	},
	perspective: {
		kind: 'number',
		group: 'cursor',
		label: 'Perspective',
		help: 'Distance to the viewer. Lower exaggerates the tilt; higher flattens it.',
		default: 1100,
		min: 300,
		max: 3000,
		step: 50,
		unit: 'px'
	},
	spread: {
		kind: 'number',
		group: 'cursor',
		label: 'Fan on hover',
		help: 'How much further apart the prints spread when hovered, by their own offsets.',
		default: 2.4,
		min: 1,
		max: 5,
		step: 0.1,
		unit: '×'
	},
	spreadTurn: {
		kind: 'number',
		group: 'cursor',
		label: 'Turn on hover',
		help: 'How much further each print rotates when the stack fans.',
		default: 1.5,
		min: 1,
		max: 4,
		step: 0.1,
		unit: '×'
	},
	settle: {
		kind: 'number',
		group: 'cursor',
		label: 'Fan time',
		help: 'How long the fan takes to open and close. Also paces headings arriving.',
		default: 0.4,
		min: 0.05,
		max: 1.5,
		step: 0.01,
		unit: 's'
	},

	sway: {
		kind: 'number',
		group: 'ambient',
		label: 'Sway',
		help: 'How far each print rocks while idle. Zero holds them still.',
		default: 1.1,
		min: 0,
		max: 6,
		step: 0.1,
		unit: '°'
	},
	swaySpeed: {
		kind: 'number',
		group: 'ambient',
		label: 'Sway speed',
		help: 'Faster or slower than the natural pace. Each print keeps its own rhythm.',
		default: 1,
		min: 0.25,
		max: 4,
		step: 0.05,
		unit: '×'
	},

	flight: {
		kind: 'number',
		group: 'transitions',
		label: 'Collection opening',
		help: 'How long the photographs take to fly from the stack into the grid, and back.',
		default: 0.5,
		min: 0.15,
		max: 1.5,
		step: 0.01,
		unit: 's'
	},
	flightEase: {
		kind: 'ease',
		group: 'transitions',
		label: 'Opening curve',
		help: 'The shape of that flight.',
		default: 'power3.out'
	},
	photoOpen: {
		kind: 'number',
		group: 'transitions',
		label: 'Photograph opening',
		help: 'How long a photograph takes to grow from the grid into the viewer.',
		default: 0.37,
		min: 0.1,
		max: 1.2,
		step: 0.01,
		unit: 's'
	},
	stagger: {
		kind: 'number',
		group: 'transitions',
		label: 'Grid cascade',
		help: 'Delay between photographs appearing one after another in a grid.',
		default: 0.04,
		min: 0,
		max: 0.2,
		step: 0.005,
		unit: 's'
	},
	rise: {
		kind: 'number',
		group: 'transitions',
		label: 'Rise',
		help: 'How far headings and grids travel upward as they appear.',
		default: 10,
		min: 0,
		max: 40,
		step: 1,
		unit: 'px'
	},

	managing: {
		kind: 'number',
		group: 'management',
		label: 'Cursor motion while signed in',
		help: 'Tilt, magnet, lift and sway, scaled down while you manage the gallery.',
		default: 0.5,
		min: 0,
		max: 1,
		step: 0.05,
		unit: '×'
	},
	jiggle: {
		kind: 'number',
		group: 'management',
		label: 'Reorder shake',
		help: 'How far collections rock while they can be dragged.',
		default: 0.7,
		min: 0,
		max: 3,
		step: 0.1,
		unit: '°'
	},
	jigglePeriod: {
		kind: 'number',
		group: 'management',
		label: 'Shake speed',
		help: 'One full rock, left and back. Lower is more frantic.',
		default: 0.28,
		min: 0.1,
		max: 1,
		step: 0.01,
		unit: 's'
	}
} as const satisfies Record<string, MotionSpec>;

export type MotionKey = keyof typeof SPECS;

export type MotionValues = {
	[K in MotionKey]: (typeof SPECS)[K] extends { kind: 'ease' } ? Ease : number;
};

export const KEYS = Object.keys(SPECS) as MotionKey[];

export const DEFAULTS = Object.fromEntries(
	KEYS.map((key) => [key, SPECS[key].default])
) as MotionValues;

/**
 * Turns anything — a saved row, a request body — into a complete, valid set of
 * values.
 *
 * Unknown keys are dropped, numbers are clamped to their range and snapped to
 * nothing finer than the slider allows, and anything unusable falls back to its
 * default. It never throws: a stored value from an older version, or one a
 * newer version has since removed, must not take the gallery down.
 */
export function resolveMotion(input: unknown): MotionValues {
	const source = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
	const out = { ...DEFAULTS } as Record<MotionKey, number | Ease>;

	for (const key of KEYS) {
		const spec: MotionSpec = SPECS[key];
		const raw = source[key];
		if (spec.kind === 'ease') {
			if (typeof raw === 'string' && (EASES as readonly string[]).includes(raw))
				out[key] = raw as Ease;
			continue;
		}
		if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
		const clamped = Math.min(spec.max, Math.max(spec.min, raw));
		// Rounded to the step's decimals, so floating-point noise from a slider
		// (0.30000000000000004) is never what gets stored or exported.
		out[key] = Number(clamped.toFixed(decimals(spec.step)));
	}

	return out as MotionValues;
}

/**
 * Only the values that differ from the defaults.
 *
 * What gets stored. Saving the full set would freeze today's defaults into
 * every install that ever pressed Save, so a better default shipped later
 * would never reach them for values they never touched.
 */
export function overridesOf(values: MotionValues): Partial<MotionValues> {
	const out: Partial<Record<MotionKey, number | Ease>> = {};
	for (const key of KEYS) {
		if (values[key] !== DEFAULTS[key]) out[key] = values[key];
	}
	return out as Partial<MotionValues>;
}

/**
 * The values as source for `SPECS`' defaults, for pasting into this file.
 *
 * The customiser is also how Vitrine's own defaults get found: tune by feel,
 * export, paste. Written as a key-by-key list rather than a whole new `SPECS`
 * because the labels and ranges are not what is being tuned.
 */
export function exportDefaults(values: MotionValues): string {
	const lines = KEYS.map((key) => {
		const value = values[key];
		const changed = value !== DEFAULTS[key] ? ' // was ' + JSON.stringify(DEFAULTS[key]) : '';
		return `\t${key}: ${JSON.stringify(value)},${changed}`;
	});
	return `// Paste each into the matching \`default:\` in src/lib/motion/tuning.ts\n{\n${lines.join('\n')}\n}`;
}

function decimals(step: number): number {
	const text = String(step);
	const dot = text.indexOf('.');
	return dot === -1 ? 0 : text.length - dot - 1;
}
