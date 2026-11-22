import { browser } from '$app/environment';
import { DEFAULTS, type MotionKey, type MotionValues } from './tuning';

/**
 * The motion values in force on this page, read at call time.
 *
 * Every motion module used to hold its numbers as constants captured when the
 * module loaded. They read from here instead, so a slider in the customiser
 * changes the next frame rather than the next deploy.
 *
 * ## Browser only
 *
 * Module state in a server bundle is shared by every request the process
 * handles. Nothing here may be written during SSR. That is why `applyMotion`
 * refuses to run there, and why the server-rendered CSS custom properties come
 * straight from the layout's data rather than from this object.
 */
export const motion: MotionValues = $state({ ...DEFAULTS });

/**
 * What the page is doing, as far as motion is concerned.
 *
 * `managing` is true for the signed-in owner. `asVisitor` is the customiser's
 * preview switch: it lifts the management damping, so the owner can tune what
 * everyone else will see without signing out. `jiggling` previews the reorder
 * shake without entering reorder mode.
 */
export const motionContext = $state({
	managing: false,
	asVisitor: false,
	jiggling: false,
	panelOpen: false
});

// A plain Set on purpose: who is listening is bookkeeping, not state, and
// making it reactive would have every subscription re-run effects.
// eslint-disable-next-line svelte/prefer-svelte-reactivity
const listeners = new Set<() => void>();

/**
 * Called after any value or the context changes.
 *
 * Most consumers just read `motion` when they next animate and need nothing
 * more. This is for the ones that build something up front: `gsap.quickTo`
 * fixes its duration and curve when it is created, and an infinite sway tween
 * fixes its angle and speed. Those have to be rebuilt when the values move.
 */
export function onMotionChange(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function notify() {
	for (const listener of listeners) listener();
}

/**
 * The values last saved, which is what Discard returns to and what decides
 * whether there is anything unsaved.
 */
export const savedMotion: MotionValues = $state({ ...DEFAULTS });

/** Adopts the gallery's stored values, on load and after a save. */
export function loadMotion(values: MotionValues): void {
	if (!browser) return;
	Object.assign(savedMotion, values);
	applyMotion(values);
}

/** True when what is on screen is not what is saved. */
export function motionDirty(): boolean {
	return (Object.keys(savedMotion) as MotionKey[]).some((key) => motion[key] !== savedMotion[key]);
}

/** Replaces every value at once: on load, and on reset or discard. */
export function applyMotion(values: MotionValues): void {
	if (!browser) return;
	Object.assign(motion, values);
	notify();
}

/** Changes one value, as a slider moves. */
export function setMotion<K extends MotionKey>(key: K, value: MotionValues[K]): void {
	if (!browser) return;
	motion[key] = value;
	notify();
}

/** Changes the context. Notifies, because the damping depends on it. */
export function setMotionContext(patch: Partial<typeof motionContext>): void {
	if (!browser) return;
	const keys = Object.keys(patch) as (keyof typeof motionContext)[];
	// Only on a real change. The layout restates `managing` on every navigation,
	// and each notification makes every stack rebuild its tweens and level its
	// prints — a visible hitch for nothing.
	if (keys.every((key) => motionContext[key] === patch[key])) return;
	Object.assign(motionContext, patch);
	notify();
}

/**
 * The scale on cursor motion right now: 1 for a visitor, the management
 * setting for the owner, unless they are previewing as a visitor.
 *
 * Reorder mode does not go through this. It switches cursor motion off
 * entirely, which is a different thing from turning it down.
 */
export function cursorScale(): number {
	return motionContext.managing && !motionContext.asVisitor ? motion.managing : 1;
}
