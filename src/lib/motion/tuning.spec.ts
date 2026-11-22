import { describe, expect, it } from 'vitest';
import { DEFAULTS, KEYS, SPECS, exportDefaults, overridesOf, resolveMotion } from './tuning';

describe('motion tuning', () => {
	it('resolves nothing to the defaults', () => {
		expect(resolveMotion(undefined)).toEqual(DEFAULTS);
		expect(resolveMotion('nonsense')).toEqual(DEFAULTS);
		expect(resolveMotion({})).toEqual(DEFAULTS);
	});

	it('keeps every default inside its own range', () => {
		for (const key of KEYS) {
			const spec = SPECS[key];
			if (spec.kind !== 'number') continue;
			expect(spec.default, key).toBeGreaterThanOrEqual(spec.min);
			expect(spec.default, key).toBeLessThanOrEqual(spec.max);
		}
	});

	it('clamps, drops unknown keys and rejects unknown curves', () => {
		const values = resolveMotion({
			tiltX: 999,
			magnet: -1,
			follow: Number.NaN,
			flightEase: 'bounce.wat',
			followEase: 'expo.out',
			mystery: 3
		});
		expect(values.tiltX).toBe(SPECS.tiltX.max);
		expect(values.magnet).toBe(SPECS.magnet.min);
		expect(values.follow).toBe(DEFAULTS.follow);
		expect(values.flightEase).toBe(DEFAULTS.flightEase);
		expect(values.followEase).toBe('expo.out');
		expect(values).not.toHaveProperty('mystery');
	});

	it('rounds away floating-point noise from a slider', () => {
		expect(resolveMotion({ magnet: 0.30000000000000004 }).magnet).toBe(0.3);
	});

	it('stores only what differs, so later defaults still reach untouched values', () => {
		expect(overridesOf(DEFAULTS)).toEqual({});
		expect(overridesOf({ ...DEFAULTS, sway: 2 })).toEqual({ sway: 2 });
	});

	it('exports every key, marking the ones that changed', () => {
		const text = exportDefaults({ ...DEFAULTS, sway: 2 });
		for (const key of KEYS) expect(text).toContain(`\t${key}: `);
		expect(text).toContain(`sway: 2, // was ${DEFAULTS.sway}`);
		expect(text).not.toContain('tiltX: 4, // was');
	});
});
