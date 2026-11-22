import { gsap, canHover, prefersReducedMotion } from './gsap';
import { onPageActive } from './visibility';
import { motion, cursorScale, onMotionChange } from './live.svelte';

/**
 * Cursor-driven motion for a collection stack.
 *
 * ## Transform ownership
 *
 * Three elements, three owners, so CSS and GSAP never write the same property:
 *
 * - `.stack` — GSAP only: the 3D tilt.
 * - `.layer` — CSS only: the resting scatter and the hover spread. Untouched by
 *   JS, so the stacks still fan without JavaScript.
 * - `.card`  — GSAP only: magnet offset, depth, and the idle sway.
 *
 * ## Depth falloff
 *
 * Every effect is scaled by `pull[i]`, which runs from 1 at the top of the pile
 * to 0 at the bottom. The top print reacts fully, each one below it less, and
 * the last barely at all — that difference is what makes the stack read as
 * loose sheets rather than one rigid object.
 */

/*
 * The strengths — tilt, magnet travel, lift, sway — are tunable, and live in
 * `tuning.ts` with what each one means. They are read from `motion` when used,
 * scaled by `cursorScale()` so the owner's own gallery moves more quietly while
 * they manage it.
 *
 * The magnet follows GSAP's magnetic-button demo: the offset is a straight
 * mapping of where the cursor is within the stack rather than a force computed
 * from distance. At the left edge the cards sit `-magnet * width / 2` across,
 * at the right edge the same amount the other way, and linearly between. A
 * mapping has no state and no feedback, so the same cursor position always
 * produces the same arrangement — the previous distance-based version could
 * settle differently depending on which way the pointer had come in.
 */

export interface StackHoverHandle {
	/**
	 * Snaps tilt, magnet, sway and depth back to rest, synchronously.
	 *
	 * GSAP's Flip plugin has no 3D support, so a stack captured mid-tilt measures
	 * a skewed box and its photographs fly in from the wrong place. The click
	 * handler calls this before measuring; using `set` rather than a tween means
	 * the very next `getBoundingClientRect` sees flat geometry.
	 */
	resetTilt(): void;
	/**
	 * Stops tilt, magnet and sway until called again with `false`.
	 *
	 * Unlike `resetTilt`, which suspends permanently because it is used just
	 * before the element is measured and navigated away from, this is reversible.
	 */
	setSuspended(value: boolean): void;
	destroy(): void;
}

const handles = new WeakMap<HTMLElement, StackHoverHandle>();

/**
 * Every live handle, so all of them can be quietened at once.
 *
 * A `Set` beside the `WeakMap` rather than instead of it: the map answers "what
 * is bound to this element", which is what the transition needs, and the set
 * answers "everything currently bound", which reorder mode needs. `destroy`
 * clears both.
 */
const live = new Set<StackHoverHandle>();

/**
 * Stops or restarts the cursor-driven motion on every stack.
 *
 * Reorder mode uses this. Three kinds of motion at once — the sway, the tilt
 * that follows the pointer, and the jiggle that says the tiles can be dragged —
 * is noise rather than delight, and the tilt in particular fights a drag: the
 * thing under the cursor leans toward it while you are trying to pick it up.
 */
export function suspendStacks(value: boolean): void {
	for (const handle of live) handle.setSuspended(value);
}

export function getStackHandle(el: HTMLElement | null): StackHoverHandle | undefined {
	return el ? handles.get(el) : undefined;
}

