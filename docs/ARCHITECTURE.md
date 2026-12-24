# Architecture notes

Decisions that aren't obvious from reading the code, and the reasoning behind them.

## No native SQLite dependency

The database layer runs on Node's built-in `node:sqlite` rather than `better-sqlite3`.

The native package's prebuilt binaries need a newer glibc than Debian 12 or `node:24-bookworm` ship, and falling back to a source build requires a C++ toolchain — unreasonable friction for an app whose whole premise is that you can install it yourself. A small shim (`src/lib/server/db/sqlite-shim.ts`) adapts the built-in module to the interface Drizzle's synchronous driver expects, keeping transactions and savepoints with zero native dependencies.

This is why `npm install` needs no compiler.

## The processing queue lives in the database

`photos.status` _is_ the queue. A crash mid-encode doesn't lose work: anything left `processing` is picked up again at startup.

Requiring Redis to resize images would be the heaviest operational cost in an app meant to run on a cheap VPS — a second service to install, monitor and back up, for a job that one process can do.

## An upload is finished when the server says so

Sixty photographs take minutes to send, and in that time a laptop sleeps, a tunnel drops, a tab gets closed or a session runs out. None of that should leave the artist working out which ones arrived. Four things together see to it, all in `src/lib/upload`:

- **Waiting files are copied into IndexedDB.** A page can't ask again for a file it was handed, so without a copy a reload loses it. The next page to open takes over what is left. A tab holds a Web Lock while it is alive, which is how another one knows to leave its uploads alone, and how it is told when they are free.
- **Every upload carries an id, which becomes the photograph's.** If the connection drops after the file is stored and before the answer arrives, the browser can only send it again. The server recognises the id and answers as it would have the first time, so sending twice is always safe and nothing needs to be careful about it.
- **A large file arrives in pieces**, into one file on the server that only ever grows. Its size is all there is to know about how far along it is, so after any interruption the browser asks for that and goes on from there. The last request is the same one a small file is sent with, without a body.
- **A failure is one of four things** (`failure.ts`): the server isn't there, so wait for it; something passed, so try again shortly; it would be the same for every file, so stop and say so once; or it's about this file. Only the last is shown as a failed photograph.

Copies are removed as each photograph arrives, on Cancel, and on signing out. A private window may refuse to store files. Uploading still works there, but a reload loses what was left, which is why leaving the page always asks first.

## An original is wherever it is found

Originals can be kept in a bucket. Which ones are is not written down anywhere: `originals.ts` looks on the disk, and then in the bucket. So there is no record that can be wrong, moving them can stop at any point, and a gallery can change its mind in either direction while people are looking at it.

An upload never waits for the bucket. It is answered once it is safe on the disk, and moved after its renditions are made (`moving.ts`). Sending it on within the request would have made the browser wait for two uploads instead of one, longer than some proxies allow, and a bucket that was away for a minute would have refused photographs.

Renditions stay on the server. They are what visitors wait for, there are a dozen for every original, and they can be made again. Keeping them near is worth more than the space.

Two details carry the weight. A file is named after its own checksum, which is sent along, so the bucket itself refuses one that arrived damaged, and one that comes back damaged is noticed. And a file that something is reading is not removed until it has finished, because ffmpeg opens it by name more than once.

## A video is a photograph that also plays

One table, one queue, one order. A video has a poster, taken a second in, and everything that shows a photograph shows that: the stack, the grid, the filmstrip, the link preview. Only the viewer knows more, and puts the film in the poster's place when it is asked to.

The film is made by ffmpeg, which is a separate program and not a dependency. Bundling one would treble the size of an install for people who only have photographs. Without it, videos are refused as they are sent, which is when the artist is there to read why.

It is served by a route of its own because of ranges. A player asks for the file a piece at a time, and Safari will not play one that cannot be had that way.

## Everyone works on the owner's gallery

There is one owner, which the database enforces, and everything belongs to them. Other accounts have a role and own nothing. So the guards that check what somebody may do hand back the _owner_, not whoever asked, and every query is scoped the same way it was when there was only one account.

An editor can do nothing that cannot be undone. That is the whole rule for what goes to which role, and it is why the trash matters more with two people than it did with one.

## Ordering uses fractional keys

Dragging a photograph to a new position rewrites one row rather than renumbering the collection. Keys are strings ordered lexically, and a new key is generated _between_ its neighbours.

## Collections are dated by their photographs

A collection's position on the artist page comes from the latest capture date among its photographs, not from when it was uploaded — otherwise a series shot in 2019 and scanned last week outranks this year's work.

Three levels, in order of trust: an explicit date the artist set, the newest EXIF capture date in the collection, then the creation date for photographs carrying no EXIF at all.

The subtlety is that `takenAt` is an ISO string inside a JSON column while the other two are integers, so it must be converted to epoch milliseconds before they can share a `coalesce`. Comparing a string to an integer would not error — SQLite sorts every integer below every string, so the gallery would quietly split into two blocks. That conversion is why the ordering lives in its own module with a test against a real database.

## The collections table has one reader

Every read of `collections` lives in `lib/server/collections.ts`, and a test
fails the build if the table is queried anywhere else. The rule exists because a
trashed collection has to vanish from nine read paths written at nine different
times, and the cost of missing one is not a stale listing — it is work the
artist believes they deleted, still served at a URL a client may already hold.

