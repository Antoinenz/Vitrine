# Changelog

What is new in each version of Vitrine. The newest is at the top.

## Unreleased

- **Captions** can be written while looking at a photograph or video, with several lines and room for a story. They are also what a shared link says about it.
- **Trackpads** work in an open photograph as they do elsewhere: pinch to zoom where the pointer is, two fingers to move around in it, and two fingers sideways for the next one. A mouse wheel zooms as before.
- **Download buttons say what they give** when the pointer is on them: the name of the file and its size.
- **Videos download at full size**, up to 4K, from collections with a watermark or without metadata. Visitors used to get the 1080p version.
- **Watermarked photographs keep all their colours** when they are downloaded.
- **Fixed:** only the first photograph opened could be zoomed. Going on to the next while zoomed in left that one stuck at the same size.

## 0.1.0

The first numbered version. Installs from before it have to be updated by hand once, as described in [upgrading](docs/CONFIGURATION.md#by-hand).

- **Updates from the gallery.** Site settings say whether there is a newer version, and one button changes to it. If it does not work, the old one comes back by itself.
- **Watermarks.** Words or a picture, made in the site settings and switched on per collection. Your originals are not changed.
- **Videos**, in the same collections as photographs, where ffmpeg is installed. The Docker image has it.
- **Accounts for other people**, by invitation from the site settings. An editor works on collections, and an admin on the site as well.
- **Originals in a bucket**, such as Cloudflare R2 or Amazon S3, for a server with little room. Off unless [set up](docs/CONFIGURATION.md#originals-in-a-bucket).
- **HEIC photographs**, straight from an iPhone.
- **Collection settings, reordering and captions** are on the collection's own page.