export function stackHover(node: HTMLElement) {
	// On touch, hover is synthesised by a tap and would leave the stack stuck
	// mid-effect after the finger lifts. The CSS spread alone is right there.
	if (!canHover() || prefersReducedMotion()) {
		return { destroy() {} };
	}

	const cards = Array.from(node.querySelectorAll<HTMLElement>('.card'));
	if (cards.length === 0) return { destroy() {} };

	const last = Math.max(1, cards.length - 1);

	/**
	 * Influence per card: 1 at the top, easing to 0 at the bottom.
	 *
	 * Squared rather than linear so the falloff is weighted toward the top of the
	 * pile — the second print still feels clearly attached to the cursor, while
	 * the bottom one is very nearly inert.
	 */
	const pull = cards.map((_, i) => (1 - i / last) ** 2);

	/**
	 * `quickTo` reuses one tween per property instead of allocating on every
	 * pointer event — at pointer rates that is the difference between smooth
	 * motion and visible stutter.
	 *
	 * It also fixes its duration and curve when created, so these are rebuilt
	 * whenever the tuning changes rather than built once — see `onMotionChange`
	 * below.
	 *
	 * The magnet keeps its own gentler curve, as it always had: `power2` against
	 * the tilt's `power3`. The follow time paces both.
	 *
	 * `overwrite: 'auto'` on the magnet rather than the demo's `true`. `true` kills
	 * *every* tween on the target, which here would include the idle sway — the
	 * pile would freeze the moment the pointer entered. `'auto'` kills only tweens
	 * competing for the same properties, so `x`/`y` are taken over cleanly while
	 * `rotation` keeps running.
	 */
	let tiltY!: gsap.QuickToFunc;
	let tiltX!: gsap.QuickToFunc;
	let toX: gsap.QuickToFunc[] = [];
	let toY: gsap.QuickToFunc[] = [];
	let toZ: gsap.QuickToFunc[] = [];

	function buildFollowers() {
		const follow = { duration: motion.follow, ease: motion.followEase };
		tiltY = gsap.quickTo(node, 'rotationY', follow);
		tiltX = gsap.quickTo(node, 'rotationX', follow);
		const magnet = { duration: motion.follow, ease: 'power2.out', overwrite: 'auto' as const };
		toX = cards.map((c) => gsap.quickTo(c, 'x', magnet));
		toY = cards.map((c) => gsap.quickTo(c, 'y', magnet));
		toZ = cards.map((c) => gsap.quickTo(c, 'z', follow));
	}

	buildFollowers();
	gsap.set(node, { transformPerspective: motion.perspective, transformStyle: 'preserve-3d' });

	/**
	 * The slow idle sway, each card at its own speed and direction, taken from
	 * CSS custom properties the server derived from the photo id so the motion is
	 * stable across reloads.
	 *
	 * Nothing else writes `rotation`, so these run on their own; what they need
	 * is to *stop* when there is no reason to run. See `syncDrift` below.
	 */
	const rhythm = cards.map((card) => {
		const style = getComputedStyle(card.parentElement ?? card);
		return {
			seconds: parseFloat(style.getPropertyValue('--drift')) || 11,
			direction: parseFloat(style.getPropertyValue('--drift-dir')) || 1
		};
	});

	let drifts: gsap.core.Tween[] = [];

	function buildDrifts() {
		for (const drift of drifts) drift.kill();
		// Back to level first: each sway runs from where the card is to its angle
		// and back, so starting a new one mid-swing would narrow it for good.
		gsap.set(cards, { rotation: 0 });
		const angle = motion.sway * cursorScale();
		drifts = cards.map((card, i) =>
			gsap.to(card, {
				rotation: angle * rhythm[i].direction,
				duration: rhythm[i].seconds / motion.swaySpeed,
				ease: 'sine.inOut',
				repeat: -1,
				yoyo: true,
				paused: true
			})
		);
	}

	buildDrifts();

	/**
	 * The sway only runs when the stack is on screen and nothing has suspended it.
	 *
	 * Every card of every stack was tweening `rotation` forever, whether or not
	 * it was anywhere near the viewport. On an artist page with a dozen
	 * collections that is around fifty infinite tweens writing transforms on
	 * every frame — enough continuous main-thread and compositor work to show up
	 * as stutter in anything else that animates, including the stack→grid
	 * transition it is meant to complement.
	 *
	 * Three independent reasons to stop, tracked separately so none can undo
	 * another: scrolled out of view, the tab in the background, and suspended for
	 * a measurement.
	 */
	let onScreen = false;
	let pageActive = false;
	let suspended = false;

	function syncDrift() {
		const shouldRun = onScreen && pageActive && !suspended && motion.sway > 0;
		for (const drift of drifts) {
			if (shouldRun) drift.resume();
			else drift.pause();
		}
	}

	// Built paused: `observe` fires immediately with the real answer, so a stack
	// below the fold never runs even for a frame.

	const observer = new IntersectionObserver(
		(entries) => {
			for (const entry of entries) {
				onScreen = entry.isIntersecting;
			}
			syncDrift();
		},
		// A generous margin, so a stack is already swaying by the time it is
		// actually looked at rather than starting the moment it appears.
		{ rootMargin: '200px' }
	);
	observer.observe(node);

	/**
	 * Stops the sway while the tab is in the background, and for a moment after
	 * it comes back. See `visibility.ts` — including what this did *not* fix.
	 *
	 * Fires immediately with the current answer, which is what starts the sway on
	 * a normal page load.
	 */
	const unwatchPage = onPageActive((value) => {
		pageActive = value;
		syncDrift();
	});

	function onMove(event: PointerEvent) {
		const rect = node.getBoundingClientRect();

		/**
		 * The cursor's offset from the centre of the stack, in pixels.
		 *
		 * `mapRange` is the mapping used in GSAP's magnetic-button demo: the left
		 * edge of the zone maps to `-width / 2`, the right edge to `+width / 2`.
		 * It reads the pointer and nothing else, so there is no state to drift.
		 */
		const dx = gsap.utils.mapRange(
			rect.left,
			rect.right,
			-rect.width / 2,
			rect.width / 2,
			event.clientX
		);
		const dy = gsap.utils.mapRange(
			rect.top,
			rect.bottom,
			-rect.height / 2,
			rect.height / 2,
			event.clientY
		);

		/**
		 * The stack leans *toward* the cursor: the edge under the pointer rises
		 * to meet it and the far edge drops away.
		 *
		 * Both CSS rotations are positive away from the viewer — `rotateY` swings
		 * the right edge back, `rotateX` swings the top edge back — so lifting the
		 * near edge means negating both. Tilting the other way put the surface in
		 * opposition to the magnet, the pile sinking under the cursor while the
		 * prints reached out to it, which is what read as an inverted axis.
		 */
		const scale = cursorScale();
		tiltY((-dx / rect.width) * motion.tiltY * scale * 2);
		tiltX((dy / rect.height) * motion.tiltX * scale * 2);

		const magnet = motion.magnet * scale;
		for (let i = 0; i < cards.length; i++) {
			toX[i](dx * magnet * pull[i]);
			toY[i](dy * magnet * pull[i]);
		}
	}

	function onEnter() {
		/**
		 * The *top* card lifts furthest forward. Under `preserve-3d` the browser
		 * paints by 3D position and ignores `z-index`, so lifting by ascending
		 * index would drag the bottom photograph in front of the pile.
		 */
		const lift = motion.lift * cursorScale();
		toZ.forEach((to, i) => to((cards.length - 1 - i) * lift));
	}

	function onLeave() {
		tiltY(0);
		tiltX(0);
		for (let i = 0; i < cards.length; i++) {
			toX[i](0);
			toY[i](0);
			toZ[i](0);
		}
	}

	/**
	 * Rebuilds what was fixed at creation when the tuning moves.
	 *
	 * Suspended stacks are left flat: reorder mode and a stack about to be
	 * measured both depend on nothing moving, and a slider must not restart them.
	 */
	const unwatchTuning = onMotionChange(() => {
		gsap.killTweensOf(node, 'rotationX,rotationY');
		gsap.killTweensOf(cards, 'x,y,z');
		buildFollowers();
		gsap.set(node, { transformPerspective: motion.perspective });
		buildDrifts();
		if (suspended) return;
		syncDrift();
		if (node.matches(':hover')) onEnter();
	});

	node.addEventListener('pointermove', onMove);
	node.addEventListener('pointerenter', onEnter);
	node.addEventListener('pointerleave', onLeave);

	const handle: StackHoverHandle = {
		resetTilt() {
			// Suspended rather than merely paused: the stack is about to be
			// measured for the transition, and an intersection callback arriving
			// mid-measurement must not start it swaying again.
			suspended = true;
			syncDrift();
			gsap.set(node, { rotationX: 0, rotationY: 0 });
			gsap.set(cards, { x: 0, y: 0, z: 0, rotation: 0 });
		},
		setSuspended(value: boolean) {
			suspended = value;
			syncDrift();
			if (value) {
				gsap.set(node, { rotationX: 0, rotationY: 0 });
				gsap.set(cards, { x: 0, y: 0, z: 0, rotation: 0 });
			}
		},
		destroy() {
			live.delete(handle);
			node.removeEventListener('pointermove', onMove);
			node.removeEventListener('pointerenter', onEnter);
			node.removeEventListener('pointerleave', onLeave);
			observer.disconnect();
			unwatchPage();
			unwatchTuning();
			for (const drift of drifts) drift.kill();
			gsap.killTweensOf([node, ...cards]);
			handles.delete(node);
		}
	};

	handles.set(node, handle);
	live.add(handle);
	return handle;
}