The first version of the rule banned `from(collections)` and missed three
queries that reached the table sideways, through `innerJoin`, to check access
while selecting something else. Those served every rendition and every original
of a trashed collection to anyone holding a photograph id, which the page
publishes in `data-photo`.

Queries like that cannot move into the module — the collection is not what they
select — so they follow a second rule instead: join it if you must, but say
`notTrashed` while you do, and the same test enforces that.

Photographs get a weaker version of the same idea, because thirty queries across
an upload, a processing state machine and reordering do not reduce to five
shapes. `photo-store.ts` owns what is shared, and any other file querying the
table must mention `photoNotTrashed`. That proves the question was asked and
nothing more — which is worth stating plainly, since the same join-shaped hole
opened in both files and was found by an end-to-end test rather than by either
guard.

## Nothing is deleted by one click

Collections and photographs both carry `deleted_at`. Discarding sets it and
releases what the row was holding — a collection gives up its slug, a
photograph gives up being the cover — and a purge, thirty days later or on
request, is the only thing that removes rows and files.

Permanent deletion lives in one function per table and refuses anything not
already in the trash, so there is no path from a mis-click to unrecoverable
loss that does not pass through a second, separate decision.

A trashed row still counts as a reference to its stored file. Originals are
content-addressed and shared between collections, so unlinking one while a
trashed row still needs it would leave nothing to restore.

## An update is somebody else's job

A server cannot replace itself. Something has to be there while it is not, to notice that the new version does not work and to put the old one back. So `launcher.js` starts the server as a child and stays: it changes one version for another, waits for the front page to answer, and undoes the change if it does not.

The server does everything that can be done while it is still running. It downloads the release, checks the signature and the sum, unpacks it, and only then asks the launcher to change over.

New versions go in `DATA_DIR/versions`, not on top of what was installed. `DATA_DIR` is the one place every install can write to and keeps, whether it is a volume in Docker or the only writable directory of a locked-down service. It also means an update never has to be undone file by file.

The database is copied while neither version has it open, because migrations only run forward and the old version should get back the one it knew. Which change is under way is written down before it starts, so a power cut in the middle is undone at the next start.

Releases are signed with an Ed25519 key that is not on the machine they are downloaded from. A sum from the same place as the file proves only that it arrived whole.

The launcher is the one part an update does not replace, which is why it is small and uses nothing but Node.

## Metadata is an allow-list

A field is published only by being named, so adding a newly extracted EXIF tag can't leak it by default. Location is withheld unless deliberately enabled.

Served renditions are re-encoded and carry no metadata at all, whatever the display settings say — the displayed fields come from the database, not from the file the visitor downloads.

## Session lifetime is sent as a duration

The cookie carries `Max-Age`, not an absolute `Expires`.

`Expires` is a date written by the server and judged against the _browser's_ clock. When the two disagree by more than the session lifetime, the browser is handed a cookie already in its own past and discards it on arrival — and sign-in then fails silently, because from the server's side the login succeeded and there is nothing to log.

`Max-Age` is counted by the browser from the moment the response lands, so a constant offset between the clocks cancels out. The database keeps the absolute expiry; server-side validation is judged against the clock that wrote it.

## The `Secure` flag follows the request scheme

Set unconditionally in production, it breaks sign-in over plain HTTP — which is how a self-hosted install is usually first reached, on a LAN or a Tailscale address. The browser discards the cookie and the login form simply reappears.

Following the request scheme keeps the flag on wherever it can do its job and off where it would only break sign-in. Behind a TLS-terminating proxy this resolves itself: production requires `ORIGIN`, and the scheme is read from it, so setting `ORIGIN=https://…` is already enough. `PROTOCOL_HEADER=x-forwarded-proto` only matters if you run without `ORIGIN` — and note that a request arriving _without_ that header is then treated as HTTPS, which will reject a plain-HTTP sign-in from a LAN address.

## Transitions capture, then claim

Opening a collection animates its photographs from the stack into the grid across a real navigation, not inside a modal. The stack is captured into a fixed overlay on click; the arriving page claims that overlay and animates it into place.

Every capture must therefore be either claimed or cleaned up. Navigate away before the destination mounts and nobody claims it, so a capture also arms its own expiry, and arriving at a route that cannot play one cancels it. Without both, an unclaimed grid of photographs can be left floating above the gallery.

## Motion is read when it plays

Every tunable value in the gallery's motion — tilt, magnet, sway, flight length, the reorder shake — is described once in `src/lib/motion/tuning.ts`, with its default, range, unit and a line saying what it does. The motion customiser builds its sliders from that list, the server validates saved values against it, and the export writes defaults back out from it, so a value added there appears in all three with nothing else to remember.

The motion modules read those values from a shared live object (`live.svelte.ts`) when they animate, never from constants captured at load. Two kinds of consumer need more than that. `gsap.quickTo` fixes its duration and curve when it is created, and the idle sway is an infinite tween with its angle baked in, so the stack hover subscribes to changes and rebuilds both. And the values CSS owns — the hover fan, the reorder shake — are custom properties on the root, set from the layout's data on the server so the first paint is already right, and from the live object in the browser so a slider moves them.

Stored values are **overrides**, not the full set: only what the operator changed. Saving everything would freeze today's defaults into any install that once pressed Save, so a default improved later would never reach the values they never touched.

The live object is never written on the server. Module state there is shared by every request the process serves.
