# Configuration

Every setting Vitrine reads, what it does, and the handful that actually matter.

If you just want a gallery running, the [quick start](../README.md#quick-start) covers it — you need three variables. Everything below is for when you want something specific.

- [The three that matter](#the-three-that-matter)
- [Storage](#storage)
- [Uploads](#uploads)
- [Image processing](#image-processing)
- [Sessions](#sessions)
- [Server](#server)
- [Running behind a proxy or tunnel](#running-behind-a-proxy-or-tunnel)
- [Low-powered hardware](#low-powered-hardware)
- [Backups](#backups)
- [Upgrading](#upgrading)
- [Troubleshooting](#troubleshooting)

## The three that matter

| Variable         | Default | Notes                                                                                                                                                                                 |
| ---------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ORIGIN`         | —       | The URL visitors actually type, scheme and port included. Required in production. Get this wrong and browsing works while signing in fails — see [troubleshooting](#troubleshooting). |
| `ADMIN_EMAIL`    | —       | Read only on first boot, while no account exists. Ignored afterwards.                                                                                                                 |
| `ADMIN_PASSWORD` | —       | Same. Must be 12+ characters in production. You are asked to change it at first sign-in, so it never stays valid.                                                                     |

Once your account exists, `ADMIN_EMAIL` and `ADMIN_PASSWORD` do nothing. Leaving them in `docker-compose.yml` is harmless but pointless; removing them is tidier.

## Storage

| Variable       | Default      | Notes                                                                           |
| -------------- | ------------ | ------------------------------------------------------------------------------- |
| `DATA_DIR`     | `./data`     | Database, original uploads and generated renditions. Your whole backup surface. |
| `DATABASE_URL` | `vitrine.db` | A relative path resolves inside `DATA_DIR`. Absolute paths are used as given.   |

`DATA_DIR` holds three things that are yours: `vitrine.db`, `originals/` (your uploads, untouched) and `derivatives/` (the resized, re-encoded versions actually served). Once you have updated from the settings page it also holds `versions/` and `backups/`; see [upgrading](#upgrading). There is no external service and no second datastore, unless you ask for one.

### Originals in a bucket

Originals are most of what a gallery weighs, and hardly ever read. They can be kept in anything that speaks S3 instead of on the server: Cloudflare R2, Amazon S3, Backblaze B2, or something of your own.

| Variable               | Default                  | Notes                                                                                     |
| ---------------------- | ------------------------ | ----------------------------------------------------------------------------------------- |
| `S3_BUCKET`            | —                        | The bucket's name. Setting it is what switches this on.                                   |
| `S3_ACCESS_KEY_ID`     | —                        | A key that may read, write, delete and list in that bucket, and preferably nothing else.  |
| `S3_SECRET_ACCESS_KEY` | —                        | Its secret.                                                                               |
| `S3_ENDPOINT`          | Amazon's, for the region | Everybody else's. For R2, `https://<account id>.r2.cloudflarestorage.com`.                |
| `S3_REGION`            | `auto`                   | Right for R2. Amazon wants the real one, such as `eu-west-1`.                             |
| `S3_PREFIX`            | —                        | In front of every name, such as `gallery/`, for a bucket that has other things in it too. |

Keep the bucket private. Visitors never talk to it: a download passes through the gallery, which decides who may have it.

**What moves.** An upload still lands on the server first, and goes to the bucket once its renditions are made. If the bucket is away, it waits here and is tried again. Originals from before stay where they are until you press the button under **Storage** in the site settings. An original only leaves the server once the bucket has confirmed that it has all of it.

**What stays.** The database, the renditions and the films, so the gallery is as fast as before and goes on working when the bucket does not. Only downloads of originals need it. So does making renditions again, after a change of watermark for example, which fetches every photograph it concerns.

**Going back.** Press the button that brings them back, wait until it says that all of them are on this server, then take the variables away and restart. The bucket is left as it is, for you to empty.

One file may be up to 5 GB, which is as much as a bucket accepts at once.

## Uploads

| Variable          | Default | Notes                                                           |
| ----------------- | ------- | --------------------------------------------------------------- |
| `MAX_UPLOAD_MB`   | `100`   | Largest single file accepted. Raise it for large scans or raws. |
| `MAX_VIDEO_MB`    | `2048`  | The same for a video.                                           |
| `BODY_SIZE_LIMIT` | `512M`  | The HTTP body ceiling. See below.                               |

**`BODY_SIZE_LIMIT` is a trap worth knowing about.** The underlying server defaults it to 512kb, which rejects every realistic photo upload with an opaque `413` and no explanation. The Docker image already sets it to `512M`, so you only need to think about it if you run outside Docker.

Files over 32 MB are sent in pieces of that size, so a proxy that allows one piece allows any file. Everything below that is one request.

A reverse proxy in front needs its own limit raised to match:

```nginx
client_max_body_size 64m;
```

Caddy has no request body limit by default and needs nothing.

## Image processing

| Variable             | Default     | Notes                                                                         |
| -------------------- | ----------- | ----------------------------------------------------------------------------- |
| `IMAGE_FORMATS`      | `avif,webp` | Rendition formats, most-preferred first. Browsers get the first they support. |
| `WORKER_CONCURRENCY` | `2`         | Photographs encoded in parallel. The main lever on peak memory.               |

Every upload is resized to a fixed ladder of widths — 320, 640, 1280, 2048 and 3840 pixels — in each format you list, plus its own full width when that falls well between two of them. That ladder is not configurable; it is chosen to cover a thumbnail through a 4K display without generating renditions nobody requests.

Each worker holds a decoded bitmap plus its encode buffers, so `WORKER_CONCURRENCY` multiplies memory use during a bulk upload. On a machine with 1–2 GB of RAM, leave it at `2` or drop it to `1`.

HEIC photographs are decoded one at a time whatever this is set to. A 48-megapixel one takes about 600 MB while it is being opened, and gives it back straight afterwards.

## Video

| Variable      | Default  | Notes                                                                           |
| ------------- | -------- | ------------------------------------------------------------------------------- |
| `FFMPEG_PATH` | `ffmpeg` | Where ffmpeg is, if it is not on the `PATH`. `ffprobe` is looked for beside it. |

Videos need [ffmpeg](https://ffmpeg.org). The Docker image has it. Elsewhere, install it with the system's package manager (`apt install ffmpeg`) and restart Vitrine. Without it everything else works, and an uploaded video is refused with a message that says why.

MP4, MOV, WebM and MKV are accepted. Visitors are sent an MP4 of at most 1080p, with the place and everything else the camera wrote into it left out. HDR is brought down to ordinary brightness, so that it does not look grey on screens without it. A file that is already right is copied instead of being made again, so it loses nothing.

Videos are made one at a time, at a low priority, and photographs go past them in the queue. Expect somewhere between half and five times the length of the video, depending on the machine. The original is kept as well, so a video takes its own size on disk plus up to 60 MB for each minute.

A 4K HDR video takes about 600 MB of memory while it is being made, on top of the gallery's own. If systemd limits the service's memory, allow for that and add `OOMPolicy=continue` to the unit. Otherwise running out stops the gallery, and not only the video. A video that stops the server twice is given up on, and says so.

### Downloading them

Visitors download the original, one at a time or in the ZIP. Where the collection has a watermark or removes metadata, they get a copy made for that instead, once everything else has been processed:

- **Metadata removed:** the same picture and sound in a new file, so nothing is lost. It takes seconds.
- **Watermark:** made again as high-quality H.264 at its own size, up to 4K. HDR is brought down to ordinary brightness. Expect ten to twenty times the length of a 4K video. It gives way to anything you upload meanwhile, and starts again afterwards.

Until a copy is ready, visitors get the 1080p film, and you see on the collection's page that it is being made. Copies are about as large as the originals, and are removed when the downloads are switched off.

The watermarked copy of a 4K video takes about 800 MB of memory, or 1.1 GB when it is HDR, on top of the gallery's own. With less than that, visitors keep getting the film. After three failures it is left at that; switching the collection's downloads off and on tries again.

## People

Site settings → People, which only the owner sees, makes an invitation: a link that lets one person choose their own email and password. It works once, for seven days. Vitrine sends no email, so pass it on however you like.

|                                                             | Editor | Admin | Owner |
| ----------------------------------------------------------- | ------ | ----- | ----- |
| Collections and photographs: add, arrange, change, download | ✓      | ✓     | ✓     |
| Move to the trash, and restore from it                      | ✓      | ✓     | ✓     |
| Delete for good                                             |        | ✓     | ✓     |
| Profile, watermark, footer, legal pages, motion             |        | ✓     | ✓     |
| Update Vitrine                                              |        | ✓     | ✓     |
| Invite people, change what they may do, remove them         |        |       | ✓     |

Everyone with an account sees private collections, and downloads originals without a watermark. Everything belongs to the owner, whoever added it, so removing somebody removes nothing from the gallery.

Somebody who forgets their password can be removed and invited again.

## Sessions

| Variable           | Default | Notes                           |
| ------------------ | ------- | ------------------------------- |
| `SESSION_TTL_DAYS` | `30`    | How long a sign-in stays valid. |

Sessions slide: using the gallery past the halfway point renews them, so an artist who visits weekly is never signed out. An abandoned session still ages out on schedule.

## Server

| Variable   | Default      | Notes                                                                |
| ---------- | ------------ | -------------------------------------------------------------------- |
| `PORT`     | `3000`       |                                                                      |
| `HOST`     | `0.0.0.0`    | Bind address. Set `127.0.0.1` if only a local proxy should reach it. |
| `NODE_ENV` | `production` | Set by the Docker image. Enforces the 12-character password minimum. |

## Running behind a proxy or tunnel

Cloudflare Tunnel, nginx, Caddy, Traefik — the rule is the same. **`ORIGIN` must be the public URL your browser shows**, not the address the proxy forwards to:

```sh
# The gallery listens on localhost:3000, but visitors arrive at:
ORIGIN=https://gallery.example.com
```

Point it at the internal address and the gallery still browses perfectly — every page, every image — while signing in fails with a bare `403 Forbidden` in the network tab and nothing on the page.

**`ORIGIN` is a single value.** SvelteKit rejects form submissions whose `Origin` header doesn't match it, so browsing works from anywhere but signing in only works at the configured address. If you reach your gallery both over Tailscale and at a public domain, pick the one you'll administer from. SvelteKit's `csrf.trustedOrigins` allow-list would lift that restriction, but it is **build-time** configuration and so can't be set through an environment variable on a prebuilt image.

## Low-powered hardware

On a Raspberry Pi or a 1 vCPU VPS, set:

```sh
IMAGE_FORMATS=webp
WORKER_CONCURRENCY=1
```

AVIF compresses better than WebP but costs seconds of CPU per rendition, which is painful when you drop 200 photographs at once. WebP alone is a large speed-up for a small size penalty.

Nothing is lost by changing your mind later: delete `derivatives/` and restart, and every rendition is generated again from the untouched originals.

## Watermark

Made in the site settings (words, or a picture with a see-through background) and switched on for each collection in its own settings. There is one watermark for the whole site.

It goes on every rendition 640 pixels wide or more, and on what visitors download from that collection, which is at full size. Your originals are never changed, and what you download yourself while signed in does not carry it.

Switching it on, changing it or removing it makes the renditions again from the originals, a photograph at a time and behind anything you are uploading. The gallery stays up while that happens, showing each photograph as it was until its new files are ready. Reckon on a few seconds for each photograph on a small server. If a CDN sits in front of the gallery, an address somebody already had can go on showing the picture without its watermark for up to an hour.

A watermark says whose a photograph is and makes careless copying less useful. It does not stop somebody determined from removing it.

## Backups

`DATA_DIR` is the entire backup surface — database, originals and renditions. There is no external service and no second datastore.

Unless your [originals are in a bucket](#originals-in-a-bucket). Then you need both: the bucket has the photographs, and `vitrine.db` has everything that makes them a gallery. A bucket is not a backup of itself either. Whatever deletes a photograph deletes it there too.

The default `docker-compose.yml` stores it in a **named volume**, so there is no `./data` folder on the host to copy. Compose prefixes volume names with the project — usually the folder name — so the volume is `vitrine_vitrine-data`, not `vitrine-data`. Check yours first, because naming the wrong one silently mounts a new empty volume and hands you an empty archive:

```sh
docker volume ls | grep vitrine
```

Then stop the container and archive it:

```sh
docker compose stop
docker run --rm \
  -v vitrine_vitrine-data:/data:ro \
  -v "$PWD":/backup \
  alpine tar czf /backup/vitrine-$(date +%F).tar.gz -C /data .
docker compose start
```

Confirm it isn't empty before trusting it:

```sh
tar tzf vitrine-$(date +%F).tar.gz | head
```

If you would rather have the files sitting in a directory you can see and rsync, swap the volume for a bind mount in `docker-compose.yml`:

```yaml
volumes:
  - ./data:/data # instead of  vitrine-data:/data
```

Then a backup is just `tar czf backup.tar.gz data/`, and you can drop the `volumes:` block at the bottom of the file.

Copying while the container runs usually works but can catch the database mid-write; stopping first is a few seconds well spent. If you only have room for one thing, keep `vitrine.db` and `originals/` — `derivatives/` regenerates itself from the originals, and `versions/` can be downloaded again.

## Upgrading

### From the gallery

**Site settings → Updates** says which version you have and whether there is a newer one. **Update** downloads it, checks that it is genuine, copies the database and restarts into it. The gallery is away for a few seconds. If the new version does not start, or does not answer, the old one comes back by itself with the database as it was, and the page says what went wrong.

This works in Docker and on an ordinary Linux server (x86-64 or ARM64, with glibc), as long as the server was started with `launcher.js`. The Docker image does that. To run it yourself:

```sh
node launcher.js
```

New versions are kept in `DATA_DIR/versions` and copies of the database, from just before each update, in `DATA_DIR/backups`. What you installed to begin with is never changed. The launcher starts whichever is newer, so pulling a newer version by hand still works. The copies cover the database only: they are for undoing an update, not a replacement for a [backup](#backups).

**Going back to an older version** later on: stop the server, delete `DATA_DIR/versions`, replace `vitrine.db` with the copy from `DATA_DIR/backups/before-<version>` (deleting `vitrine.db-wal` and `vitrine.db-shm`), and start it again. Anything you changed in between is lost.

The gallery asks GitHub what the newest version is only while you have the site settings open, at most once an hour. It sends nothing about you or your gallery.

| Variable            | Default                   |                                                                    |
| ------------------- | ------------------------- | ------------------------------------------------------------------ |
| `UPDATE_FEED`       | Vitrine's GitHub releases | Where to look. `off` never looks, and hides the button.            |
| `UPDATE_PUBLIC_KEY` | Vitrine's own             | The Ed25519 key releases are signed with. For a fork with its own. |

### By hand

```sh
git pull
docker compose up -d --build
```

Migrations apply automatically at startup and only run forward, so take a backup first.

## Troubleshooting

**Signing in returns `403 Forbidden`.** Almost always `ORIGIN` not matching the address in your browser's URL bar. The origin check runs before any code that could explain itself, which is why the page shows nothing. See [running behind a proxy or tunnel](#running-behind-a-proxy-or-tunnel).

**Uploads fail with `413`.** `BODY_SIZE_LIMIT` outside Docker, or a reverse proxy's own body limit. See [uploads](#uploads).

**Uploading stops and says the server's disk is full.** An upload is refused once less than 256 MB would be left, because the photograph's renditions and the database need room too. Free some space and press **Try again**: nothing already uploaded is lost, and the rest are waiting.

**Signing in appears to do nothing, with no error.** The browser is discarding the session cookie. Two known causes: a `Secure` cookie served over plain HTTP, and a server clock far enough out that the cookie arrives already expired. Both are handled now — the flag follows the request scheme, and lifetime is sent as a duration rather than an absolute date — but if you see it, check `date` on the server.

**Photographs stay pending.** The worker picks up anything stranded at startup, so restart first. If they fail repeatedly, the file may be a format `sharp` can't decode.

**The gallery feels janky — check your browser extensions first.**

A gallery is an unusually hostile page for extensions that attach to images: right-click image tools, downloaders, reverse-image-search helpers, ad blockers with heavy image rules. They hook every `<img>` on the page, and here there is nothing but images.

One such extension was measured running **150–300ms of JavaScript per photograph**, on each image's `load` event. That is enough to make the stacks stutter every time images load — which is to say when a collection is opened, and again when you return to a tab the browser has unloaded images from. The signature is distinctive: rough while photographs are arriving, perfectly smooth once they have, rough again on the next collection.

Test it in an incognito window, where extensions are disabled by default. If it's smooth there, it's an extension, not the gallery.

Two things that make this hard to spot. It follows you across machines if your browser syncs extensions, so "it's slow on my other computer too" doesn't rule it out. And a CPU profile is little help — the work looks like idle time attributed to nothing. `scripts/trace-report.mjs` reads a saved DevTools performance trace and attributes JavaScript by owning script, which is what identified it.
