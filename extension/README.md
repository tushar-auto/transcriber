# Media Grabber & Speed Helper — v0.4

A Chrome extension with two features:

1. **Grab Media** — a floating button on any page that fetches the direct
   media file behind a `<video>` element (bypassing page-level CORS via
   extension host permissions) and saves it to disk. Works on any site now,
   not just Box.
2. **Speed Helper** — lets the Tab Audio Transcriber page automatically set
   `playbackRate` on whichever tab is actually playing a video, so you can
   background-transcribe at 2x/3x speed without opening DevTools or watching
   the video yourself.

## Important: this replaces your old "Box helper" install

Because this version needs a **stable extension ID** (so the transcriber
page always knows who to talk to), it ships with a fixed `key` in
`manifest.json`. That gives it a new, permanent ID:

```
bdkoiigjbopdjjhkhpfmbddbiffkcngc
```

If you have the old v0.1 extension loaded, remove it from `chrome://extensions`
first (or just load this one alongside it — either is fine, they won't
conflict, but only this one will respond to the transcriber page).

## Install / reinstall

1. Unzip this folder somewhere permanent (don't delete it after installing —
   Chrome loads the extension from this location, and reloading requires it).
2. Go to `chrome://extensions`.
3. Turn on **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select this folder.
5. Confirm the extension's ID (shown under its name in the card) matches
   `bdkoiigjbopdjjhkhpfmbddbiffkcngc`. If your transcriber HTML has a
   different ID hardcoded, update it to match, or vice versa.

Whenever you edit any of these files, click the reload icon (⟳) on the
extension's card in `chrome://extensions` — Chrome does not auto-reload
unpacked extensions.

## Using Grab Media

1. Open any page and start playing the video (ensures `<video>` has a real
   source set).
2. Click the blue **"⬇ Grab Media"** button, floating bottom-right.
3. It fetches the full file directly and saves it to your Downloads folder
   as `grabbed-media-<timestamp>.<ext>`.
4. Drop that file into the **Upload File(s) / Batch** tab of the
   transcriber — no CORS involved at that point, it's a local file.

Still doesn't work for MediaSource (`blob:`) streams like Box's player — see
Known limitations below.

## Using Speed Helper (from the transcriber page)

This is driven entirely from the transcriber's UI — you don't interact with
the extension directly. In short: the transcriber page asks this extension
"which tabs currently have a video playing", you pick the right one from a
short list in the transcriber UI, and the extension sets that tab's playback
rate directly. No console, no manual paste.

**You can now just double-click the transcriber HTML file directly — no
local server needed.** There's one one-time setup step to enable that:

1. Go to `chrome://extensions`.
2. Find **Media Grabber & Speed Helper**, click **Details**.
3. Turn on **"Allow access to file URLs"**.

That's it — from then on, opening the transcriber page as a plain `file://`
page works, because the extension bridges the connection itself (via a
content script it injects into that page) instead of relying on the
browser's `externally_connectable` messaging, which never supports
`file://` origins no matter what.

If you'd still rather serve it over `http://localhost` (e.g. for other
reasons like avoiding `file://` fetch/CORS restrictions elsewhere in the
tool), that continues to work exactly as before — the transcriber page picks
whichever method matches how it was opened, automatically.

**Published site**: the transcriber is also live at
`https://stalwart-raindrop-3c8dbd.netlify.app/`, which is whitelisted in this
extension's `externally_connectable` list — Speed Helper works there the
same way it does on `localhost`, no `file://` bridge needed since it's a
real HTTPS origin. If the site ever moves to a different URL, that URL needs
to be added to `manifest.json`'s `externally_connectable.matches` too.

## Known limitations

- **Grab Media still can't fetch `blob:` (MediaSource) streams.** Box's
  segmented streaming falls into this. Speed Helper is the practical
  workaround for that case — you're not trying to download the file, just
  fast-forward playback for transcription.
- **Video-tab detection is playback-based, not a fixed target.** The
  extension only knows about a tab while a `<video>` in it is actively
  playing (or was in roughly the last 10 seconds). If the video is paused
  when you check the list, that tab won't show up — press play first, then
  refresh the list in the transcriber page.
- **Very large files (Grab Media).** The whole file is held in memory as a
  `Blob` before saving. Fine for lecture-length audio/video; extremely large
  files could be slow/memory-heavy.
