# Instagram Carousels: Mini Narratives

**Status:** Planned (design and a pilot done; nothing built in the pipeline)
**Target Version:** next
**Priority:** Medium
**Estimated Complexity:** High
**Dependencies:** Instagram channel live (#334, since 2026-12-06); the carousel rule (#366), which
this spec proposes to amend; HyperFrames video decision (#100), for the animated slide only
**Design canvas:** https://claude.ai/artifact/VHC5383wN577R4hZ5qe34t (owner-only; source copied
into [`instagram-carousels/mockups/`](instagram-carousels/mockups/))

---

## Executive Summary

Instagram posts today are a single 4:5 card. This spec defines the carousel: one subject told
in three to five slides, the way WIRED, the Washington Post and the New York Times tell a story
on Instagram. A cover photo, one chart that carries the finding, then one strong beat per
slide.

A carousel is another way to show a liner note, not new content. The finding, the facts and
the owner's memories come from the note and the archive. The carousel decides how they are
laid out.

The design is settled across three worked examples, each a different kind of story:

| Series | Example | Liner note | Slides |
|---|---|---|---|
| **A thread**: one person through many bands | Vince Clarke | `story-vince-clarke-on-nights-he-was-and-was-not-on-stage` | 5 |
| **A place**: one venue across the years | Pacific Amphitheatre | `story-pacific-amphitheatre-since-1985` | 5 |
| **A song**: one song across many nights | Rock This Town | `story-following-brian-setzer-through-four-act-names` | 3 |

The Rock This Town carousel is packaged for a hand-posted pilot (see [Pilot](#pilot)). Build
nothing in the pipeline until the pilot shows carousels earn more than the single card.

---

## House rules

These came out of the owner's review of the mockups and are the design contract. The same
text is on the canvas's "House rules" board.

### Shape

- **Three to five slides.** Every slide has to be high value on its own. A slide that only
  restates, sums up or signs off is cut. Three slides is a fine carousel.
- **Cover:** a 4:3 photo on top, kicker and headline below. The kicker opens with the series
  name ("A song · Rock This Town"). "Swipe →" on the cover only.
- **Slide 2:** the one chart that carries the finding. It is the slide that moves (see
  [Motion](#motion)).
- **After that:** one strong beat per slide: a photo, a video, a setlist, or one line of type.
- **No closing slide.** The last slide is the last strong beat. "The whole story is linked in
  our bio" and the account name go in the caption.
- **The dotted timeline strip** runs along the bottom of every slide, one dot per night,
  lit for the nights that slide is about.

### Color and type

- Ink `#14111f` and paper `#f2ece1`. At most one paper slide per carousel, for a setlist or a
  single line.
- Violet is for data and accents only: `#a78bfa` on ink, `#6d28d9` on paper. Never on a photo.
- Playfair Display for headlines and the owner's words; Source Sans 3 for everything else.

### Images

- The owner's own photos run exactly as shot, in color or black-and-white.
- Press and artist images run as a warm ink-to-paper duotone, with a credit chip. Never a
  violet duotone: it reads as a filter, not a printed photo.
- Crop to the slot's exact shape before placing, and check every crop by eye. **No face is
  ever cut**, painted faces on backdrops and posters included.
- No clip art, no stock, no illustrations of things. If no image fits, the slide is type.

### Video and sound

- The owner's own clips only, 16:9, never cropped. The first frame shows one large play
  button and nothing else that looks clickable. The song is named in the kicker.
- No added music. As far as we know, Instagram's API can't attach music to a carousel
  (verify before building).
- On Instagram the clip autoplays muted, so a play button can't sit over the whole clip. Show
  it on the first half-second only, then fade it as the video starts.

### Words

- **Less is more.** A beat earns its slide or it is cut. Interview answers are a source to
  draw from, not a list to get through.
- Every claim comes from the archive: `concerts.json`, the setlists, the liner notes. A partial
  setlist counts as no setlist.
- Who was there, the owner's wife included, is mentioned only when it is the story (Pacific's
  first date).
- The owner's words are quoted as he said them. Nothing he doesn't remember is stated as fact
  (the Lee Rocker walk-on in 2000 is out for this reason).
- A chart slide names its source in small type.
- All copy follows `.claude/skills/liner-notes-voice/SKILL.md` and is written by the social
  writer, not lifted from the note's prose (`docs/SYNDICATION.md`, "Authored, never derived").

### Text never clips

- Chart labels are clamped inside the chart. Nothing has a fixed height that could cut a line.
- Before a carousel ships, every slide is checked automatically for text that runs past its
  box or the slide edge, then looked at by eye. The mockups pass this on all 13 slides.

### Motion

- Only the chart slide moves. Dots appear in date order, brackets draw, a playhead runs.
- **The first frame must be a complete still.** Instagram uses it as the thumbnail, so a chart
  that starts empty becomes a blank preview.
- The last frame must also work as a still: it is the reduced-motion view and the frame people
  pause on.
- Motion has to show something a still can't: order, buildup or a payoff. No animated photos
  beyond a slow push, no kinetic type, no transitions between slides.

---

## How it fits the pipeline

```
liner note ──► social writer ──► carousel plan ──► slide renderer ──► Instagram adapter
 (finding,       (hook, caption,    (series, slides,   (stills: PNG     (carousel container,
  memories)       slide copy)        images, chart)     chart: MP4)      owner approval)
```

1. **Which notes become carousels.** #366 sets the rule (see the next section). Everything
   else stays a single card.
2. **Carousel plan.** Built on the payload, like #366's `isCarousel`. It picks the series, the
   slides, the image for each and the chart, and it fails the post back to a single card if
   any house rule can't be met (no cover photo that passes the face check, a slide with
   nothing to show).
3. **Slide renderer.** One HTML template per slide type, filled from the plan:
   - still slides become 1080×1350 PNGs;
   - the chart slide becomes an MP4 through HyperFrames (GSAP timeline, deterministic);
   - the clip-checking pass described in "Text never clips" runs on every slide.
4. **Instagram adapter.** Media goes to R2 as the single card already does (decision Q1 in
   `global-instagram-syndication.md`), then a carousel container is created from the slides.
   To verify against the current Graph API docs: each child carries `is_carousel_item`, a
   video child is a `VIDEO` item, and a carousel holds up to 10 children.
5. **Owner approval.** Carousels are editorial. Each one waits for the owner's approval before
   it posts. The syndication kill switch still applies.

### Where this differs from #366

#366 gates carousels on three conditions and sketches the carousel as three panes of evidence
plus a landing. This design keeps the intent and differs in three places. All three are the
owner's call.

| #366 says | This design | Why |
|---|---|---|
| Only detectors on an opt-in list (`venue-loyalty`, `artist-longevity` …) | Also `story` notes, by owner opt-in | All three examples are interview-based `story` notes, which #366 doesn't classify |
| A different image for every pane | Every slide carries its own visual: an own photo, an own video, a duotoned press image, or a chart drawn from the record. At most one type-only slide, and only when it is the human beat | The chart is the strongest slide in every example, and #366 doesn't count it as an image |
| The arc: three panes of evidence plus a landing (its reason for the four-night floor) | No landing slide; the floor stays | The owner found the closing slides low value |

#366's floor of four nights holds for all three examples (9, 15 and 9 nights).

"Never bare type" (`docs/SYNDICATION.md`) still holds for the single card and for the cover.
The one type-only slide a carousel may carry is the exception to argue about. Pacific's "Our
first date." is the case for it.

### The "A song" series needs a detector

Rock This Town came from reading the setlists, not from an existing detector. A
`set-position` detector would find songs that hold the same place in the set across nights
and act names, such as the last song of the main set, the opener, or the same two songs back to
back. Candidates it should find from today's data: Rock This Town (5 of 5 setlists),
Fishnet Stockings right before it (4 of 5). That detector belongs in the liner notes pipeline
(`docs/LINER_NOTES_PIPELINE.md`), so the finding reaches the site as well as Instagram.

---

## Pilot

Before building any of the above, the owner posts the Rock This Town carousel by hand from
his phone.

**The kit** (sent in the session). Slide 2 regenerates from [`instagram-carousels/playhead/`](instagram-carousels/playhead/). Slides 1 and 3 are the mockup's layout over the owner's photos in `public/images/shows/`, cropped to 4:3: the Wiltern photo from y = 896 to the bottom (below the painted face), the Warner Theatre photo from the top. No script for them is committed; Phase 1's renderer replaces it.

| Slide | File | Source |
|---|---|---|
| 1 · Cover | `1-cover.png`, 1080×1350 | Wiltern, Feb 2024, the owner's photo, cropped below the painted face on the backdrop |
| 2 · Playhead | `2-playhead.mp4`, 1080×1350, 12.3 s, silent | [`instagram-carousels/playhead/`](instagram-carousels/playhead/) |
| 3 · The Christmas act | `3-christmas.png`, 1080×1350 | Warner Theatre, Nov 2017, the owner's photo |

Caption:

> I have full setlists for five of my Brian Setzer nights, under four act names: the '68
> Comeback Special in 2000, Stray Cats in 2008 and 2018, the Orchestra in 2017, and Setzer on
> his own in 2024. Rock This Town closed the main set four times, and in 2000 it was the last
> song of the night. On four of those nights, the song right before it was Fishnet Stockings.
>
> The whole story is linked in our bio.
>
> #BrianSetzer #StrayCats #TheBrianSetzerOrchestra #PacificAmphitheatre

**What it answers:**

- Does the 4:5 crop hold on a real phone, with Instagram's own UI over it?
- Does the playhead read while muted and autoplaying, and is its first frame a good thumbnail?
- Do people swipe past the cover?
- Does it earn more than a single card? Compare its reach, saves and shares after a week
  with the median of recent single-card posts.

**Go / no-go.** If it beats the single card, build Phase 1. If not, record why here and stop.

---

## Phases

Build order, each phase shippable on its own:

1. **Templates and renderer.** Slide templates per series, the still and MP4 renderer, and the
   automated clip check. Carousels are rendered for the owner to post by hand.
2. **Carousel plan on the payload.** The amended #366 rule, the image picking, and the face
   check on crops.
3. **Adapter and approval.** Posting through the Graph API, gated on owner approval.
4. **`set-position` detector.** Opens the "A song" series to the whole archive.

Open questions for the owner are at the end.

---

## Prototype files

[`instagram-carousels/`](instagram-carousels/) holds:

- **`playhead/`**, the HyperFrames project for the Rock This Town chart slide:
  - `build.mjs` reads `public/data/setlists-cache.json` and writes `index.html`; it vendors
    GSAP from npm on first run;
  - `template.html.tpl` holds the layout and the GSAP timeline;
  - render with `npx hyperframes lint .` then
    `npx hyperframes render . --quality delivery -o renders/rock-this-town-playhead.mp4`;
  - generated files (`index.html`, `vendor/`, `renders/`) are git-ignored.
- **`mockups/`**, the canvas source for all three carousels and the house rules board. These
  are Design canvas files: they render inside the canvas artifact, and their images are
  canvas uploads (`/_blob/…`), so they don't open on their own.

The playhead lives here rather than in `video/` because `video/` holds one root composition
(the Social Distortion pilot), and the HyperFrames linter fails a project with two.

---

## 🚀 Implementation Quick Start

```
I need to implement Phase 1 of the Instagram Carousels spec for Morperhaus Concerts.

Read first:
- docs/specs/future/global-instagram-carousels.md (this spec, especially House rules)
- docs/specs/future/instagram-carousels/playhead/ (a working HyperFrames chart slide)
- docs/SYNDICATION.md and docs/specs/future/global-instagram-syndication.md
- .claude/skills/liner-notes-voice/SKILL.md and .claude/skills/media-pipeline/SKILL.md
- issue #366 (the carousel rule) and its amendment in this spec

Check the pilot result recorded in the spec before starting. Build templates and the
renderer only; do not post anything.
```

---

## Open questions

1. **#366 amendments:** let `story` notes in by opt-in, count a chart as a slide's image, and
   allow one type-only slide?
2. **Approval:** is it per carousel (recommended), or only for the first few?
3. **Frequency:** #366 expects about 1 post in 4 to qualify. With `story` notes in, that may
   rise. Cap it?
4. **Reels:** cut each carousel into a 20–30 s 9:16 Reel from the same templates? That is the
   question #100 is waiting on.

---

## Revision History

| Date | Change |
|---|---|
| 2026-12-07 | Spec written from the design canvas review; Rock This Town pilot packaged |
