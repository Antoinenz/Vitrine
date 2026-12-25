<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { gsap, prefersReducedMotion, MOTION } from '$lib/motion/gsap';
	import { detailPanel } from '$lib/motion/entrance';
	import { playPhotoOpen } from '$lib/motion/photo-open';
	import { lasting } from '$lib/video';
	import { PAUSE_MS, pinched, pixels, Swipe, WheelKind } from '$lib/wheel';
	import { motion } from '$lib/motion/live.svelte';
	import FileTip from './FileTip.svelte';
	import { browser } from '$app/environment';
	import type { PhotoView } from '$lib/server/photos';

	/**
	 * Full-screen photo viewer.
	 *
	 * Rendered both by the standalone `/c/[slug]/[photoId]` route and as an
	 * overlay pushed from the grid, so it takes only data and callbacks — it
	 * never navigates on its own. Which URL is showing, and how, is the caller's
	 * concern.
	 */
	let {
		photos,
		index,
		collectionTitle,
		downloadsEnabled = false,
		onCaption,
		onClose,
		onIndexChange
	}: {
		photos: PhotoView[];
		index: number;
		collectionTitle: string;
		downloadsEnabled?: boolean;
		/** Asks for the caption to be edited. Only for whoever may. */
		onCaption?: (photoId: string) => void;
		onClose: () => void;
		onIndexChange: (index: number) => void;
	} = $props();

	const photo = $derived(photos[index]);
	/** `photograph`, or `video`. What is on the stage is a video's poster until it plays. */
	const noun = $derived(photo.video ? 'video' : 'photograph');

	let showMetadata = $state(false);
	let containerEl = $state<HTMLElement>();
	let filmstripEl = $state<HTMLElement>();

	// --- zoom / pan ---------------------------------------------------------

	const MAX_ZOOM = 4;
	let zoom = $state(1);
	let panX = $state(0);
	let panY = $state(0);
	let dragging = $state(false);
	let dragStart = { x: 0, y: 0, panX: 0, panY: 0 };

	const zoomed = $derived(zoom > 1.001);

	function resetZoom() {
		zoom = 1;
		panX = 0;
		panY = 0;
	}

	const within = (value: number, most: number) => Math.max(-most, Math.min(most, value));

	/**
	 * Moves the photograph, and stops at its own edges.
	 *
	 * Its own, and not those of the stage it is fitted into, or a portrait could be
	 * pushed aside until there was nothing but the dark beside it to see. Zooming in
	 * near an edge can leave it past there already. Then it only goes back.
	 */
	function panTo(x: number, y: number) {
		if (!stageEl) return;
		const { clientWidth, clientHeight } = stageEl;
		const fit = Math.min(clientWidth / photo.width, clientHeight / photo.height);
		const spare = (drawn: number, room: number) => Math.max(0, (drawn * fit * zoom - room) / 2);
		panX = within(x, Math.max(spare(photo.width, clientWidth), Math.abs(panX)));
		panY = within(y, Math.max(spare(photo.height, clientHeight), Math.abs(panY)));
	}

	/**
	 * Zooms toward a point rather than the centre, so the detail under the
	 * cursor stays under the cursor — the behaviour every map and image tool
	 * has trained people to expect.
	 */
	function zoomAt(factor: number, clientX?: number, clientY?: number) {
		if (photo.video) return;
		const next = Math.max(1, Math.min(MAX_ZOOM, zoom * factor));
		if (next === zoom) return;
		landNow();

		if (stageEl && clientX !== undefined && clientY !== undefined) {
			// The stage, which the photograph is in the middle of. The window is not:
			// there is more below it than above.
			const rect = stageEl.getBoundingClientRect();
			const offsetX = clientX - rect.left - rect.width / 2;
			const offsetY = clientY - rect.top - rect.height / 2;
			const ratio = next / zoom;
			panX = offsetX - (offsetX - panX) * ratio;
			panY = offsetY - (offsetY - panY) * ratio;
		}

		// Back in its place by the time it is back to its own size.
		zoom = next;
		panX = within(panX, ((stageEl?.clientWidth ?? 0) * (zoom - 1)) / 2);
		panY = within(panY, ((stageEl?.clientHeight ?? 0) * (zoom - 1)) / 2);
	}

	// --- wheel and trackpad -------------------------------------------------

	const wheel = new WheelKind();
	const swipe = new Swipe();

	/** How far two fingers have pulled the photograph towards the next one. */
	let pulled = $state(0);

	/** Whether it is following the fingers, and so must not ease after them. */
	let following = $state(false);
	let letGo: ReturnType<typeof setTimeout> | undefined;

	function follow(hold = true) {
		following = hold;
		clearTimeout(letGo);
		letGo = setTimeout(() => {
			following = false;
			pulled = 0;
		}, PAUSE_MS);
	}

	$effect(() => () => clearTimeout(letGo));

	/**
	 * A mouse wheel zooms, and so does a pinch, by as much as the fingers move. Two
	 * fingers move a photograph that is zoomed in, and otherwise go on to the next.
	 */
	function onWheel(event: WheelEvent) {
		// A pinch arrives with Ctrl held, and would make the whole page larger.
		if (event.ctrlKey) {
			event.preventDefault();
			follow();
			pulled = 0;
			zoomAt(pinched(event), event.clientX, event.clientY);
			return;
		}
		// These scroll by themselves.
		if ((event.target as Element).closest('.filmstrip, .info')) return;

		// Two fingers sideways would otherwise be the browser going back a page.
		event.preventDefault();
		if (wheel.isMouse(event)) {
			zoomAt(event.deltaY < 0 ? 1.15 : 1 / 1.15, event.clientX, event.clientY);
			return;
		}

		if (zoomed) {
			follow();
			const { x, y } = pixels(event);
			panTo(panX - x, panY - y);
			// What is left of this movement is not for the next photograph.
			swipe.reset();
			return;
		}

		const moved = swipe.push(event);
		const next = index + (moved.step || Math.sign(moved.pulled));
		// At either end it gives a little, and comes back.
		const more = next >= 0 && next < photos.length;
		pulled = more ? moved.pulled : moved.pulled / 4;
		follow(pulled !== 0);
		if (moved.step) go(next);
	}

	/**
	 * A pinch in Safari on a Mac, which has events of its own for it.
	 *
	 * Not where the screen itself is touched: iPhones send these too, along with
	 * the touches that are already listened to.
	 */
	$effect(() => {
		const el = containerEl;
		if (!el || !('GestureEvent' in window) || navigator.maxTouchPoints > 0) return;

		type Pinch = Event & { scale: number; clientX: number; clientY: number };
		let before = 1;
		const start = (event: Event) => {
			event.preventDefault();
			before = 1;
		};
		const change = (event: Event) => {
			event.preventDefault();
			const { scale, clientX, clientY } = event as Pinch;
			follow();
			pulled = 0;
			zoomAt(scale / before, clientX, clientY);
			before = scale;
		};

		el.addEventListener('gesturestart', start);
		el.addEventListener('gesturechange', change);
		return () => {
			el.removeEventListener('gesturestart', start);
			el.removeEventListener('gesturechange', change);
		};
	});

	function onPointerDown(event: PointerEvent) {
		if (!zoomed) return;
		dragging = true;
		dragStart = { x: event.clientX, y: event.clientY, panX, panY };
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
	}

	function onPointerMove(event: PointerEvent) {
		if (!dragging) return;
		panTo(
			dragStart.panX + (event.clientX - dragStart.x),
			dragStart.panY + (event.clientY - dragStart.y)
		);
	}

	function onPointerUp(event: PointerEvent) {
		dragging = false;
		(event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId);
	}

	// --- navigation ---------------------------------------------------------

	let stageEl = $state<HTMLElement>();
	let imageEl = $state<HTMLImageElement>();

	// --- load state ---------------------------------------------------------

	/**
	 * Whether the photograph currently on screen has decoded, failed, or is
	 * still arriving.
	 *
	 * About the preview only. The full rendition replaces it once it is decoded,
	 * so by then there is always a photograph to look at.
	 */
	let loadState = $state<'loading' | 'ready' | 'error'>('loading');

	/*
	 * Read out of `photo` one by one, because a refresh replaces the object. The
	 * strings come back the same, so nothing that depends on them starts again.
	 */
	const photoId = $derived(photo.id);
	const previewSrc = $derived(photo.previewSrc);
	const zoomSrc = $derived(photo.zoomSrc);

	/**
	 * The source actually on screen: the preview, until the full rendition of the
	 * same photograph has arrived.
	 *
	 * Pointing the element straight at the large file would hide the photograph
	 * behind a spinner while those bytes came in. This way it is there at once, a
	 * little soft on a large screen, and is replaced only when the sharp one can
	 * be swapped in within a single frame.
	 *
	 * Seeded with the real source rather than left empty, and `untrack` says so
	 * deliberately: effects don't run on the server, so an empty initial value
	 * would server-render `<img src="">` — and this component *is* server-rendered
	 * for a cold-opened `/c/[slug]/[photoId]` link, which is the one case where
	 * the markup has to carry the photograph on its own.
	 */
	let displaySrc = $state(untrack(() => photo.previewSrc));

	/**
	 * Which photograph `displaySrc` belongs to. A plain `let`, not `$state`: the
	 * effect below both reads and writes it, and reactive state there would loop.
	 */
	let shownId = untrack(() => photo.id);

	/**
	 * Whether the visitor has stayed on this photograph, rather than passing
	 * through on the way to another. Racing along a collection with the arrow key
	 * held down should not download the largest file of everything it passes, and
	 * a decode that size should not land on top of the opening flight.
	 */
	let settled = $state(false);

	/** Someone who asked their browser to spare their data gets it on zooming. */
	const savesData =
		browser &&
		(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData ===
			true;

	const wantsFull = $derived(
		loadState === 'ready' && !photo.video && (zoomed || (settled && !savesData))
	);

	/**
	 * How much of the full rendition has arrived, 0–1, or null when nothing is
	 * being fetched. Drives the dial over the photograph.
	 */
	let zoomProgress = $state<number | null>(null);

	/**
	 * Whether to show how far along it is.
	 *
	 * Only to someone who has zoomed in, and is waiting for it. The rest of the
	 * time it arrives behind a photograph that already looks right, and a dial on
	 * every one of them would be announcing something nobody asked about.
	 *
	 * Held back briefly even then. Flashing it for one frame reads as a glitch.
	 */
	const awaited = $derived(zoomed && zoomProgress !== null && zoomProgress < 1);
	let zoomIndicatorDue = $state(false);
	const ZOOM_INDICATOR_DELAY_MS = 500;

	$effect(() => {
		if (!awaited) return;
		const timer = setTimeout(() => (zoomIndicatorDue = true), ZOOM_INDICATOR_DELAY_MS);
		return () => {
			clearTimeout(timer);
			zoomIndicatorDue = false;
		};
	});

	/**
	 * Where the dial sits, in pixels from the stage's bottom-right corner.
	 *
	 * Pinned to the photograph rather than to the window. A letterboxed frame
	 * leaves wide empty margins, and an indicator floating out in that dead space
	 * looks like it belongs to the page rather than to the picture that is
	 * loading.
	 */
	let dialInset = $state({ right: 20, bottom: 20 });

	const DIAL_MARGIN = 12;

	function measureDial() {
		if (!imageEl || !stageEl || !imageEl.naturalWidth) return;

		const box = imageEl.getBoundingClientRect();
		const stage = stageEl.getBoundingClientRect();

		/**
		 * `getBoundingClientRect` already includes the zoom transform, so this is
		 * the picture as it currently appears, not as it would appear unzoomed.
		 */
		const fit = Math.min(box.width / imageEl.naturalWidth, box.height / imageEl.naturalHeight);
		const drawnWidth = imageEl.naturalWidth * fit;
		const drawnHeight = imageEl.naturalHeight * fit;

		const pictureRight = box.left + (box.width + drawnWidth) / 2;
		const pictureBottom = box.top + (box.height + drawnHeight) / 2;

		/**
		 * Clamped to the stage. A zoomed photograph overflows its container, and
		 * its true corner is somewhere off screen — following it there would put
		 * the dial where nobody could see it.
		 */
		dialInset = {
			right: Math.max(DIAL_MARGIN, stage.right - pictureRight + DIAL_MARGIN),
			bottom: Math.max(DIAL_MARGIN, stage.bottom - pictureBottom + DIAL_MARGIN)
		};
	}

	$effect(() => {
		if (!zoomIndicatorDue) return;
		measureDial();
		window.addEventListener('resize', measureDial);
		return () => window.removeEventListener('resize', measureDial);
	});

	/** A different photograph. Nothing on screen is worth keeping, so swap and wait. */
	$effect(() => {
		const id = photoId;
		const preview = previewSrc;
		if (id === shownId) return;

		shownId = id;
		zoomProgress = null;
		displaySrc = preview;
		loadState = 'loading';
		// A cached image can already be complete by the time this runs, in which
		// case no load event will ever fire.
		if (imageEl?.complete && imageEl.currentSrc.endsWith(preview)) {
			loadState = imageEl.naturalWidth > 0 ? 'ready' : 'error';
		}
	});

	$effect(() => {
		void photoId;
		settled = false;
		if (loadState !== 'ready') return;

		const timer = setTimeout(() => (settled = true), motion.photoOpen * 1000 + 100);
		return () => clearTimeout(timer);
	});

	/** The same photograph, finer: fetched out of sight, and only then shown. */
	$effect(() => {
		const wanted = zoomSrc;
		if (!wantsFull || untrack(() => displaySrc) === wanted) return;

		const abort = new AbortController();

		/**
		 * Fetched rather than assigned to an Image, so the progress is real.
		 *
		 * `<img>` reports only "done": there is no way to ask it how far along it
		 * is. Streaming the response gives actual byte counts, which is the whole
		 * point of showing a dial — a fake one that eases to 90% and waits is
		 * worse than none, because it stops meaning anything.
		 */
		zoomProgress = 0;

		void (async () => {
			try {
				const response = await fetch(wanted, { signal: abort.signal });
				if (!response.ok || !response.body) throw new Error(String(response.status));

				const total = Number(response.headers.get('content-length') ?? 0);
				let received = 0;
				const reader = response.body.getReader();
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					received += value.length;
					// Without a content-length there is nothing honest to show, so the
					// dial stays where it is rather than inventing a position.
					if (total > 0) zoomProgress = Math.min(1, received / total);
				}

				/**
				 * Out of the browser's cache now, and decoded before it is shown. By its
				 * real address rather than as a blob, so that saving the photograph or
				 * copying its link gives something with a name that still works later.
				 */
				const image = new Image();
				image.src = wanted;
				await image.decode();
				if (abort.signal.aborted) return;
				zoomProgress = null;
				displaySrc = wanted;
			} catch {
				// Not worth surfacing: the visitor keeps the photograph they already
				// had, and zooming in asks for it again.
				if (abort.signal.aborted) return;
				zoomProgress = null;
				settled = false;
			}
		})();

		return () => abort.abort();
	});

	// --- video --------------------------------------------------------------

	let filmEl = $state<HTMLVideoElement>();

	/**
	 * Whether the film has taken its poster's place.
	 *
	 * Only when it is asked for. Until then a video costs a visitor no more than a
	 * photograph does, and nothing makes a sound by itself.
	 */
	let playing = $state(false);

	$effect(() => {
		void photoId;
		playing = false;
	});

	function play() {
		playing = true;
		// The button that was pressed is gone. Back to where the keys work.
		containerEl?.focus();
	}

	/** Which way the last step went, so the arrival slides in from the far side. */
	let slideFrom = $state(0);

	/**
	 * Steps to another photograph.
	 *
	 * The index changes *immediately* and the animation is played on arrival,
	 * rather than deferring the change until an exit tween finishes. Gating the
	 * state change on the tween silently swallowed rapid presses: each keystroke
	 * read a not-yet-updated index, so holding the arrow key advanced one or two
	 * frames instead of racing through the collection.
	 */
	function go(next: number) {
		if (next < 0 || next >= photos.length) return;
		resetZoom();
		slideFrom = next > index ? 1 : -1;
		onIndexChange(next);
	}

	/**
	 * Gives the photograph's `transform` back to the stylesheet.
	 *
	 * GSAP leaves its last value on the element, where it wins over the rule that
	 * zooms and pans. Every animation has to end here, or the photograph it brought
	 * in can no longer be zoomed.
	 */
	function handBack() {
		if (!imageEl) return;
		gsap.set(imageEl, { clearProps: 'transform,opacity' });
		imageEl.classList.remove('flying');
	}

	/** Ends an arrival early, for someone who is already zooming in. */
	function landNow() {
		if (!imageEl || gsap.getTweensOf(imageEl).length === 0) return;
		gsap.killTweensOf(imageEl);
		handBack();
	}

	/** Slides the newly-shown photograph in from the direction of travel. */
	$effect(() => {
		void index;
		const direction = slideFrom;
		if (!direction || prefersReducedMotion() || !imageEl) return;

		// From where it belongs, and not from wherever the last one was zoomed to.
		landNow();
		imageEl.classList.add('flying');
		gsap.fromTo(
			imageEl,
			{ x: 0, y: 0, scale: 1, xPercent: 6 * direction, opacity: 0 },
			{ xPercent: 0, opacity: 1, duration: 0.3, ease: MOTION.ease, onComplete: handBack }
		);
	});

	/** Fades the backdrop up and lifts the photograph in on open. */
	$effect(() => {
		if (prefersReducedMotion() || !containerEl) return;
		gsap.fromTo(containerEl, { opacity: 0 }, { opacity: 1, duration: 0.22, ease: 'power2.out' });
		if (imageEl) {
			gsap.fromTo(
				imageEl,
				{ scale: 0.94, opacity: 0 },
				{
					scale: 1,
					opacity: 1,
					duration: 0.34,
					ease: 'power3.out',
					// Unless it is still on its way from the grid, which ends the same way.
					onComplete: () => {
						if (!imageEl?.classList.contains('flying')) handBack();
					}
				}
			);
		}
	});

	/**
	 * How far a click must be from any control before it counts as "the dark
	 * area". Roughly a fingertip, so a near-miss on Close or an arrow reads as a
	 * missed press rather than an instruction to dismiss.
	 */
	const CONTROL_SAFE_PX = 44;

	/**
	 * Dismisses on a click into the surround.
	 *
	 * Two guards, for two different mistakes. The photograph itself never
	 * dismisses, or zooming in and clicking to look closer would throw you out.
	 * And a click landing near a control doesn't either: the buttons sit *on* the
	 * dark area, so without a margin the space immediately around Close and the
	 * arrows becomes a trap where a slightly-off press does the opposite of what
	 * was intended.
	 */
	function onBackdropClick(event: MouseEvent) {
		if (zoomed) return;

		/**
		 * A click counts as "the surround" if it landed on the backdrop element —
		 * or on the image element but *outside the picture itself*.
		 *
		 * That second case is not a nicety. The `<img>` box fills the stage while
		 * `object-fit: contain` letterboxes the photograph inside it, so the bands
		 * of dark either side of a portrait frame are still the image element.
		 * Testing the element alone meant most of what looks like empty space did
		 * nothing at all.
		 */
		const onBackdrop = event.target === event.currentTarget;
		const onLetterbox = event.target === imageEl && !withinPicture(event.clientX, event.clientY);
		if (!onBackdrop && !onLetterbox) return;

		if (nearAControl(event.clientX, event.clientY)) return;
		animateClose();
	}

	/**
	 * Whether a point is over the photograph as drawn, rather than merely over the
	 * element that holds it.
	 *
	 * Recreates what `object-fit: contain` does: scale to fit, centre the result,
	 * and leave the rest empty.
	 */
	function withinPicture(x: number, y: number): boolean {
		if (!imageEl?.naturalWidth || !imageEl.naturalHeight) return true;

		const box = imageEl.getBoundingClientRect();
		const scale = Math.min(box.width / imageEl.naturalWidth, box.height / imageEl.naturalHeight);
		const width = imageEl.naturalWidth * scale;
		const height = imageEl.naturalHeight * scale;
		const left = box.left + (box.width - width) / 2;
		const top = box.top + (box.height - height) / 2;

		return x >= left && x <= left + width && y >= top && y <= top + height;
	}

	function nearAControl(x: number, y: number): boolean {
		const controls = containerEl?.querySelectorAll<HTMLElement>('button, a');
		if (!controls) return false;

		for (const control of controls) {
			const rect = control.getBoundingClientRect();
			if (rect.width === 0 || rect.height === 0) continue;

			// Distance from the point to the rectangle, zero when inside it.
			const dx = Math.max(rect.left - x, 0, x - rect.right);
			const dy = Math.max(rect.top - y, 0, y - rect.bottom);
			if (Math.hypot(dx, dy) < CONTROL_SAFE_PX) return true;
		}
		return false;
	}

	/**
	 * Plays the close animation, then hands back to the caller.
	 *
	 * The overlay is unmounted by the parent when the URL changes, so the
	 * animation has to finish first — calling `onClose` immediately would remove
	 * the element mid-tween.
	 */
	let closing = false;

	function animateClose() {
		/**
		 * Once only. `onClose` is `history.back()`, so a second call goes back
		 * *twice* — past the collection and out of the site.
		 *
		 * There are several ways to arrive here at once: the handler is bound to
		 * both the backdrop and the stage, so a click in the letterbox around the
		 * photograph is seen by each of them in turn; and Escape, a double click,
		 * or an impatient second click can all overlap the close animation.
		 */
		if (closing) return;
		closing = true;

		if (prefersReducedMotion() || !containerEl) {
			onClose();
			return;
		}
		gsap.to(imageEl ?? containerEl, { scale: 0.96, opacity: 0, duration: 0.16, ease: 'power2.in' });
		gsap.to(containerEl, {
			opacity: 0,
			duration: 0.2,
			ease: 'power2.in',
			onComplete: onClose
		});
	}

	// --- swipe -------------------------------------------------------------

	/** Distance a finger must travel before it counts as a swipe rather than a tap. */
	const SWIPE_THRESHOLD = 60;
	let swipeStart: { x: number; y: number } | null = null;

	function onSwipeStart(event: PointerEvent) {
		// Only bare touch drags swipe; a zoomed photo is being panned instead.
		if (event.pointerType === 'mouse' || zoomed) return;
		// Moving through a film is a drag as well.
		if (event.target === filmEl) return;
		swipeStart = { x: event.clientX, y: event.clientY };
	}

	function onSwipeEnd(event: PointerEvent) {
		if (!swipeStart) return;
		const dx = event.clientX - swipeStart.x;
		const dy = event.clientY - swipeStart.y;
		swipeStart = null;

		// Ignore mostly-vertical drags so a scroll gesture doesn't change photo.
		if (Math.abs(dx) < SWIPE_THRESHOLD || Math.abs(dx) < Math.abs(dy)) return;
		go(dx < 0 ? index + 1 : index - 1);
	}

	/**
	 * Warms the neighbours so arrow-key scrubbing doesn't flash a placeholder on
	 * every press. Only ±1: prefetching further ahead would spend a visitor's
	 * bandwidth on photos they may never reach.
	 */
	$effect(() => {
		for (const i of [index - 1, index + 1]) {
			if (i >= 0 && i < photos.length) new Image().src = photos[i].previewSrc;
		}
	});

	/**
	 * How wide the centre marker should be, in rem, for the selected photograph.
	 *
	 * The thumbnails are a fixed height with width following the frame, so the
	 * marker has to match or it would sit loose around a portrait and clip a
	 * panorama. Derived rather than measured: reading the element back would need
	 * a layout pass on every step.
	 */
	const THUMB_HEIGHT_REM = 3.25;
	const markerWidth = $derived(
		Math.min(9, Math.max(1.6, (photo.width / photo.height) * THUMB_HEIGHT_REM))
	);

	/**
	 * Brings the selected thumbnail to the centre of the strip.
	 *
	 * The strip moves and the marker stays put, rather than the other way round —
	 * with a long collection a travelling highlight means hunting for it again
	 * after every step, while a fixed centre gives the eye somewhere to rest.
	 *
	 * The first run jumps rather than glides: on open the strip starts at scroll
	 * zero, and animating from there would drag the whole collection past the
	 * viewer before settling on the photograph already on screen.
	 */
	let strippedOnce = false;

	$effect(() => {
		void index;
		void tick().then(() => {
			const active = filmstripEl?.querySelector('[aria-current="true"]');
			if (!active) return;

			active.scrollIntoView({
				block: 'nearest',
				inline: 'center',
				behavior: strippedOnce && !prefersReducedMotion() ? 'smooth' : 'auto'
			});
			strippedOnce = true;
		});
	});

	/**
	 * Focus moves into the viewer on open so keys work without a click, and so
	 * screen-reader users land on the dialog rather than staying behind it.
	 */
	$effect(() => {
		containerEl?.focus();
	});

	/**
	 * Flies the photograph in from where it sat in the grid.
	 *
	 * Runs once, on open — `index` is deliberately not read, or stepping to the
	 * next photograph would replay the arrival from a rectangle belonging to the
	 * previous one. The capture is consumed on read, so a cold-opened link or a
	 * reload arrives plainly, which is correct: there was no grid to come from.
	 *
	 * Waits for the image to decode first. Animating an element that has not
	 * painted yet flies an empty box across the screen and pops the picture in at
	 * the end.
	 */
	$effect(() => {
		const el = imageEl;
		if (!el) return;

		let cancelled = false;
		const start = () => {
			if (!cancelled) playPhotoOpen(el);
		};

		if (el.complete && el.naturalWidth > 0) start();
		else el.addEventListener('load', start, { once: true });

		return () => {
			cancelled = true;
			el.removeEventListener('load', start);
		};
	});

	/**
	 * Holds the page still behind the viewer.
	 *
	 * Without this the gallery scrolls under the overlay on a wheel or trackpad
	 * gesture, and its scrollbar stays visible down the side of a full-screen
	 * photograph. The bar's width is replaced with padding so locking doesn't
	 * shift the layout sideways as it disappears.
	 */
	$effect(() => {
		const { style } = document.body;
		const previousOverflow = style.overflow;
		const previousPadding = style.paddingRight;
		const barWidth = window.innerWidth - document.documentElement.clientWidth;

		style.overflow = 'hidden';
		if (barWidth > 0) style.paddingRight = `${barWidth}px`;

		return () => {
			style.overflow = previousOverflow;
			style.paddingRight = previousPadding;
		};
	});

	function onKeyDown(event: KeyboardEvent) {
		// With a modifier it belongs to the browser: zooming the page, going back
		// in history, moving between desktops. Shift is left out because "+" needs
		// it on most keyboards.
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		// A dialog in front of the photograph, with somebody writing in it.
		if ((event.target as Element).closest?.('dialog')) return;
		// Clicked into, the player has keys of its own: seeking, and the volume.
		if (filmEl && event.target === filmEl && event.key !== 'Escape') return;

		switch (event.key) {
			case 'ArrowRight':
				event.preventDefault();
				go(index + 1);
				break;
			case 'ArrowLeft':
				event.preventDefault();
				go(index - 1);
				break;
			case 'Escape':
				event.preventDefault();
				// Zoomed in, Escape steps back out before it closes — otherwise a
				// close feels like it discarded work.
				if (zoomed) resetZoom();
				else animateClose();
				break;
			case '+':
			case '=':
				event.preventDefault();
				zoomAt(1.3);
				break;
			case '-':
				event.preventDefault();
				zoomAt(1 / 1.3);
				break;
			case '0':
				event.preventDefault();
				resetZoom();
				break;
			case ' ':
				// A button that has the focus is what the key is for.
				if (!photo.video || (event.target as HTMLElement).closest('button, a')) return;
				event.preventDefault();
				if (!filmEl) play();
				else if (filmEl.paused) void filmEl.play().catch(() => undefined);
				else filmEl.pause();
				break;
			case 'i':
				showMetadata = !showMetadata;
				break;
			case 'c':
				if (!onCaption) return;
				// Or it would be the first letter of what is written.
				event.preventDefault();
				onCaption(photo.id);
				break;
			case 'Home':
				event.preventDefault();
				go(0);
				break;
			case 'End':
				event.preventDefault();
				go(photos.length - 1);
				break;
		}
	}

	const METADATA_LABELS: Record<string, string> = {
		camera: 'Camera',
		lens: 'Lens',
		focalLength: 'Focal length',
		aperture: 'Aperture',
		shutterSpeed: 'Shutter',
		iso: 'ISO',
		takenAt: 'Taken',
		location: 'Location'
	};

	const metadataEntries = $derived(
		Object.entries(photo.exif ?? {}).map(([key, value]) => ({
			label: METADATA_LABELS[key] ?? key,
			value:
				key === 'takenAt'
					? new Date(String(value)).toLocaleDateString(undefined, {
							year: 'numeric',
							month: 'long',
							day: 'numeric',
							// The camera's own date. It is stored as though it were UTC, so
							// reading it as anything else can move an evening to the next day.
							timeZone: 'UTC'
						})
					: key === 'location' && value && typeof value === 'object'
						? `${(value as { lat: number }).lat.toFixed(4)}, ${(value as { lon: number }).lon.toFixed(4)}`
						: String(value)
		}))
	);
