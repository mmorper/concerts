# Morperhaus Video Project

HyperFrames-based video production workspace. The pilot is the project at the top level; each later video is a project of its own in `compositions/`.

## Directory layout

```
video/
├── README.md                        this file — project pattern
├── CLAUDE.md                        agent-specific instructions
├── AGENTS.md                        pointer to CLAUDE.md
├── hyperframes.json                 HyperFrames config
├── meta.json                        project metadata
├── index.html                       master composition (the "root" video)
├── assets/                          shared assets (flat, reusable across videos)
│   ├── album-*.jpg
│   ├── artist-*.jpg
│   └── venue-*.jpg
├── compositions/
│   └── {video-slug}/                per-video source data
│       ├── payload.json
│       └── build-payload.mjs
├── scripts/
│   └── render.mjs                   render wrapper (renames output per convention)
└── renders/
    └── YYYYMMDD-{video-slug}.mp4    naming convention for all deliverables
```

## How to render

This section, "Assets" and "Per-video source folders" describe the pilot, `index.html`. A later video has its own project and render script: see "More than one video".

Use the wrapper (not `hyperframes render` directly) so the output lands with the correct filename:

```bash
cd video
node scripts/render.mjs --slug {video-slug}              # high quality (default)
node scripts/render.mjs --slug {video-slug} --quality standard   # faster iteration
```

The wrapper runs `npx hyperframes render` and renames the resulting MP4 to `YYYYMMDD-{video-slug}.mp4`. Slug must be kebab-case (the wrapper rejects anything else). Use the folder name under `compositions/`; the wrapper does not check that the folder exists, but it refuses a video that has its own project.

## Conventions

### Slugs

Kebab-case, lowercase, matches the artist/subject's URL slug style (same as the main site's post URLs). Examples:
- `social-distortion-thread`
- `depeche-mode-archive`

The slug is used in three places and should be identical across all:
1. Source folder: `compositions/{slug}/`
2. Render filename: `YYYYMMDD-{slug}.mp4`
3. The `--slug` argument to `render.mjs`

### Assets

Shared across all videos. Flat structure inside `video/assets/`. Named by type + subject:
- `album-{artist-slug}.jpg`
- `artist-{artist-slug}.jpg`
- `venue-{venue-slug}.jpg`

No per-video asset subfolders. If a video uses an asset nothing else does, it still lives here — the naming carries enough context.

### Per-video source folders

Each video gets `compositions/{slug}/` with:
- `payload.json` — the data the video was built from
- `build-payload.mjs` — regenerates `payload.json` from the concerts archive

Both are reference material. The current master `index.html` has its data inline and doesn't read `payload.json` at render time. The payload folder is the audit trail: "what data did we build this video from?"

### Renders

Everything in `renders/` is a deliverable. No intermediate frame dumps, no verification screenshots. If a composition needs scratch artifacts during iteration, use `/tmp/` or a gitignored `.scratch/`.

## More than one video

`video/index.html` is still the pilot. Each later video is its own project (HyperFrames unless noted) inside
`compositions/{slug}/`, with its own `index.html`, `hyperframes.json` and assets, so that no video can
break another. It renders into the shared `renders/` under the same name convention.

- `compositions/the-missing-record/`: how a record that isn't in the collection gets added from the TV.
  `./render.sh landscape`, `portrait` and `social` make its shapes from the same `film.js`; `social` is the
  phone shape with its words clear of Instagram's buttons and caption. The music is one of the owner's own
  recordings, which stay out of the repo: `python3 audio/cut-song.py <recording>` (needs numpy and ffmpeg)
  writes `audio/song.mp3`, which is gitignored, and `render.sh` stops without it. The film shows
  real album covers; `get-covers.py` fetches them into `covers/`, which is gitignored.
- `compositions/now-spinning/`: how Now Spinning works. Same `render.sh` and `audio/cut-song.py`
  as above. `prepare.cjs` collects the concert photos and photographs the real TV page into `photos/`
  and `tv/`, both gitignored because the screens show real covers. `render.sh` runs it each time; it
  needs the root `npm ci` and a network connection. `points.js` holds where the dots sit; `make-points.py` (needs Pillow) writes it.
- `compositions/stop-making-sense/`: the first of the one-record clips for social, upright only. It isn't a
  HyperFrames project: `index.html` is one page with a `draw(t)` function, and `node render.mjs` steps it
  frame by frame and adds the sound (`--at 2,11,27` makes stills instead). It needs the root `npm ci`,
  ffmpeg, and the owner's film of the song, which stays out of the repo; the album cover is fetched and
  gitignored.
- `compositions/a-forest/`: the second one-record clip, built the same way (`node render.mjs`, `--at 2,9,17`
  for stills). The forest is drawn on a canvas. Save the album cover as `cover.jpg` in the folder first; it is
  gitignored.
- `compositions/nobodys-diary/`: the third one-record clip (`node render.mjs`, `--at 2,9,13,20` for stills). All
  real footage: it needs two of the owner's films, named at the top of `render.mjs`, and no album cover.
- `compositions/only-a-lad/`: Danny Elfman's "Only a Lad", built the same way (`node render.mjs`, `--at 2,6,10,25`
  for stills). There is no record in this one. It needs one of the owner's films, named at the top of `render.mjs`;
  the photos are the site's own.

## For AI agents

See [CLAUDE.md](CLAUDE.md) for skill invocation, linting, CLI commands, and the non-negotiable rules of the HyperFrames framework.
