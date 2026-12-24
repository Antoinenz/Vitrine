# TODO

A working list. The [roadmap](ROADMAP.md) says where Vitrine is going and why;
this says what to pick up next.

Items carry what is already known about them, so the next person to start one
doesn't have to rediscover it. Anything with a measurement next to it was
measured, not guessed.

- [Next](#next)
- [Motion and performance](#motion-and-performance)
- [Uploading and management](#uploading-and-management)
- [Storage and installation](#storage-and-installation)
- [Protecting work](#protecting-work)
- [Housekeeping](#housekeeping)
- [Decisions waiting on a person](#decisions-waiting-on-a-person)

## Next

- [x] ~~**Admin UI overhaul**~~ — stages 1–5 of
      [design/admin-ui.md](design/admin-ui.md) are done and deployed: the trash,
      creating and renaming in place, the context menu and visibility, reorder,
      and photo selection with the bulk-action ribbon.

- [x] ~~**The motion customiser**~~ — built: **Motion** in the footer opens a
      devtools-style panel of live sliders, saved per install. Signed in, cursor
      motion is damped (half by default, tunable). **Next on this: tune it.**
      Export the values that feel right and they become the shipped defaults.

- [ ] **Properties, folded in.** The context menu's "Properties" still opens
      the old `/admin/collections/[id]` page. Description, address, password,
      metadata fields and download settings should move into the gallery, and
      the route go. Needs a design conversation first.

- [x] ~~**Uploading needs failure handling.**~~ An upload now survives a reload,
      a closed tab, a dropped connection, a server restart, an expired session
      and a full disk. How is in
      [architecture](ARCHITECTURE.md#an-upload-is-finished-when-the-server-says-so)

## Motion and performance

**The reported stutter is fixed, and the cause was not in this repository.**

A browser extension that hooks every image's `load` event was running 150–300ms
of JavaScript per photograph. Removing it made the gallery, in the reporter's
words, "smooth as butter". The trace put the six seconds after returning to a
backgrounded tab at 4,659ms of JavaScript, 197 dropped frames and **23ms of
raster** — so every rendering-side theory below was wrong, including two I was
confident about. Documented for other people's browsers in
[configuration → troubleshooting](CONFIGURATION.md#troubleshooting).

Shipped along the way, each justified on its own terms rather than by the
stutter:

- [x] Ambient sway stops when the tab is hidden — no reason to animate what
      nobody is looking at
- [x] The grid holds back everything but the photographs in flight until the
      arrival lands, on a collection's first opening
- [x] The hover warm fetches the image the destination will actually show. It
      had been fetching a 1280px JPEG in place of a 640px WebP, on the strength
      of a comment asserting the two pages requested identical URLs; measured
      overlap was zero of nine. Click to hand-over went from ~1776ms to ~1010ms

Still open, but now known to be small:

- [ ] **Frames dropped while the destination page is built.** Around 13 frames
      over 25ms on a 4×-throttled CPU. Real, but an order of magnitude below
      what the extension was costing, and nobody has complained about it. Do not
      start here.

- [ ] **Idle compositor cost on the artist page.** Every visible card runs an
      infinite GSAP `rotation` tween — a main-thread write and a composite per
      card per frame, a few percent of GPU while the page sits still. Worth
      trying: a CSS `@keyframes` animation on the independent `rotate` property,
      which runs on the compositor with no main thread at all, and does not
      collide with GSAP's `transform`. `resetTilt` would have to neutralise it
      before the transition measures anything.

- [ ] **The flight still waits on `decode()` with an 800ms cap.** Much less
      often now the right image is warmed, but a cold connection still parks the
      ghosts. Consider starting the flight immediately and gating only the
      hand-off.

**Before optimising anything here, take a trace.** `scripts/trace-report.mjs`
streams a saved DevTools profile and attributes JavaScript by owning script. The
first two diagnoses on this problem were reasoned rather than measured, and both
were wrong.

## Uploading and management

- [x] ~~Deleting a photograph destroyed it immediately.~~ Photographs go to the
      trash like collections, with restore, purge and the same retention

- [x] ~~Photographs only appeared after a reload.~~ The page asks again every two
      seconds while something is being processed. Not during the transfer itself,
      because a refresh that fails reloads the page and would lose the queue

- [x] ~~Dropping a folder did nothing.~~ Folders are read, subfolders included,
      and the collection is named after the folder

- [x] ~~A dropped connection, a full disk or a reload lost the rest of an
      upload.~~ Waiting files are kept in the browser and carried on with. A file
      `sharp` cannot decode is counted on the collection's page and explained in
      the workbench
- [ ] A single file starts again from its first byte. Sending it in pieces would
      matter for very large scans on a poor connection, and would also get past a
      proxy's limit on one request, which is 100 MB on Cloudflare's free plan
- [ ] Renaming a collection's address while photographs are on their way to it
      makes the rest fail with "Collection not found". They address it by slug
- [ ] HEIC, which is refused with an explanation: the `sharp` npm installs is
      built without the codec. An iPhone converts to JPEG by itself when choosing
      photographs, so this is about files copied from one
- [ ] Collection and photo management is thin and awkward in places — being
      replaced wholesale, see [design/admin-ui.md](design/admin-ui.md)
- [x] ~~No interface for reordering collections.~~ Drag to reorder, from the
      context menu. The first drag seeds every sort key from the order on screen
      before switching the gallery to custom order

## Storage and installation

- [ ] Make storage an interface rather than a filesystem path, as the
      prerequisite for S3/R2
- [ ] A cloud-hosted install path for photographers with nowhere to run Docker
- [ ] Keep "your work is yours and you can take it with you" true through that
      change — today `DATA_DIR` is the whole backup surface, which is a virtue
      worth not losing

## Protecting work

- [ ] Video, in the same collections as photographs
- [ ] Automatic watermarking at rendition time, so originals stay clean
- [ ] Download protection, with its ceiling stated honestly in the docs: a
      browser cannot display an image the viewer cannot keep

## Housekeeping

- [x] ~~Trashed collections went on serving their photographs.~~ `/i/…` and
      `/api/photos/…/download` joined `collections` to check access but not
      `deleted_at`, so the page 404'd while the images and originals did not.
      The guard test now covers joins as well as direct queries

- [x] ~~The viewer showed a 1280px JPEG until zoomed.~~ It opens on the WebP the
      grid has already loaded and replaces it with the largest rendition as soon
      as that arrives, zoomed or not

- [x] ~~The viewer was laid out wider than the window in Safari.~~ Every browser
      test ran in Chromium, so nothing noticed. `e2e/safari.e2e.ts` runs in WebKit

- [ ] `viewer.e2e.ts` "a modified click still opens a real tab" fails roughly one
      run in three. Pre-existing, and hardened twice already — first for clicking
      through the arrival animation, then for a background tab that stays on
      `about:blank`. What times out now is `context.waitForEvent('page')`, so the
      popup is never created at all. Passes alone every time

- [x] ~~`docs/screenshots` was 13 MB of full-resolution PNGs shown at 380px.~~
      1200px WebP
- [x] ~~The e2e sign-in occasionally fails and passes on a re-run.~~ Found: the
      login form bound the email with `value`, which Svelte re-applies during
      hydration, discarding anything typed or autofilled before the JavaScript
      arrived. Not a test problem — a password manager would hit it too. Fixed
      with `defaultValue`. Both earlier theories (rate limiting, a slow machine)
      were wrong, and the thing that settled it was the page state captured at
      the moment of failure: email empty, password full, no error shown

## Decisions waiting on a person

Not blocked on effort — blocked on someone deciding.

- [ ] **Collaborator accounts.** A second login for a trusted person: a small
      group sharing one gallery, or a friend helping with setup. The database
      carries `owner_id` throughout, so this is a permissions and routing
      question rather than a migration. It needs a clear answer to "who can do
      what" before any of it is built.

- [ ] **Signing in from more than one address.** `ORIGIN` is a single value, so
      sign-in works only at the configured address while browsing works from
      anywhere — reaching the gallery over both Tailscale and a public domain
      means picking one to administer from. Lifting it needs
      `csrf.trustedOrigins`, which is build-time configuration, **plus**
      per-request protocol detection. The proxy-header shortcut does not work:
      with `PROTOCOL_HEADER` set, a request arriving without that header is
      treated as HTTPS, which rejects a plain-HTTP sign-in from a LAN address.