</script>

<svelte:window onkeydown={onKeyDown} />

<!--
	The backdrop dismisses on click. Its keyboard equivalent is Escape, already
	bound on the window above — a dialog's documented way out — so a keydown
	handler here would be a second, worse route to the same place on an element
	that is not focusable in the first place.
-->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
	class="viewer"
	role="dialog"
	aria-modal="true"
	aria-label="{collectionTitle} — {noun} {index + 1} of {photos.length}"
	tabindex="-1"
	onclick={onBackdropClick}
	onwheel={onWheel}
	bind:this={containerEl}
>
	<header>
		<span class="position">{index + 1} / {photos.length}</span>

		<div class="tools">
			{#if metadataEntries.length > 0}
				<button
					type="button"
					aria-pressed={showMetadata}
					onclick={() => (showMetadata = !showMetadata)}
					title="Details (i)"
				>
					Details
				</button>
			{/if}
			{#if onCaption}
				<button type="button" onclick={() => onCaption(photo.id)} title="Caption (c)">
					{photo.caption ? 'Edit caption' : 'Add caption'}
				</button>
			{/if}
			{#if downloadsEnabled}
				{@const href = resolve('/api/photos/[photoId]/download', { photoId: photo.id })}
				<FileTip {href} align="end">
					{#snippet children(tip)}
						<a {href} download aria-describedby={tip}>Download</a>
					{/snippet}
				</FileTip>
			{/if}
			<button type="button" onclick={animateClose} title="Close (Esc)" class="close">Close</button>
		</div>
	</header>

	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<!--
		The dismiss-on-backdrop-click has a keyboard equivalent already: Escape is
		bound on the window and closes the viewer. Adding a key handler to this div
		would put a redundant, focusable element between the photograph and the
		filmstrip for keyboard users.
	-->
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<div
		class="stage"
		class:zoomed
		class:dragging
		class:following
		bind:this={stageEl}
		onpointerdown={(e) => {
			onPointerDown(e);
			onSwipeStart(e);
		}}
		onpointermove={onPointerMove}
		onpointerup={(e) => {
			onPointerUp(e);
			onSwipeEnd(e);
		}}
		onpointercancel={(e) => {
			onPointerUp(e);
			swipeStart = null;
		}}
		ondblclick={(e) => (zoomed ? resetZoom() : zoomAt(2.5, e.clientX, e.clientY))}
		onclick={onBackdropClick}
	>
		<img
			bind:this={imageEl}
			decoding={displaySrc === previewSrc ? 'async' : 'sync'}
			src={displaySrc}
			alt={photo.alt}
			style:--pan-x="{panX - pulled}px"
			style:--pan-y="{panY}px"
			style:--zoom={zoom}
			style:visibility={loadState === 'ready' ? 'visible' : 'hidden'}
			draggable="false"
			onload={() => (loadState = 'ready')}
			onerror={() => (loadState = 'error')}
		/>

		{#if photo.video && loadState === 'ready'}
			<div class="screen" style:--ratio={photo.width / photo.height}>
				{#if playing}
					<!-- There are no captions to offer: nobody has written any. -->
					<!-- svelte-ignore a11y_media_has_caption -->
					<video
						bind:this={filmEl}
						src={photo.video.src}
						poster={previewSrc}
						controls
						autoplay
						playsinline
						onerror={() => {
							playing = false;
							loadState = 'error';
						}}
					></video>
				{:else}
					<button type="button" class="play" onclick={play} aria-label="Play">
						<svg viewBox="0 0 24 24" aria-hidden="true">
							<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" />
						</svg>
					</button>
					<span class="lasts">{lasting(photo.video.duration)}</span>
				{/if}
			</div>
		{/if}

		<!--
			Progress while the full rendition streams in, for someone zoomed in.
			
			Bottom right, over the photograph's corner rather than centred on it: the
			point of zooming is to look at the picture, so the indicator must not
			stand in front of the thing being examined. It reports real bytes — see
			the fetch above — because a dial that eases to 90% and waits teaches
			people to ignore dials.
		-->
		{#if zoomIndicatorDue && zoomProgress !== null}
			<div
				class="zoom-progress"
				style:--progress="{Math.round(zoomProgress * 100)}%"
				style:right="{dialInset.right}px"
				style:bottom="{dialInset.bottom}px"
				role="progressbar"
				aria-label="Loading full resolution"
				aria-valuenow={Math.round(zoomProgress * 100)}
				aria-valuemin="0"
				aria-valuemax="100"
			></div>
		{/if}

		{#if loadState === 'loading'}
			<!-- Sits behind the image rather than replacing it, so the swap when it
			     arrives doesn't shift anything. -->
			<div class="status" role="status" aria-label="Loading {noun}">
				<span class="spinner"></span>
			</div>
		{:else if loadState === 'error'}
			<div class="status error" role="alert">
				<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
					<path
						d="M12 3.5 1.7 21h20.6L12 3.5Z"
						fill="none"
						stroke="currentColor"
						stroke-width="1.6"
						stroke-linejoin="round"
					/>
					<path d="M12 10v4.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
					<circle cx="12" cy="17.6" r="1.05" fill="currentColor" />
				</svg>
				<p>This {noun} couldn’t be loaded.</p>
			</div>
		{/if}
	</div>

	<!--
		Two transitions, because there are two ways this can change shape.

		With no caption — the common case, since most photographs carry EXIF and
		few carry a caption — toggling details mounts and unmounts the whole
		`.info` block, so that is what has to animate. With a caption, `.info` is
		already on screen and only the `dl` comes and goes. Putting the transition
		on just one of them would leave the other case popping.
	-->
	{#if photo.caption || showMetadata}
		<div class="info" transition:detailPanel>
			{#if photo.caption}<p class="caption">{photo.caption}</p>{/if}
			{#if showMetadata && metadataEntries.length > 0}
				<dl transition:detailPanel>
					{#each metadataEntries as entry (entry.label)}
						<div>
							<dt>{entry.label}</dt>
							<dd>{entry.value}</dd>
						</div>
					{/each}
				</dl>
			{/if}
		</div>
	{/if}

	<button
		type="button"
		class="arrow prev"
		onclick={() => go(index - 1)}
		disabled={index === 0}
		aria-label="Previous photograph">‹</button
	>
	<button
		type="button"
		class="arrow next"
		onclick={() => go(index + 1)}
		disabled={index === photos.length - 1}
		aria-label="Next photograph">›</button
	>

	<!--
	The marker's width follows the selected photograph's shape, so it frames a
	portrait chip as snugly as a panorama.
-->
	<div class="filmstrip-window" style:--marker-width="{markerWidth}rem">
		<nav class="filmstrip" bind:this={filmstripEl} aria-label="All photographs">
			{#each photos as p, i (p.id)}
				<button
					type="button"
					aria-current={i === index}
					aria-label="{p.video ? 'Video' : 'Photograph'} {i + 1}"
					onclick={() => go(i)}
					style:background-color={p.dominantColor}
					style:aspect-ratio="{p.width} / {p.height}"
				>
					<img src={p.thumbSrc} alt="" loading="lazy" decoding="async" />
					{#if p.video}<span class="is-film" aria-hidden="true">▶</span>{/if}
				</button>
			{/each}
		</nav>
	</div>
</div>

<style>
	.viewer {
		position: fixed;
		inset: 0;
		z-index: 100;
		display: grid;
		grid-template-rows: auto 1fr auto;
		/*
		 * The column is held to the window. Left to size itself it follows its
		 * contents, and the filmstrip's `50%` padding has no width to be half of
		 * while that is being worked out. Safari answers by making the column wide
		 * enough for the whole strip, which put the photograph off to the right,
		 * cut it off, and left Close somewhere past the edge of the screen.
		 */
		grid-template-columns: minmax(0, 1fr);
		/*
		 * Translucent rather than solid, and warm rather than pure black — the page
		 * stays faintly visible behind the photograph, so the viewer reads as a
		 * layer over the gallery instead of a separate screen. The blur keeps the
		 * grid from competing with the image through the backdrop.
		 */
		background-color: rgb(28 25 23 / 0.86);
		backdrop-filter: blur(18px) saturate(0.9);
		-webkit-backdrop-filter: blur(18px) saturate(0.9);
		color: #f5f3f0;
		outline: none;
	}

	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0.9rem 1.25rem;
		font-size: 0.8rem;
	}

	.position {
		color: #a5a09b;
		font-variant-numeric: tabular-nums;
	}

	.tools {
		display: flex;
		align-items: center;
		gap: 1rem;
	}

	.tools button,
	.tools a {
		font: inherit;
		font-size: 0.8rem;
		color: #a5a09b;
		background: none;
		border: 0;
		padding: 0;
		cursor: pointer;
		text-decoration: none;
	}

	.tools button:hover,
	.tools a:hover,
	.tools button[aria-pressed='true'] {
		color: #f5f3f0;
	}

	.stage {
		position: relative;
		display: grid;
		place-items: center;
		overflow: hidden;
		min-height: 0;
		padding: 0 3.5rem;
		touch-action: none;
	}

	.stage.zoomed {
		cursor: grab;
	}

	.stage.dragging {
		cursor: grabbing;
	}

	.stage img {
		/*
		 * Composed from custom properties rather than written as `transform`
		 * directly, so Svelte and GSAP never write the same property.
		 *
		 * They used to. The open flight tweens this element's `transform` while
		 * Svelte re-applied its own on every render — and a render happens mid
		 * flight, when the image finishes loading and `loadState` flips. Svelte's
		 * value clobbered the tween's, GSAP carried on from its own internal
		 * state, and the photograph appeared to start its arrival a second time.
		 * Setting variables leaves `transform` free for GSAP to own outright while
		 * it animates, and `clearProps` hands it back to this rule afterwards.
		 */
		transform: translate3d(var(--pan-x, 0px), var(--pan-y, 0px), 0) scale(var(--zoom, 1));

		/*
		 * The element fills the stage and the photograph is letterboxed inside it
		 * by `object-fit: contain`, rather than the element being sized from the
		 * photograph's own dimensions.
		 *
		 * Sizing it the other way — `width/height: auto` with `max-*: 100%` — let
		 * the width constraint win and then derived the height from the aspect
		 * ratio, so a tall photograph computed a height taller than the stage and
		 * was clipped by its overflow. Filling a known box takes percentage
		 * resolution out of the picture: whatever size the stage is, the
		 * photograph fits within it.
		 */
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: contain;
		user-select: none;
		/*
		 * Eases the jump between zoom steps. Anything else that drives `transform`
		 * frame by frame must switch this off first — see below.
		 */
		transition: transform 180ms var(--ease-out-soft);
	}

	/*
	 * Panning must track the pointer exactly, or the fingers, and the opening flight is animated
	 * by GSAP a frame at a time.
	 *
	 * That second case was a real bug rather than a precaution. GSAP wrote a new
	 * transform every frame and this rule tried to ease 180ms toward each one in
	 * turn, so the rendered position lagged far behind the values being set and
	 * the photograph appeared to arrive, stall, and set off again — the flight
	 * looked as though it played twice.
	 */
	.stage.dragging img,
	.stage.following img,
	/* `:global`, because `flying` is added by the animation module at runtime and
	   Svelte prunes scoped selectors it cannot find in the markup. Still confined
	   to this component by the `.stage img` part of the selector. */
	.stage img:global(.flying) {
		transition: none;
	}

	/*
	 * Over the poster, and only the size of the picture itself: the player's
	 * controls belong along the bottom of the film, and a click beside it still
	 * closes the viewer.
	 */
	.screen {
		position: absolute;
		inset: 0;
		container-type: size;
		display: grid;
		place-items: center;
		pointer-events: none;
	}

	.screen > * {
		grid-area: 1 / 1;
	}

	.screen video {
		width: min(100cqw, 100cqh * var(--ratio));
		aspect-ratio: var(--ratio);
		pointer-events: auto;
	}

	.play {
		display: grid;
		place-items: center;
		width: 4.5rem;
		height: 4.5rem;
		padding: 0;
		border: 0;
		border-radius: 50%;
		color: #fff;
		background: rgb(0 0 0 / 0.55);
		cursor: pointer;
		pointer-events: auto;
	}

	.play:hover {
		background: rgb(0 0 0 / 0.75);
	}

	.play svg {
		width: 2.5rem;
		height: 2.5rem;
	}

	.lasts {
		margin-top: 6.5rem;
		padding: 0.1rem 0.4rem;
		font-size: 0.8rem;
		font-variant-numeric: tabular-nums;
		color: #fff;
		background: rgb(0 0 0 / 0.55);
	}

	/* Centred in the stage, beneath the image so nothing moves on arrival. */
	.status {
		position: absolute;
		inset: 0;
		display: grid;
		place-content: center;
		justify-items: center;
		gap: 0.85rem;
		pointer-events: none;
		color: #8b8681;
	}

	.status p {
		margin: 0;
		font-size: 0.85rem;
	}

	.status.error {
		color: #d99a94;
	}

	.spinner {
		width: 1.75rem;
		height: 1.75rem;
		border: 2px solid currentColor;
		border-top-color: transparent;
		border-radius: 50%;
		animation: spin 700ms linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	/*
	 * A spinning ring is motion, and someone who asked for less of it should get
	 * a static indicator rather than nothing at all — they still need to know the
	 * photograph is on its way.
	 */
	@media (prefers-reduced-motion: reduce) {
		.spinner {
			animation: none;
			border-top-color: currentColor;
			opacity: 0.55;
		}
	}

	.info {
		display: flex;
		flex-direction: column;
		align-items: center;
		padding: 0.75rem 1.25rem 0;
		max-width: 42rem;
		margin-inline: auto;
	}

	/* A short one is in the middle, and a long one reads from the left. It never
	   takes more than a quarter of the window from the photograph. */
	.caption {
		margin: 0;
		max-height: 25svh;
		overflow-y: auto;
		white-space: pre-line;
		overflow-wrap: anywhere;
		font-size: 0.85rem;
		line-height: 1.5;
		color: #d6d1cb;
	}

	dl {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 0.35rem 1.25rem;
		margin: 0.6rem 0 0;
		font-size: 0.75rem;
		color: #a5a09b;
	}

	dl div {
		display: flex;
		gap: 0.35rem;
	}

	dt {
		color: #7c7772;
	}

	dd {
		margin: 0;
		font-variant-numeric: tabular-nums;
	}

	.arrow {
		position: absolute;
		top: 50%;
		transform: translateY(-50%);
		width: 3rem;
		height: 3rem;
		font-size: 1.75rem;
		line-height: 1;
		color: #f5f3f0;
		background: none;
		border: 0;
		cursor: pointer;
		opacity: 0.55;
	}

	.arrow:hover:not(:disabled) {
		opacity: 1;
	}

	.arrow:disabled {
		opacity: 0.15;
		cursor: default;
	}

	.prev {
		left: 0.25rem;
	}
	.next {
		right: 0.25rem;
	}

	.filmstrip {
		display: flex;
		gap: 0.4rem;
		overflow-x: auto;
		/* Reaching the end of it is not going back a page. */
		overscroll-behavior-x: contain;
		/*
		 * Half the strip's width of empty space at each end.
		 *
		 * This is what lets the *strip* move while the selection stays put. Without
		 * it the first and last thumbnails can never reach the middle — there is
		 * nothing to scroll past them — so the highlight had to travel along a
		 * stationary strip instead, and the eye had to hunt for it after every
		 * step. With the padding, every thumbnail can be brought to the centre,
		 * and the marker becomes a fixed point the photographs pass through.
		 */
		padding: var(--strip-pad) 50%;

		/*
		 * No visible scrollbar. The half-width padding means the strip *always*
		 * overflows, so a bar would be permanently on screen under the
		 * thumbnails — and it is not the way this is driven anyway: clicking a
		 * chip, the arrow keys and the wheel all still work.
		 */
		scrollbar-width: none;
	}

	.filmstrip::-webkit-scrollbar {
		display: none;
	}

	/*
	 * The centre marker: a fixed outline the selected thumbnail sits inside,
	 * rather than an outline that moves with the selection.
	 *
	 * Purely decorative and never hit-testable, so it cannot intercept a click
	 * meant for the thumbnail beneath it.
	 */
	.filmstrip-window {
		position: relative;
		/*
		 * One source of truth for the chip height, shared by the thumbnails and by
		 * the marker that frames them. They were set independently and the marker
		 * was sized from the container instead, which is what let them drift.
		 */
		--thumb-height: 3.25rem;
		--strip-pad: 1rem;
	}

	.filmstrip-window::after {
		content: '';
		position: absolute;
		/*
		 * Anchored to the top and given the thumbnails' exact height, rather than
		 * inset from both edges. `bottom` measured against the container, which
		 * includes the horizontal scrollbar — so the marker hung a scrollbar's
		 * worth of empty space below the photographs it was supposed to frame.
		 */
		top: var(--strip-pad);
		height: var(--thumb-height);
		left: 50%;
		translate: -50% 0;
		width: var(--marker-width, 4.5rem);
		outline: 2px solid #f5f3f0;
		outline-offset: 2px;
		border-radius: 2px;
		pointer-events: none;
		transition: width 200ms var(--ease-out-soft);
	}

	.filmstrip button {
		position: relative;
		flex: none;
		/*
		 * Height is fixed and width follows the photograph, so a portrait frame is
		 * a tall narrow chip and a panorama a wide one. They used to be forced into
		 * one 3:2 box and cropped to fit, which made a strip of portraits
		 * indistinguishable from each other.
		 */
		height: var(--thumb-height);
		width: auto;
		padding: 0;
		border: 0;
		border-radius: 2px;
		overflow: hidden;
		cursor: pointer;
		opacity: 0.45;
		transition: opacity 200ms;
	}

	.filmstrip button:hover {
		opacity: 0.8;
	}

	.filmstrip button[aria-current='true'] {
		opacity: 1;
	}

	.is-film {
		position: absolute;
		right: 0.2rem;
		bottom: 0.1rem;
		font-size: 0.6rem;
		color: #fff;
		text-shadow: 0 0 3px #000;
	}

	.filmstrip img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	/*
	 * A pie rather than a bar: it reads as "a portion of a whole" at a size far
	 * too small for a bar to show anything, and it stays legible over whatever
	 * part of the photograph happens to be beneath it.
	 *
	 * `conic-gradient` with a hard stop — no blur, no easing — so the wedge edge
	 * is exactly where the number says it is.
	 */
	.zoom-progress {
		position: absolute;
		/* `right` and `bottom` are set inline, from the picture's own corner. */
		width: 2rem;
		height: 2rem;
		border-radius: 50%;
		pointer-events: none;
		background: conic-gradient(
			#ffffff 0 var(--progress),
			rgb(255 255 255 / 0.25) var(--progress) 100%
		);
		/* Reads on a white sky as well as a dark forest. */
		box-shadow:
			0 0 0 1px rgb(0 0 0 / 0.25),
			0 1px 6px rgb(0 0 0 / 0.35);
	}

	@media (max-width: 40rem) {
		.stage {
			padding: 0 0.5rem;
		}
		.arrow {
			display: none;
		}
	}
</style>
