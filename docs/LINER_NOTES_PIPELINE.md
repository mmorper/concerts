# Liner Notes Pipeline

> **Status:** v1.3 — 20 Tier 1 detectors; `road-tested` and `most-witnessed-album` added (#277), `discography-crossref` still implemented-but-disabled (#272, prerequisite unmet)
> **Last Updated:** 2026-08-07
> **Original Spec:** [docs/specs/implemented/agentic-liner-notes-v3.md](specs/implemented/agentic-liner-notes-v3.md)

---

## What Is This?

The Liner Notes system is an **agentic content generation pipeline** that automatically discovers stories from the concert archive and publishes them as first-person editorial posts. It runs in its own GitHub workflow (`.github/workflows/liner-notes.yml`), weekly when that workflow's schedule is on and on demand, publishing one new post per run.

Each post is:

- **Discovered deterministically** — a detector scans the concert data for a meaningful pattern
- **Scored** — a 60-point rubric ranks candidates for quality, richness, and timeliness
- **Written by AI** — Claude API generates first-person prose grounded in real data
- **Published with media** — image, optional audio preview, deep links back into the archive

Posts live at `/liner-notes` (blog feed) and `/liner-notes/:slug` (permalink). The feed is also available as an [RSS feed](https://concerts.morperhaus.org/liner-notes.xml).

---

## Running the Pipeline

### The npm script

```bash
npm run generate:liner-notes [-- --flag [value]]
```

This runs `scripts/liner-notes/index.ts` via `tsx`. It runs standalone: locally, or from the Liner Notes workflow. `npm run build-data` does not run it.

`ANTHROPIC_API_KEY` must be set in your environment for prose generation. The `--analyze-only` and `--dry-run` flags work without it.

---

### Flags

#### `--analyze-only`

**Stops after Stage 2 (scoring). No API calls. No files written.**

Runs analysis and scoring, then prints the top 10 findings with their scores and categories. Use this to understand what the detector pool currently contains before committing to generation.

```bash
npm run generate:liner-notes -- --analyze-only
```

Example output:

```text
Top 10 findings:
  [39/60] [personal] Howard Jones: 39 Years of Shows
  [38/60] [personal] Depeche Mode: A 40-Year Relationship
  [36/60] [personal] The Hollywood Bowl: 15 Shows Over 4 Decades
  ...
```

---

#### `--dry-run`

**Stops after Stage 3 (selection). No API calls. No files written.**

Runs analysis, scoring, and candidate selection, then prints the selected posts. Use this to preview exactly what would be published this week — with deduplication applied — before spending API budget on generation.

```bash
npm run generate:liner-notes -- --dry-run
```

---

#### `--seed`

**Runs the full pipeline but publishes up to 10 posts instead of the normal one.**

Intended for the first run when bootstrapping an empty feed. Rotation and deduplication still apply — it just fills more slots, and a per-category cap keeps one category from taking the whole seed. After seeding, switch back to normal runs.

```bash
npm run generate:liner-notes -- --seed
```

---

#### `--force`

**Bypasses both cooldowns at Stage 3.**

Normally a finding is skipped if it shares a detector + primary artist with a post from the last 6 months, or if its primary artist headlined any of the last 10 posts. `--force` waives both, so the pipeline can re-select combinations it has already published.

Publication history is still read for rotation staleness. Before #231 this flag passed an empty history, which also blanked staleness and would have collapsed rotation back into score ranking.

Use this to republish or regenerate posts for an artist that was covered recently — for example, after updating the voice rules or fixing a data issue.

```bash
npm run generate:liner-notes -- --force
```

---

#### `--date YYYY-MM-DD`

**Overrides "today" for the duration of the run.**

Affects Stage 1 (analysis) and Stage 2 (scoring). Primarily useful for testing the `calendar-anniversary` detector, which is date-sensitive. Also affects timeliness scoring for any other timely findings.

```bash
npm run generate:liner-notes -- --date 2026-06-15
```

---

### Combining flags

Flags can be combined freely. Common combinations:

```bash
# See what anniversary posts would fire on a specific date (safe, no writes)
npm run generate:liner-notes -- --date 2026-06-15 --dry-run

# Preview selection ignoring deduplication (safe, no writes)
npm run generate:liner-notes -- --force --dry-run

# Bootstrap a fresh feed ignoring any prior cooldowns
npm run generate:liner-notes -- --seed --force
```

**Note:** `--analyze-only` takes precedence over `--dry-run` — if both are passed, the pipeline stops after scoring (Stage 2), before selection.

---

### Pipeline stage map

This shows exactly which stages each flag affects:

| Stage | Default | `--analyze-only` | `--dry-run` | `--seed` | `--force` | `--date` |
| ----- | ------- | ---------------- | ----------- | -------- | --------- | -------- |
| 1. Analyze | ✓ | ✓ | ✓ | ✓ | ✓ | uses override date |
| 2. Score | ✓ | ✓ then stop | ✓ | ✓ | ✓ | uses override date |
| 3. Select | ✓ | — | ✓ then stop | up to 10 posts | waives both cooldowns | ages the rerun cooldown |
| 4. Generate prose | ✓ | — | — | ✓ | ✓ | — |
| 5. Build posts | ✓ | — | — | ✓ | ✓ | — |
| 5c. Refresh images | ✓ | — | — | ✓ | ✓ | runs even with 0 new posts |
| 6. Write JSON | ✓ | — | — | ✓ | ✓ | — |
| 7. RSS feed | ✓ | — | — | ✓ | ✓ | — |
| 8. OG images | ✓ | — | — | ✓ | ✓ | — |

---

## Pipeline Architecture

```text
concerts.json (source of truth)
        │
        ▼
┌─────────────────────────────────────┐
│  Stage 1: ANALYZE                   │  scripts/liner-notes/analyze.ts
│  Deterministic pattern detectors    │  → AnalysisFinding[]
│  (no API calls)                     │
└─────────────────────────────────────┘
        │
        ▼
┌─────────────────────────────────────┐
│  Stage 2: SCORE                     │  scripts/liner-notes/score.ts
│  60-point quality rubric            │  → ScoredFinding[]
└─────────────────────────────────────┘
        │
        ▼
┌─────────────────────────────────────┐
│  Stage 3: SELECT                    │  scripts/liner-notes/curate.ts
│  Detector rotation over per-        │  → 1 post (+4 reserve)
│  detector champions + cooldowns     │
└─────────────────────────────────────┘
        │
        ▼
┌─────────────────────────────────────┐
│  Stage 4: GENERATE                  │  scripts/liner-notes/generate.ts
│  Claude API → first-person prose    │  → prose: string
│  (historical-moment uses web search)│
└─────────────────────────────────────┘
        │
        ▼
┌─────────────────────────────────────┐
│  Stage 5: BUILD                     │  scripts/liner-notes/curate.ts
│  Resolve image, audio, deep links,  │  → LinerNotesPost[]
│  related posts                      │
└─────────────────────────────────────┘
        │
        ▼
┌─────────────────────────────────────┐
│  Stage 5c: REFRESH IMAGES           │  scripts/liner-notes/refresh-images.ts
│  Re-resolve every post's image from │  → repairs published posts
│  its ref; validate and repair       │     (runs even with 0 new posts)
└─────────────────────────────────────┘
        │
        ▼
┌─────────────────────────────────────┐
│  Stage 6: PUBLISH                   │  scripts/liner-notes/pipeline.ts
│  Merge into liner-notes.json        │
│  Generate RSS + OG images           │
└─────────────────────────────────────┘
```

**Output files:**

| File | Description |
| ---- | ----------- |
| `public/data/liner-notes.json` | Primary data file consumed by the React UI |
| `public/liner-notes.xml` | RSS 2.0 feed (20 most recent posts) |
| `public/og/liner-notes/{slug}.png` | Social card per post (1200×630) |
| `data/syndication-log.json` | Syndication ledger — written by the *separate* syndication stage, not by this pipeline |

This pipeline no longer writes social copy. Stage 5b, which asked a model for a hook, caption and carousel beats and attached them as `post.social`, was removed in December 2026 along with its prompt (`social.ts`) and the back-catalogue command (`backfill:social`). A note this pipeline publishes carries no `social` and is not eligible to syndicate. Social copy is drafted separately: see [The social writer](#the-social-writer).

---

## On This Day (v7.0, #333)

The **second content stream**: short, dated posts about a show the owner was
at on today's calendar day in an earlier year.

**Since December 2026 this command writes a draft and nothing else.** The text
is written by [the social writer](#the-social-writer) and saved to
`data/social-drafts/otd-YYYY-MM-DD.json`. No card is rendered,
`public/data/on-this-day.json` is not changed, and nothing reaches syndication.
Turning a draft into a published post is a separate step that does not exist
yet; the card and payload code below is what it will use.

```bash
npm run generate:on-this-day                    # today, by the date in California
npm run generate:on-this-day -- --date 2027-06-30
npm run generate:on-this-day -- --brief         # print what the writer would be given; no model call
npm run generate:on-this-day -- --dry-run       # score and print, no model call
npm run generate:on-this-day -- --survey        # a year of supply, no writes
npm run generate:on-this-day -- --plain         # print the plain post for the day; no model call
npm run generate:on-this-day -- --auto          # the scheduled run: today's post on file
```

On GitHub the **On This Day** workflow (`.github/workflows/on-this-day.yml`)
runs the same command by hand, prints the draft in the run summary and commits
it only when "save" is ticked. Its daily schedule runs `--auto`, which calls no
model: it publishes the owner's approved draft for the day, or else the plain
post written by code (`scripts/on-this-day/plain.ts`; see `SYNDICATION.md`,
"The plain On This Day post").

**Only his shows.** `attendedShows()` in `scripts/on-this-day/brief.ts` keeps
shows that are over and that the owner attended (`attendedBy` of `me` or
`both`) before anything else runs. Which day hits, the score, and every count
in the brief ("I have seen them 4 times") are worked out from that list, so a
show his wife went to without him is never picked and never counted. The supply
figures below were measured before this filter and are a little high.

**Most days produce nothing, and that is correct** — 142 of 366 calendar days
carry a show, and only those scoring above the threshold get a draft. The spec is explicit that widening
the window to "this week in" to manufacture a daily cadence makes every post
weaker and turns the account into a content mill.

### Supply, measured against live data

| | |
|---|---|
| Calendar days with a show | 142 of 366 (38.8%) |
| Single-show days | 117 |
| Multi-show days | 28 — one post for the date, see below |
| Publishable in a rolling year | ~73 (≈1.4/week) |

`--survey` reprints this whenever the archive grows.

### Scoring

Its own module, not `score.ts`. `score.ts` grades a *detector finding* on
specificity, span, data richness, surprise and category balance — properties of
a story someone already decided was worth telling. An On This Day candidate has
no story yet; it is a date and the shows on it, and the only question is whether
the anniversary deserves a post. None of those six axes measures that.

`PUBLISH_THRESHOLD` is **calibrated, not picked**: the spec's one worked example
— "a one-off show from 7 years ago scores lowest and should usually not publish"
— scores 6, so the threshold is 7.

### A day with several shows

A date with two to four shows gets one post about the date. Until late 2026 these days were
held, because a card had one subject and such a day has none. The card now leads with the date
("June 4") under an "On this day" pill and lists each show: year, act, venue.

- **The picture** comes from one night, chosen by `focusDay` in `build.ts`: the most recent
  night the owner photographed; with none, the oldest night whose act has a picture; with no
  picture at all the day does not publish, as on a one-show day. That night's year is set in
  white in the list, and the byline on the owner's frame carries its date.
- **The record** (`on-this-day.json`) keeps that night in the fields a one-show post uses and
  the other nights in `also`. The link goes to the pictured night.
- **The text** is written from a brief that lists every show with its number of years. The
  writer says he was at a show on the date in each of those years and names the acts; it does
  not rank the nights. The gates accept any of the day's counts of years and no other.
- An act posted recently does not hold such a day back: the post is about the date.

### Cross-linking, and why it is strict

When a liner note already covers the show, the post links **the note** rather
than a deep link — recycling evergreen content into fresh impressions.

"Covers" has to mean "is about that night". Matching loosely does not fail
loudly; it produces a confident link to the wrong post. An artist-plus-year
match once linked a 40-years-since-Oingo-Boingo post (Caliente Racetrack, 1987)
to a `venue-ghost` note about Irvine Meadows, because that note spans 13 artists
and 16 years. Two tiers now, and no third:

1. An explicit `?show=` deep link on the date — the pipeline only emits one when
   a setlist backs that night, so it is conclusive on its own.
2. Otherwise a **single-artist** note matching artist, venue *and* year. The
   single-artist rule is what excludes venue-spanning and festival posts.

### The card

Date-forward, per DECISIONS.md §10: a masthead carrying the date with a rule
under it, where a liner-note card leads with a sentence. That masthead is what
separates the two streams at a glance in a feed. Built as a parameterization of
`og-image.ts` — same sharp pipeline, same 1200×630, same bounded fetch.

`renderCard` reports `usedFallback` when the background image could not be
fetched. **A card composited on a solid ground is bare type**, which the imagery
rubric forbids, so that day does not publish.

| File | Job |
| ---- | --- |
| `scripts/on-this-day/detect.ts` | Which days hit, and what an anniversary is worth |
| `scripts/on-this-day/build.ts` | Cross-linking, URL and image resolution, eligibility, and the counted lines about the night (`narrativeFacts`) |
| `scripts/on-this-day/brief.ts` | The attended-shows filter and the brief handed to the social writer |
| `scripts/on-this-day/card.ts` | The card kept in the repo for a published post: the house-style wide card, drawn by `--publish` |
| `scripts/on-this-day/types.ts` | The published record and its slug |
| `scripts/on-this-day/index.ts` | CLI |

Output: `data/social-drafts/otd-YYYY-MM-DD.json`. The posts already in
`public/data/on-this-day.json` were written by the retired prompt and are left
as they are.

---

## Story Proposals

Story ideas for the owner to accept or decline. This step writes no note and publishes nothing.

```bash
npm run propose:stories            # needs ANTHROPIC_API_KEY
npm run propose:stories -- --leads # print the leads only; no model call
```

On GitHub, the **Story Proposals** workflow (`.github/workflows/story-proposals.yml`) runs these commands, and `write:note` and `write:social` below, with the repository's `ANTHROPIC_API_KEY`. Started by hand, it prints its output in the log and the run summary, and commits `data/story-proposals.json`, `data/note-drafts/` and `data/social-drafts/` only when "save" is ticked.

It also runs on its own every Monday at 09:00 UTC (the owner's choice, 2026-12-16): `propose`, then `write`, then `social`, and it saves what they produce. That is the hand-started steps on a timer and nothing more. `write` drafts only ideas the owner has accepted, `social` only notes whose draft passed, and nothing reaches the site or a channel until he approves the draft (`approvedOn`, see "Publishing a note"). The weekly email, sent later the same morning, lists what is waiting on him.

1. **Leads** (`scripts/liner-notes/leads.ts`) are counts and coincidences across the whole archive: the same date in different years, acts on many bills, one act playing another's songs, large bills, long gaps, the busiest year, a near-empty month, an act seen again after 25 years, guests the setlist records, and what each show of the last 120 days added (setlist, photos, first visit to a venue). Leads are built only from past shows the owner attended (`attendedBy` of `me` or `both`). With no attendance in `concerts.json` there are no leads.
2. **Proposals** (`scripts/liner-notes/propose.ts`): a model reads the leads, the headlines already on the site and the ideas already proposed, and returns the few that are stories. Each has a working title, a finding of two or three sentences, the dates it rests on, any overlap with an existing note, at most two questions for the owner, and a list of outside facts to verify before writing. Writer model `claude-fable-5-2`; one retry on `claude-opus-5-5` if the request is declined.
3. **Checks** run in code after the model. A proposal is dropped if it cites a show that is not over (today counts as not over, by the date in California) or that the owner did not attend, mentions a year none of its shows fall in, rests on no show, or repeats an earlier idea. Questions beyond two are cut.

New proposals are appended to `data/story-proposals.json` with `status: "proposed"`. The step never changes the status of an earlier proposal.

### The note writer

One story proposal in, one draft note out. Nothing is published; a draft is a file for the owner to read.

```bash
npm run write:note -- --id <proposal id>   # needs ANTHROPIC_API_KEY
npm run write:note                         # every accepted proposal with no draft file
npm run write:note -- --id <id> --brief    # print the brief only; no model call
```

1. **The brief** (`buildBrief` in `scripts/liner-notes/write.ts`) is everything the writer may use: the finding; each show's bill, venue, indoors or outdoors, whether the owner's wife was with him, the setlists on file and the count of his photos; what he has said he remembers of those shows (`data/owner-facts.json` rows with a `show`); and outside facts listed under the proposal's `checked`. It also lists every other night he attended by an act on those bills, under any name the act has used, or by an act that shares a member with one (`otherNightsOf`, from `data/artist-aliases.json`). A proposal names the nights that caught its eye, not every night that bears on it, and a writer shown some of them will count only those; the note need not mention the extra nights, but its counts and gaps are checked against the whole list. A memory is told once: when a story note already on the site tells one of the remembered nights, the brief quotes that note (`alreadyTold`) and the writer is told to name the night in a clause and say only what is new; a gate stops a run of words repeated from it, and the judge treats a retold memory as a must-fix. Facts under `toCheck` are unverified and are not passed on. A `checked` entry is either a sentence or `{ "fact", "source", "label" }`, where `source` is the https page the fact was verified on and `label` is what the link says. The writer is given only the sentence. `publish:note` copies the pages onto the post as `sources` (`citationsOf`), and the site lists them under the note as links (`NoteSources`). Give a source whenever one exists, and drop a checked fact the finished note does not use before publishing, so the row cites only what the note says.
2. **The writer** (`claude-fable-5-2`, one retry on `claude-opus-5-5` if declined) returns a headline and a body. Its prompt is the Writing Standard restated as instructions; it carries no tone words and no category formulas.
3. **Gates** in code reject a draft before any judge call: a show the owner did not attend, "I remember" or "I felt" where a show in the brief has no interview behind it, a year or a capitalised name not in the brief, "room" or "hall" for a venue not marked indoors, "we" where the brief does not say who was with him, ten words in a row copied from one of his memories, a mention of the archive, a setlist or "my records" as the source of a fact, a dash used as punctuation, formatting, or a body under 20 or over 450 words. The gates are a coarse net: they cannot tell whether a memory matches what he said, and a name that opens a sentence can get past them. Both are the judge's to catch.
4. **The judge** (`claude-opus-5-5`, a different model from the writer) scores the draft 1 to 5 on four things: worth telling, reads as someone who was there, plain sentences, faithful to the brief. It lists anything that must change. A draft passes with no must-fix item and every score at 4 or more.
5. **The proofreader** (`claude-opus-5-5`) reads a draft the judge has passed, and is given the note alone: no brief, no finding. The judge reads with the brief beside it, so a sentence that is true to the brief can pass while having no business in its paragraph; the proofreader has only what a visitor has. It lists a sentence that does not belong to its paragraph or does not follow from the one before, a reference to something the note has not said, an unclear "it" or "that", a repeat, a contradiction, a typo. It does not rule on style or facts. A draft passes with an empty list.
6. A draft that fails any of these goes back to the writer with the reasons, at most twice, and a rewrite is judged and proofread again. The last draft is saved to `data/note-drafts/<id>.json` with `passed`, the scores, the judge's summary, what the proofreader found (`proof`) and anything unresolved. The unnamed run skips any proposal that already has a draft file, passed or not; run a failed one again with `--id`.

The older weekly writer (`generate.ts`) is unchanged and its schedule is off. It publishes with no review, so it stays off; the weekly Story Proposals run above is what replaced it.

### A note that replaces older ones

A draft may carry `replaces`: the slugs of older notes it takes the place of.
When it is published those notes leave the feed with their cards, the new post
records them as `formerSlugs`, and `/liner-notes/<old slug>` opens the new note,
so a link already out in the world still lands somewhere. A note that pointed
at an old one in `relatedSlugs` points at the new one. The new note may take
the date of a note it replaces.

## Publishing a note

One draft the owner has approved becomes a Liner Note on the site. Nothing is posted to a social channel.

```bash
npm run publish:note -- --id <proposal id> --dry-run   # print the post; write nothing
npm run publish:note -- --id <proposal id>
```

1. **Approval is the owner's.** `publish.ts` refuses a draft with no `approvedOn` date. That field is added to `data/note-drafts/<id>.json` by hand, on his word, with the date he gave it. A draft the judge passed is not approved, and a draft the judge failed can be approved if he chooses it.
2. It checks again that every show the note stands on is in the archive, has happened, and was one he attended.
3. **The post** goes first in `public/data/liner-notes.json` with id `story-<proposal id>` and detector `story`. The headline and body are the draft's, unchanged; paragraph breaks are kept and the site renders them. Its `artists` are the acts on its nights' bills that the headline and body name, openers included, in the order the text first names them (`actsNamed()`, which the picture and the links use too); only a note that names no act is filed under the headliners of its nights.
4. **The picture** is his own photograph from the newest night the text names that has one (the headliner before the rest of the bill, then the frame he marked, then the ranked order), with his byline. When the headline names acts on those bills, only a photograph of one of them will do: a note about the opener does not run under the headliner's picture. With no such photograph it is the venue (the one the headline names, if it names one), then the placeholder. A press shot or album cover is never used.
5. **Links** go into the archive wherever the note talks about something that has a page. Each act and venue the text names links to its page, openers included. Each song the text names links to the setlist of the newest of the note's nights it was played on. The newest three nights the text names, with songs on record, also get a setlist link under the note, to the set of the act on that bill the note is about: one the headline names, otherwise the one the text names most. If that act has no songs on record the night gets no setlist link: a note about a support act never links to the headliner's set in its place. (A note can stand on more nights than it names, as one about a busy year does; the picture and these links come from the ones it names.) The feed card and the note's own page turn a link's label into a link at its first mention in the text (`src/components/liner-notes/linkifyProse.tsx`), so these read as links in the sentence. When a note has more than six links, the row under it lists only the ones the text does not already carry.
6. The share card is drawn in the house style, the wide split the social cards use (`scripts/liner-notes/story-card.ts`: the photograph with its credit on the left; the act, the headline, the place and the month of the photographed night on the right), the RSS feed is rewritten, the draft is marked `published` and its proposal `written`.
7. **It stays off social channels.** The post has no social copy and carries a `doNotSyndicate` hold, so the syndication stage refuses it. The image refresh leaves a story's picture alone, and `write:note` will not write over a published note's draft.

**Giving a published note its social post.** The post is drafted by the social writer below into `data/social-drafts/note-<id>.json`. When the owner approves it, `approvedOn` is added to that file by hand, on his word, and this puts the hook and caption on the note and lifts the story hold:

```bash
npm run publish:note -- --id <proposal id> --social
```

It refuses a draft with no `approvedOn`, one written for another note, and a hook or caption over its limit. A hold placed for any other reason stays. It posts nothing: syndication decides what goes out, and sends nothing while it is paused (`docs/SYNDICATION.md`). Publishing the note again later keeps the post it was given.

**The date.** A note is dated the day it is published unless `--date YYYY-MM-DD` places it earlier, which the owner uses so that notes written together are spread through the feed. The date may not be before the newest show the note stands on, and may not be in the future. The feed is kept newest first by that date. No two notes share a day: `publish.ts` refuses a date another note already has, today included, so several notes approved together cannot all land at once. When placing a batch, vary the weekday and the spacing too; a note every Monday is as much a tell as five in one afternoon.

Publishing the same id again replaces the post where it stands and keeps its address, its date and whatever was decided about the hold.

`--social` refuses a note the syndication ledger has no row for on every
channel. Seed first
(`npm run syndicate -- --seed-ledger`): an unseeded note with no hold is new to
the 10:00 run and would be posted at once.

### The social writer

The text that goes out on social channels is written the same way as a note: brief, writer, code gates, a judge on a different model, a proofreader that sees only the post (hook, caption and beats, no brief), at most two revisions, and a draft on disk. An On This Day post is short: how long ago, the act, the place and one thing about the night. With no memory on file that one thing is a plain fact the brief states; the writer is told not to work out a count or a rank from a list, and not to close on a clause that only says the owner was there. It replaces the old social prompt (`social.ts`), which is deleted. Nothing here posts, schedules or publishes.

```bash
npm run write:social -- --id <proposal id>   # the post for one drafted note; needs ANTHROPIC_API_KEY
npm run write:social                         # every passed or approved note draft with no social draft
npm run write:social -- --id <id> --brief    # print the brief only; no model call
npm run generate:on-this-day                 # the On This Day post for today (see above)
```

On GitHub, the **Story Proposals** workflow runs `write:social` in its `social` mode and the **On This Day** workflow runs the other. Started by hand, each commits a draft only when "save" is ticked. Story Proposals also runs `social` on its own every Monday, and that run always saves (see "Story Proposals" above).

It writes three things (`scripts/liner-notes/write-social.ts`): the **caption**, which is the text of the post on every channel; the **hook**, one line set in large type on the card; and **beats**, three to five card lines for a carousel, or none. Most posts have no beats, and the writer is told never to add one to reach three.

1. **The brief.** For a note it is the note writer's own brief (`buildBrief`: the finding, each show with its venue setting and who went, setlists, his memories, verified outside facts) followed by the drafted note. Only a note draft with `passed: true` gets a post. For On This Day it is the one show, how many years ago it was, and the counted lines from `narrativeFacts`. Either kind also shows the writer the captions of the last six passed drafts so that posts do not share an opening; those captions are not a source of facts and the gates do not count them as one.
2. **The writer** (`claude-fable-5-2`, one retry on `claude-opus-5-5` if declined). Its prompt is the Writing Standard restated for a caption and a card line. It carries no examples of "good hooks".
3. **Gates** in code reject copy before any judge call:
   - Length. Hook 120, caption 200, each beat 120, counted in graphemes; beats number none or three to five. Then the caption is measured as each channel will count it once the adapter adds its link line (`channelLengths`), against `CHANNEL_LIMITS` in `scripts/syndication/budgets.ts`: Bluesky in graphemes, Mastodon in its weighted count, X with a link at 23, Instagram in characters. Mastodon and Instagram add tags and do not trim them, so 150 is held back for that line.
   - Attendance. Every show in the brief must be one he attended and must be over.
   - The Writing Standard: "I remember" or "I felt" with no memory of that show in the brief, a capitalised name or a year not in the brief, "room" or "hall" for a venue not marked indoors, "we" where the brief does not say who was with him, a caption with no first person, weather, the crowd, a feeling or how something sounded where the brief's own text does not have the word, a short list of critical words ("sloppy", "tired", "boring"), "still" and "ever since", a venue made to act, "the archive", "the setlist" or "my records" cited in place of saying what happened, a dash used as punctuation, formatting, a question or exclamation mark.
   - For On This Day: a caption that never says it is an anniversary, or "N years ago today" with the wrong N, in digits or words.
   - Everything `checkSocial()` in `voice-check.ts` already treats as an error: struck-out phrases, claims that go out of date, verdicts on performers, chart and sales figures, a stated age, hashtags, links, emoji, "link in bio", a hook that restates the note's headline, and eight words in a row lifted from the note or from one of his memories.
4. **The judge** (`claude-opus-5-5` with adaptive thinking) scores 1 to 5 on the same four things as the note judge and lists anything that must change. A draft passes with no must-fix item and every score at 4 or more.
5. A draft that fails goes back with the reasons, at most twice. The last draft is saved to `data/social-drafts/<id>.json` (`note-<proposal id>` or `otd-YYYY-MM-DD`) with `passed`, the scores, anything unresolved, and `lengths`: the caption with its link as each channel counts it, beside that channel's limit.

The word lists are a coarse net, as in the note writer's gates: they catch the common forms, and anything else invented or critical is the judge's to catch. A refusal is handled without throwing: the writer gets one retry on the fallback model (and throws only if both decline the first draft), a writer refusal on a later revision, or a judge or proofreader refusal, saves the draft as not passed. Any other stop reason that is not `end_turn`, from either model, throws. The published notes already in `liner-notes.json` cannot be given new social copy by this writer: it needs the brief a note was written from, and they have none.

## The interview

`/interview` (`.claude/commands/interview.md`) asks the owner about open proposals and recent shows in one batch. `npm run interview:brief` (`scripts/liner-notes/interview-brief.ts`) builds the batch: each question sits beside the date, bill, setlist and photos already on file. It never includes a future show, a show the owner did not attend, or a show that already has a memory.

His raw answers are saved in the private repository `mmorper/concert-memories`. This repository receives a short, name-free restatement in `data/owner-facts.json` with a `show` date. A fact with a `show` is a memory of that night: `memoriesOf()` in `fact-sheet.ts` returns it for notes about that show, and it is left out of the general "owner-confirmed facts" section that every note sees.

---

## Syndication Stage (v7.0, #323)

Syndication is a **separate command and a separate workflow** from the pipeline
above. The pipeline writes the post; syndication carries it outward. Keeping
them apart is what lets a social failure cost a tweet rather than a liner note.

Both streams above feed it: `buildPayload()` for liner notes,
`buildOnThisDayPayload()` for On This Day, into one frozen payload shape.

**Operating it — the kill switch, the channels, the schedule, retraction,
credentials — is documented in
[`SYNDICATION.md`](SYNDICATION.md).** Start there; nothing about posting lives
in this file.

The one thing worth repeating here: the hook, caption and carousel beats are
written on purpose by [the social writer](#the-social-writer), and never
derived from the headline or the first paragraph of the prose. `checkSocial()`
fails a hook that merely restates its headline. A post with no social copy is
ineligible to syndicate rather than syndicated badly.

---


## Implemented Detectors (Tier 1)

All Tier 1 detectors are deterministic — no API calls. They live in `scripts/liner-notes/analyze.ts`.

Each detector produces one or more `AnalysisFinding` objects with a `category`, `temporality`, structured `dataPoints`, and optional `suggestedImage`/`suggestedTrack` hints for the build stage.

---

### 1. Artist Longevity (`artist-longevity`)

**What it finds:** Artists seen 2+ times spanning 5+ years.

**Category:** Personal | **Temporality:** Evergreen

**Data points:** First/last show, total shows, years spanned, list of venues, decades covered.

**Scoring bonus:** Time span — 30+ years earns maximum span points (10 pts).

**Example headline:** *"Howard Jones: 39 Years of Shows"*

---

### 2. Opener to Headliner (`opener-to-headliner`)

**What it finds:** Artists who appear in the opener slot at an earlier show, then headline at a later show.

**Category:** Cultural | **Temporality:** Evergreen

**Data points:** Earliest opener show, first headliner show, gap in years, show counts in each role.

**Scoring bonus:** Larger gaps score higher (20+ year gap = 7 pts).

**Example headline:** *"Squeeze: From Opener to Headliner"*

---

### 3. Venue Loyalty (`venue-loyalty`)

**What it finds:** Venues with 5+ shows, OR shows spanning 3+ decades at the same venue.

**Category:** Personal | **Temporality:** Evergreen

**Data points:** Venue name, city, total shows, decades covered, first/last show, top 5 artists seen there.

**Scoring bonus:** Each additional decade adds span points (4+ decades = max 10 pts).

**Auto-tag:** `#home-venue` if 10+ shows at the venue.

**Example headline:** *"The Hollywood Bowl: 15 Shows Over 4 Decades"*

---

### 4. Calendar Anniversary (`calendar-anniversary`)

**What it finds:** Concerts that fall within ±7 days of today's date (any year).

**Category:** Personal | **Temporality:** Timely

**Data points:** Concert date, venue, years ago, whether it's a milestone anniversary (10/15/20/25/30/35/40 years).

**Scoring bonus:** Milestone anniversaries (+5 pts); shows within ±3 days score higher timeliness (+10 pts).

**Special behavior:** Returns at most 3 per run, prioritizing milestone anniversaries, then proximity to today. The `--date` flag lets you test this detector for a specific date.

**Example headline:** *"March 8: 25 Years Since Depeche Mode"*

---

### 5. Geographic Chapter (`geographic-chapter`)

**What it finds:** Runs of 3+ consecutive concerts in the same US geographic region.

**Category:** Personal | **Temporality:** Evergreen

**Regions:** West Coast, Mountain West, Midwest, South, Northeast, Southwest, Pacific

> **`STATE_REGION` is keyed on full state names** (`"California"`), matching what `concerts.json` stores and the convention `CITY_PULSE_EVENTS` uses. It was originally keyed on postal codes (`"CA"`), which never matched a single row — every concert resolved to `"International"`, the detector collapsed the whole archive into one "chapter", and it published a post describing a California/DC archive as *"177 international concerts"* (#232). `regionOf()` now warns on an unmapped state rather than falling through silently, and a test asserts every state in `concerts.json` resolves. Non-US states are expected to reach `"International"` and are listed in `KNOWN_NON_US`.

**A run is a streak, not a chapter of a life.** This detector published *"My West Coast Chapter: 26 Concerts Over 11 Years"*, and its social copy told strangers *"It started with Oingo Boingo… and I never left California once"* — about a 1988–1999 run in an archive that starts in 1984, with shows on both coasts before and after it (caught 2026-09-10). Three things changed. The headline no longer says "chapter". D.C., Maryland and Virginia count as one place (`placeOf()`), because `STATE_REGION` splits them across Northeast and South, which broke the archive's longest single-place run — 50 shows around D.C., 2009–2018 — into fragments. And every finding carries where the run sits in the archive, which `detectorFacts()` in `generate.ts` turns into sentences for **both** the prose prompt and the social prompt. #446 had taught the prose prompt alone, and the social copy re-authored in the same PR repeated the error.

**Data points:** Place (`region`), show count, first/last show, span in years, distinct venues and artists, decades covered — plus `earlierInRegion`, `laterInRegion`, `archiveShowCount`, `archiveFirstShow`, and `showBefore` / `showAfter`: the shows that bound the run, with their place.

**Returns:** Top 3 runs by show count; ties go to the earlier run.

**Auto-tag:** `#two-coasts` if the archive contains West Coast shows and Northeast or D.C.-area shows.

**Example headline:** *"50 Shows in a Row in the D.C. Area, 2009–2018"*

---

### 6. Concert Streak (`concert-streak`)

**What it finds:** Windows of 30 days or less containing 3+ concerts.

**Category:** Personal | **Temporality:** Evergreen

**Data points:** Show count, total days in streak, whether any shows were back-to-back (adjacent days), genre count, full list of shows in the streak.

**Scoring bonus:** Surprise factor (+5 pts).

**Auto-tag:** `#back-to-back` if any two shows are on adjacent days.

**Window semantics:** The 30 days are measured from the *first* show in the streak, not from the previously added one. Until #233 each gap was compared to its predecessor, so runs chained transitively and produced findings like "14 Concerts in 215 Days" — a busy stretch, not a streak.

**Returns:** Top 3 by show count, then **densest first** (fewest days), then by id. Every qualifying streak on current data has exactly 3 shows, so without the density tie-break the ranking fell through to array order and the three chronologically earliest won.

**Example headline:** *"4 Concerts in 12 Days"*

---

### 7. Milestone Marker (`milestone-marker`)

**What it finds:** Specific concert numbers in the overall sequence — 1st, 25th, 50th, 75th, 100th, 150th, 175th, 200th.

**Category:** Personal | **Temporality:** Evergreen

**Data points:** Milestone number, artist, venue, city, date, year, openers present at that show, `spanYears` (years elapsed since concert #1), and a `firstShow` block naming that first night.

**Scoring note:** Lowest surprise factor of any detector (3 pts) — milestone posts are intentionally understated. Span is measured as the distance back to concert #1, which is what a milestone actually accumulates. Until #233 this case was missing from `computeSpan` and scored 0, capping every milestone at 19 against a floor of 20 — the detector had never published. Milestones inside the first decade still fall below the floor by design.

**Deep link:** Sets `concertDate`, so posts carry a `?show=` setlist link.

**Example headline:** *"Concert #100: My Centennial Show"*

---

### 8. Rare Sighting (`rare-sighting`)

**What it finds:** Artists seen exactly once in the entire archive.

**Category:** Deep-Cut | **Temporality:** Evergreen

**Data points:** Artist name, venue, city, state, date, year, openers at that show.

**Returns:** Top 25 rare artists, sorted by year descending (most recent rare sightings surface first).

**Example headline:** *"The White Stripes: Caught Once, Never Again"*

---

### 9. Historical Moment (`historical-moment`)

**What it finds:** For years with 2+ concerts, picks the concert with the most openers as a cultural time-capsule anchor.

**Category:** Deep-Cut | **Temporality:** Evergreen

**Data points:** Artist, venue, city, state, date, month, year, total concert count for that year.

**Special behavior:** This is the only Tier 1 detector that uses the Anthropic API with **web search** during prose generation. `generateProseWithWebSearch()` fetches real cultural and historical events from the era and weaves 1–2 verified details into the post. Requires `ANTHROPIC_API_KEY`.

**Returns:** Top 20 by year, most recent first.

**Example headline:** *"Weezer in 1994: What Was in the Air"*

---

### 10. Venue Ghost (`venue-ghost`)

**What it finds:** Venues that have since been demolished or closed, based on `status` in `venues-metadata.json`.

**Category:** Deep-Cut | **Temporality:** Evergreen

**Data points:** Venue name, city, show count, status (`demolished` or `closed`), closed date/year, first and last show, top 5 artists seen there.

**Scoring note:** Highest surprise factor of any venue detector (9 pts) — a room you knew is gone is inherently powerful.

**Auto-tags:** `#venue-ghost`, plus `#demolished` or `#closed` based on status.

**Returns:** Sorted by show count descending. Requires venue status data in `venues-metadata.json` — venues without a `status` field are ignored.

**Example headline:** *"The Roxy: 4 Shows Before It Was Demolished"*

---

### 11. Festival Mega-Bill (`festival-mega-bill`)

**What it finds:** Concerts with 4 or more openers — festival-scale bills in the archive.

**Category:** Cultural | **Temporality:** Evergreen

**Data points:** Headliner, full openers list, opener count, total artists, venue, city, date, year.

**Scoring note:** Surprise factor scales with bill size (10+ openers = 10 pts, 7+ = 8, 5+ = 6, else 4).

**Auto-tags:** `#festival-bill`, `#mega-bill`.

**Returns:** Top 10 by opener count.

**Example headline:** *"Lollapalooza 1991 + 8 More: 1991 Festival Bill"*

---

### 12. Drought & Comeback (`drought-comeback`)

**What it finds:** Artists seen 2+ times with a gap of 5+ years between any two consecutive shows. Surfaces the largest gap for each qualifying artist.

**Category:** Personal | **Temporality:** Evergreen

**Data points:** Artist, last show before the gap, first show after the gap, gap in years, total show count.

**Opener appearances count too (#529).** Grouped through `appearancesByArtist()`, not
headliner-only: an act opening for someone else is a real sighting that can shrink or close a
gap. Echo & the Bunnymen and Duran Duran opening for The Cure in 2003 both moved their
"years between shows" — headliner-only counting had called that a longer drought than it was.

**Scoring note:** Surprise factor scales with gap size (≥20 years = 9, ≥15 = 7, ≥10 = 5, else 3).

**Auto-tags:** `#drought`, `#comeback`.

**Returns:** Top 15 by gap size.

**Example headline:** *"Depeche Mode: 8 Years Between Shows"*

---

### 13. City Pulse (`city-pulse`)

**What it finds:** Concerts in a city/state during a historically significant year. Matches against a hardcoded list of 7 major events.

**Category:** Cultural | **Temporality:** Evergreen

**Hardcoded events:**

| Year | Event |
| ---- | ----- |
| 1984 | 1984 Los Angeles Summer Olympics (California) |
| 1992 | LA uprising after the Rodney King verdict (California) |
| 1994 | Northridge earthquake (California) |
| 2001 | September 11 attacks (New York) |
| 2001 | September 11 / Pentagon strike (District of Columbia) |
| 2005 | Hurricane Katrina (Louisiana) |
| 2013 | Boston Marathon bombing (Massachusetts) |

**Data points:** Concert artist, venue, city, date, year, the matched historical event name, a curated context string describing the moment, count of all matching concerts that year.

**Selection:** Among matching concerts, picks the one with the most openers; breaks ties by date. The historical context string is hardcoded per event — not fetched from the web.

**Scoring note:** Surprise factor = 8 (historical context is compelling).

**Auto-tags:** `#city-pulse`, `#historical-context`.

**Example headline:** *"The Replacements in 1992: The Year of Los Angeles Uprising"*

---

### 14. Album Context (`album-context`)

**What it finds:** Concerts that fell within 42 days (6 weeks) of a landmark album release. Surfaces the intersection of your concert history and a cultural moment in recorded music.

**Category:** Cultural | **Temporality:** Evergreen

**Landmark album list:** 31 hardcoded albums, from *Purple Rain* (1984) to *Midnights* (2022). The list includes albums chosen for cultural significance (Violator, Nevermind, OK Computer, Blackstar, etc.) with a curated `significance` string for each.

**Selection:** Prefers a concert by the same artist as the album; otherwise uses the chronologically closest concert. One finding per concert/album pair.

**Data points:** Concert artist, venue, city, date, year; album name, album artist, release date, significance string; days apart, timing description (e.g. "3 days before it dropped"), `isSameArtist` flag.

**Scoring note:** Surprise factor = 9 if `isSameArtist`, 6 otherwise.

**Auto-tags:** `#album-context`, `#cultural-moment`.

**Example headline:** *"David Bowie — Days Before Blackstar Dropped"*

---

### 16. Full Circle (`full-circle`)

**What it finds:** A song you watched someone cover, which you also watched the artist whose song it is play themselves.

**Category:** Cultural | **Temporality:** Evergreen

**Data points:** Song, cover artist / date / venue, original artist / date / venue, gap in years, `sameNight`, and `sharedMember` when the two acts have a person in common.

**Anchors on the *first* time the original act played it**, not the nearest performance — "I'd seen Duran Duran play Notorious back in 1987" is the story, and picking the closest performance would shrink a 39-year span to 18.

**Alias-aware** ([#227](https://github.com/mmorper/concerts/issues/227)) in two directions: the original artist is matched on canonical identity, and an act covering itself is never a finding. Billings are collapsed when deduplicating, so Brian Setzer playing a Stray Cats song publishes once rather than once per marquee — the raw data yields three.

**Scoring note:** surprise is 10 for a same-night pairing, 9 for two unrelated acts, 6 when they share a member. Setzer playing Stray Cats songs is a man playing his own back catalogue; Dropkick Murphys playing Springsteen is a genuine stranger-to-stranger join.

**Absorbs [#230](https://github.com/mmorper/concerts/issues/230).** Two acts playing the same song on the *same bill* is not a one-instance detector, it is the most extreme full circle there is — and it scores top of the detector rather than bottom, which a purely gap-driven score would have done.

**Auto-tags:** `#full-circle`, `#cover`, plus `#same-night` / `#shares-member`.

**Deep link:** sets `concertDate` to the night the circle closed.

**Returns:** 26 findings on current data.

**Example headlines:**
- *"Notorious": Nile Rodgers and Duran Duran, 39 Years Apart*
- *"Welcome to the Terrordome": Twice in One Night*
- *"No Surrender": Dropkick Murphys and Bruce Springsteen, 28 Years Apart*

---

### 17. Guest Bridge (`guest-bridge`)

**What it finds:** Someone walked on stage during another act's set — and you also saw them perform in their own right.

**Category:** Cultural | **Temporality:** Evergreen

**Data points:** Guest, host, song, the walk-on date and venue, the guest's own act and show count, nearest own show, gap in years, and `seenAs` when the guest is in the archive under a different marquee.

**The "in their own right" join is the whole detector.** Gorillaz supply 10 of the 27 walk-ons in the corpus — they are guest-heavy by design, and unfiltered this becomes The Gorillaz Show. With the join, guests who are strangers to the archive (Bootie Brown, Del the Funky Homosapien, De La Soul, Fatoumata Diawara) drop out on their own, and Gorillaz end up as 3 of 8 findings. No special-casing needed.

**Alias-aware ([#227](https://github.com/mmorper/concerts/issues/227)), as a supply prerequisite rather than just a correctness one.** Three of the eight findings exist *only* because the map links a guest to an act billed under another name — Terri Nunn → Berlin, Gwen Stefani → No Doubt, Brian Baker → Bad Religion. Without it the detector finds five.

**Artist ordering:** the host leads. `artists[0]` is what the setlist link pairs with the date, and a guest walked on *without being billed* — a link naming them would point at a night they don't appear on. The image still comes from the guest's own act via `suggestedImage`, and so does the audio *fallback* — but the footer prefers the **host's** recording of the song that was walked on for, which is the song the story is about (#299).

**Auto-tags:** `#guest-bridge`, `#walk-on`, plus `#shares-member` when resolved through the alias map.

**Deep link:** sets `concertDate` to the night of the walk-on.

**Returns:** 8 findings on current data.

**Example headlines:**
- *Lee Rocker Walked On for Brian Setzer '68 Comeback Special* — "Rock This Town", the Stray Cats song, played by the Stray Cats' bassist
- *Sinéad O'Connor Walked On for Peter Gabriel* — "Blood of Eden"
- *Terri Nunn Walked On for Devo* — "Beautiful World" (seen as Berlin)

---

### 18. Album Trajectory (`album-trajectory`)

**What it finds:** a night when the record the artist would be remembered for did not exist yet.

**Category:** Cultural | **Temporality:** Evergreen

**This is the only detector where the narrator is wrong about the future**, and that is the entire point. Every other detector tells a pattern story from now, looking back at a shape — longevity, loyalty, gaps. Here the reader knows something the person in the seat does not.

**Trigger:** the artist's defining album post-dates the show by ≥3 months. "Defining album" is the record carrying a plurality of their still-streamed top tracks — a proxy for what **endured**, not for critical canon. A refresh whose tally falls below two tracks keeps the previous run's defining album rather than erasing it (`carryForward()` in `derive-album-eras.ts`), because iTunes reshuffles top tracks between refreshes. On 2026-09-28 that reshuffle wiped four defining albums at once.

**Data points:** artist, venue, city, date; `definingAlbumTitle`, `definingAlbumReleaseDate`, `monthsAway`, `topTrackCount`/`topTrackTotal`, `albumsBefore`/`albumsAfter`, `currentAlbumTitle`, `careerYear`, `yearsBeforeDebut`, plus inert album identity for a future deep link (spec §Part 7).

**Voice rule:** `topTrackCount`/`topTrackTotal` is **evidence to cite**, never a verdict to assert. *"Three of the five songs I still reach for"* is grounded; *"their masterpiece"* is not. See `.claude/skills/liner-notes-voice/SKILL.md` §"The defining-album citation".

**Scoring note:** `surpriseFactor` = 10, the highest in the pipeline. Span scales with `monthsAway`.

**Auto-tags:** `#album-trajectory`, `#before-the-breakthrough`.

**Returns:** 8 findings on current data.

**Example headlines:**
- *No Doubt — 7.6 Years Before Tragic Kingdom*
- *Depeche Mode — 21 Months Before Violator*
- *Stryper — 8 Months Before To Hell With the Devil*

---

### 19. Road-Tested (`road-tested`) ✨ v6.0

**What it finds:** a song heard live **before the album carrying it existed**.

**Category:** Cultural | **Temporality:** Evergreen

**The exact inverse of `album-trajectory`.** There the *record* was ahead; here the *song* was. Depeche Mode at the Rose Bowl were twenty-one months from *Violator*; Royal Blood at the 9:30 Club were ten days from a record nobody could buy yet.

**Trigger:** an attributed song whose album release date post-dates the concert, bounded on **both** sides. Both bounds were settled by counting, not intuition.

**Upper bound — 1,095 days (3 years).** Past three years the population turns into re-recordings and reissues: James' "Sit Down" at 10,856 days resolves to a 2023 orchestral re-recording. Settled by reading all 71 raw findings by hand — everything inside three years was genuine, so a tighter cap would have deleted 18 real ones.

**Lower bound — the release date's own precision window**, not a flat floor:

| `releaseDate` precision | required gap |
| --- | --- |
| `YYYY-MM-DD` | > 7 days |
| `YYYY-MM` | > 31 days |
| `YYYY` | never fires |

A flat 14-day floor was **undefined** on the 254 of 1,716 attributed songs whose date is not day-precise — Crowded House's "In My Command" (*Together Alone*, `1993-10`) reads as a 13-day gap only because the earliest possible date is assumed, when the truth is somewhere between 13 and 43. It also deleted a genuine finding: Royal Blood, four songs, ten days.

> **The bounds are a permanence guarantee, not a quality filter.** Data Refresh re-runs enrichment Mondays 07:00 UTC and Liner Notes publishes **unreviewed** at 08:00 UTC, permalinked and never revisited — while release dates are contributor-edited upstream. A finding sitting near a threshold is one MusicBrainz edit from being false forever, with nothing to re-check it.

**Covers are excluded.** A cover's album belongs to the original act, so it says nothing about the night's performers.

**Data points:** artist, venue, city, date, year; `albumTitle`, `albumReleaseDate`, `daysBeforeRelease`, `songCountFromSameFutureAlbum`, `songsHeardEarly`, `releaseDatePrecision`, `setlistLength`.

**Voice rule — claim the ALBUM, never the song's existence.** The detector knows one thing: the record came out after the night. It does *not* know the song was unwritten or unreleased. Garbage's "No Horses" was a standalone 2017 single that only reached an album in 2021 — the song existed the night it was heard. Prose must also be **retrospective**, never foresight in the moment. Both are enforced as errors in `voice-check.ts` (`song-existence`, `foresight`).

**Scoring note:** `surpriseFactor` = 9. Span scales with distance *and* corroboration — the ladder reaches down to the 7-day floor, because admitting a finding and then scoring it zero is the same as not admitting it.

**Auto-tags:** `#road-tested`, `#before-the-record`.

**Returns:** 14 findings on current data.

**Example headlines:**
- *The Cure — 1.4 Years Before Songs of a Lost World*
- *Wham! — 10 Months Before Music From the Edge of Heaven*
- *Royal Blood — 10 Days Before How Did We Get So Dark?*

---

### 20. Most-Witnessed Album (`most-witnessed-album`) ✨ v6.0

**What it finds:** the record you have heard the most of, live, across every show.

**Category:** Personal | **Temporality:** Evergreen

The interesting part is that it is usually **not** the album you played most at home. Attendance samples a catalogue differently from listening: it favours whatever an act leaned on live across the years you happened to catch them.

**Ranked by DISTINCT songs, not performances.** Hearing "Story of My Life" at five shows is one song five times; hearing seventeen different songs off one record is knowing the record.

**Data points:** `albumTitle`, `albumMbid`, artist, `distinctSongsWitnessed`, `songsWitnessed`, `totalPerformances`, `showsSpanned`, `firstDate`, `lastDate`, `albumTrackCount`, plus the anchor show's venue/date/year.

**`albumTrackCount` is null more often than you would expect, and that is deliberate.** The MusicBrainz cache's track list describes **one release** while the resolver indexes the whole release-group, so B-sides and expanded editions push the witnessed count above it — Garbage's debut counts 17 witnessed against a cached 12. The count is reported only when self-consistent. **Prose must not claim a fraction when it is null:** "seventeen songs", never "seventeen of twelve".

**Covers are excluded**, as in `road-tested`.

**Every act on the bill counts, not only the headliner (#529).** A set played opening for
someone else is still a set played from the album — Garbage's "four shows" was six once
their opening slots were included.

**Scoring note:** `surpriseFactor` = 6. Span from distinct songs (4 pts ≥ 4, 7 pts ≥ 6, 10 pts ≥ 8).

**Auto-tags:** `#most-witnessed`, `#album-eras`.

**Returns:** 1 finding — there is only one "most".

> **Supply caution.** This detector favours repeat artists by construction. The spec predicted it would land on Social Distortion, Depeche Mode or Howard Jones; ranking by distinct songs rather than show count means it actually lands on Garbage. The rotation pressure is still real, and the per-artist cap that would relieve it ([#277](https://github.com/mmorper/concerts/issues/277) §5d) is **not** shipped — its prerequisite is unmet, `album-trajectory` having published zero posts.

**Example headline:** *Garbage — 17 Songs From The Album That Shares Their Name, Live*

---

### Rejected: "never released another album"

The mirror image of `album-trajectory` — artists with no studio album after the last show — returns 5 findings and **must not be built**. The Roots and Blondie are active bands. *"Nothing since Pollinator"* is true today and becomes a permanent falsehood the moment they release a record, frozen into a permalinked, syndicated post under a first-person byline.

Recorded here so it is not rediscovered as a good idea. See the voice skill's §"Perishable claims".

---

## Planned Detectors (Tier 2)

Tracked in [GitHub issue #68](https://github.com/mmorper/concerts/issues/68). These four detectors were scoped during v4.4.x but deferred — each has a specific reason it can't ship yet. They are declared in `types.ts` but have no implementation in `analyze.ts`.

---

### `genre-outlier` (Deep-Cut)

**What it will find:** Statistical anomaly in genre history — if 95% of shows are punk/rock and you have one country show, surface it.

**Why deferred:** The `genre` field is empty on all concert records. Genre data exists in `artists-metadata.json` but the AudioDB source categorizes ~60% of artists as `Rock/Pop` (a catch-all), making statistical outliers ambiguous.

**Unblock when:** Concert-level genre data is enriched, or a more granular genre taxonomy is available.

---

### `double-header` (Personal)

**What it will find:** Two concerts on the same calendar day — rare enough that each instance has a story.

**Why deferred:** Zero same-day concerts in the current 180-concert dataset. The detector logic itself is trivial and can be implemented now so it activates automatically as new data is added.

**Unblock when:** The archive grows to include a same-day pair, or implement speculatively.

---

### `discography-crossref` (Cultural) — IMPLEMENTED, NOT YET ENABLED

**What it finds:** an artist seen across two or more distinct album cycles. 32 findings on current data (10 with 3+ eras, 5 with 4+). Howard Jones spans six cycles across six shows — never the same set twice.

**The angle is the comedy of timing, not longevity.** *"Six Shows, Six Records"*, not *"Howard Jones: 40 Years"* — otherwise it collides with `artist-longevity`.

> ⚠️ **The old deferral note on this detector was wrong for two minor versions.** It read: *"Requires structured album release date data (album → release year) per artist, which isn't currently in `artists-metadata.json`."* That data shipped in **v3.5.0** — into `discography.json` rather than `artists-metadata.json` — and nobody updated this file. If you are deferring a detector, name the file the data would land in, not the file you happened to be looking at.

**Why not enabled:** supply, not capability. Its findings concentrate on Howard Jones, Tears For Fears, Brian Setzer and Social Distortion, who already hold 13 of 55 published posts. Enabling it now deepens the same well and fights rotation. `detectDiscographyCrossref` is implemented, exported and tested; registering it in `analyze()`'s dispatcher is a one-line change.

**Enable when:** v5.5 (#267 §5d), after ≥2 publication cycles of `album-trajectory`, so one rotation judgement is made with the full detector pool visible.

---

### `temporal-pattern` (Personal)

**What it will find:** Seasonal or day-of-week patterns in concert attendance. *"You go to 70% of your shows in summer. You almost never go in January."*

**Why deferred:** The insight is interesting but the prose is harder to make specific and surprising — low wow-factor relative to other detectors.

**Unblock when:** Other high-value detectors are producing posts and the bar for new content has risen.

---

> **Note for future sessions:** When implementing a Tier 2 detector, follow the pattern in `analyze.ts` — each detector is a function returning `AnalysisFinding[]`, registered in the main `analyzeAll()` dispatcher. Add a corresponding `score{DetectorName}()` case in `score.ts`. Update issue #68 when shipped, and move the detector entry above into the Tier 1 section.

---

## Scoring Rubric (60 points)

Implemented in `scripts/liner-notes/score.ts`. Findings below **20 points** are dropped before prose generation.

> **The score is not comparable across detectors.** It ranks findings *within* a detector and acts as a global floor — nothing more. `surpriseFactor` is a fixed per-detector constant and `specificity` counts however many entities a detector chose to put in its arrays, so a 28 from `historical-moment` and a 28 from `rare-sighting` do not mean the same thing. Selection relies on this: see [Selection Algorithm](#selection-algorithm).

| Dimension | Max | Description |
| --------- | --- | ----------- |
| Specificity | 15 | Named artists and venues — 3 pts each, capped at 15 |
| Span / Scale | 10 | Time span or scope of the finding — thresholds are detector-specific |
| Data Richness | 10 | Availability of enriched metadata for the primary artist |
| Surprise Factor | 10 | Subjective wow-factor of the core insight — fixed per detector |
| Timeliness Bonus | 10 | Proximity to today's date — only applies to timely findings |
| Category Balance | 5 | Underrepresented category bonus |
| **Total** | **60** | |

---

### Specificity (0–15)

`(artists.length + venues.length) × 3`, capped at 15.

A finding with 3 artists and 2 venues scores 15 (the maximum). A finding with 1 artist and 0 venues scores 3.

---

### Span / Scale (0–10)

Each detector uses a different measure of scale. The thresholds are:

| Detector | Measure | 2 pts | 4 pts | 7 pts | 10 pts |
| -------- | ------- | ----- | ----- | ----- | ------ |
| `artist-longevity` | `spanYears` | — | >10 yrs | >20 yrs | >30 yrs |
| `opener-to-headliner` | `gapYears` | — | >10 yrs | >20 yrs | >30 yrs |
| `venue-loyalty` | decade count | — | 2 decades | 3 decades | 4+ decades |
| `calendar-anniversary` | `yearsAgo` | — | >10 yrs | >20 yrs | >30 yrs |
| `geographic-chapter` | `spanYears` | — | >10 yrs | >20 yrs | >30 yrs |
| `rare-sighting` | years ago | — | >10 yrs | >20 yrs | >30 yrs |
| `historical-moment` | years ago | — | >10 yrs | >20 yrs | >30 yrs |
| `venue-ghost` | year span (first→last show) | >5 yrs | — | >10 yrs | >20 yrs |
| `festival-mega-bill` | opener count | 4+ openers | 5+ openers | 7+ openers | 10+ openers |
| `drought-comeback` | `gapYears` | 0–10 yrs | >10 yrs | >15 yrs | >20 yrs |
| `city-pulse` | years ago | — | >10 yrs | >20 yrs | >30 yrs |
| `album-context` | years ago | — | >10 yrs | >20 yrs | >30 yrs |
| `concert-streak` | — | 0 | — | — | — |
| `milestone-marker` | years since concert #1 | — | >10 yrs | >20 yrs | >30 yrs |

---

### Data Richness (0–10)

Applies to the **primary (first) artist** in the finding only.

| Condition | Points |
| --------- | ------ |
| Artist has a bio in `artists-metadata.json` | +5 |
| Artist has at least one track with a `previewUrl` in `artists-top-tracks.json` | +3 |
| Artist has 3+ concert appearances in the archive | +2 |
| **Max** | **10** |

---

### Surprise Factor (0–10)

A fixed subjective weight per detector reflecting the inherent wow-factor of that finding type. For detectors with variable data, the surprise factor scales with the finding.

| Detector | Score | Notes |
| -------- | ----- | ----- |
| `festival-mega-bill` | 4–10 | Opener count ≥10 = 10, ≥7 = 8, ≥5 = 6, else 4 |
| `opener-to-headliner` | 3–9 | Gap ≥20 yrs = 9, ≥15 = 7, ≥10 = 5, else 3 |
| `venue-ghost` | 9 | A room you knew is gone — inherently powerful |
| `rare-sighting` | 9 | Caught once — and never again |
| `album-context` | 6 or 9 | 9 if `isSameArtist`, 6 otherwise |
| `drought-comeback` | 3–9 | Gap ≥20 yrs = 9, ≥15 = 7, ≥10 = 5, else 3 |
| `calendar-anniversary` | 8 | Time-coincidence is inherently compelling |
| `city-pulse` | 8 | Historical context is compelling |
| `historical-moment` | 7 | Grounded with web search; context is specific |
| `geographic-chapter` | 6 | — |
| `concert-streak` | 5 | — |
| `venue-loyalty` | 4 | — |
| `artist-longevity` | 4 | — |
| `milestone-marker` | 3 | Intentionally understated |

---

### Timeliness Bonus (0–10)

Only applies to findings that have a `timeliness` window (currently only `calendar-anniversary`).

| Condition | Points |
| --------- | ------ |
| Within ±3 days of today | 10 |
| Within ±7 days of today | 5 |
| Beyond ±7 days | 0 |
| `isMilestone === true` (10/15/20/25/30/35/40 year anniversary) | +5, capped at 10 total |

Example: a show that is exactly 25 years ago (milestone) and 2 days away scores min(10 + 5, 10) = 10. A show that is 25 years ago but 6 days away scores min(5 + 5, 10) = 10.

---

### Category Balance (0–5)

The scorer pre-computes how many findings fall into each category across the full batch. A finding earns +5 if its category has fewer findings than the average-per-category. This nudges the selection algorithm toward diversity without requiring it.

---

## Selection Algorithm

Implemented in `scripts/liner-notes/curate.ts`. **Rewritten in #231** — selection rotates across detectors rather than ranking all findings by score.

### Why rotation

The score is a **within-detector quality rank and a global floor. It is not a cross-detector comparison.** Two of the six rubric dimensions are properties of the *detector*, not the finding:

- `surpriseFactor` is a hardcoded constant per detector — all 66 `rare-sighting` findings score 9, all 27 `historical-moment` findings score 7.
- `specificity` counts `artists.length + venues.length`, which reflects how many entities a detector chose to put in its arrays.

So ranking ~200 findings by score largely re-ranked the *detectors*, in near-identical order every week. Anything below the tallest detector in its category starved indefinitely: `historical-moment` produced 27 viable findings and published nothing across 56 posts, and `venue-ghost` was next in line. Diversifying on category — three buckets for fifteen detectors — could not fix that, because `deep-cut` alone held 107 of the findings.

### The algorithm

1. **Filter** — drop findings failing the rerun cooldown (same detector + artist within 6 months), the primary-artist cooldown (last 10 posts), or **held** after a recent failure (see below).
2. **Champion** — each detector nominates its single best remaining finding. Fifteen candidates, not two hundred. This is where the score does its real work, comparing findings that are actually comparable.
3. **Pass** — a detector whose champion sits at `MIN_SCORE` sits the round out rather than publishing its weakest finding just because its turn arrived. It stays stale and returns when it has something better. This is *not* a global threshold: it never excludes a category the way the old `STANDARD_THRESHOLD = 30` did.
4. **Rank** — `staleness desc → score desc → id asc`. Staleness is the number of posts published since that detector last appeared; a detector that has never published sorts first. **The comparator is total** — it can never fall through to array order, which is what previously let a stable sort and two adjacent lines in `analyze.ts` decide publication between detectors tied at 28.
5. **Fill** — take `POSTS_PER_RUN` (1; `--seed` uses 10) plus `CANDIDATE_RESERVE` (4; was 2). The reserve is only consumed if an earlier candidate fails a gate, so a normal run still costs **one** generation.

### Held findings — the run's memory of failures

Selection is deterministic, so before November 2026 a finding that failed the fact-checker was picked again the next Monday. Four of the eight Mondays from 2026-09-07 to 2026-10-26 published nothing, and three of those four were the same three findings failing again.

- **Every gate runs per candidate**, inside `generateUpTo`: generation and its inline fact-check, the voice check, and the backstop claim check. A failure at any of them falls through to the next reserve. (The voice and claim checks used to run after the loop had already stopped, so a late rejection ended the run with reserves untried.)
- **Failures are held** in `data/liner-notes-held.json` (`scripts/liner-notes/held.ts`) for `HOLD_WEEKS` (8), with the gate and its reason. A held finding sits out selection and its detector nominates its next-best finding. It returns on its own when the hold expires — the usual cause (a detector bug, a fact-sheet gap) is something that gets fixed. The workflow commits the file even on an empty run.
- `--force` ignores holds, so `--pick "…" --force` retries one deliberately. Deleting an entry releases it early.

Two of those failures were the pipeline's own bugs, fixed at the same time:

- **The fact sheet now lists every show a post names**, not just its subjects (`factSheetSubjectsFor` / `referencedConcerts` in `fact-sheet.ts`). geographic-chapter names the shows that bound a run; the verifier could not see Beach Boys in Phoenix (1988) or The Art of Noise in Boston (1999) and called both true sentences contradicted.
- **The writer gets exact spans and true phrasings** (`exactSpanLines` / `spanPhrasings` in `generate.ts`). `spanYears`/`gapYears` subtract calendar years — 1993-09 → 2023-05 reads as 30 — and the prose repeated them. The fields stay for scoring; the prompt carries the exact span ("29 years, 7 months, 21 days") beside them plus a menu of phrasings computed in code under conservative rules ("more than" means strictly more; "nearly" allows only a small shortfall) ("more than 29 years", "nearly three decades", "25 years almost to the day"). A single truncated figure plus a "say nearly" rule produced "almost 28 years and 3 months" for 28y 3m 22d — false — and killed three of five candidates on 2026-11-30. The fact-checker gets the same span lines in its fact sheet, so the two calls share one arithmetic and a looser-but-true phrasing is not flagged.

`STANDARD_THRESHOLD` is retired; `MIN_SCORE = 20` in `score.ts` is the single floor.

**Measured over 26 simulated weekly runs:** all 15 detectors publish, the first repeat comes at post 16, mean score is 33.5 (up from 33.0), and nothing publishes below 26.

**Deduplication:** unchanged. `--force` bypasses both cooldowns so a recently-covered artist can be regenerated — but publication history is still read for rotation staleness.

> **Note:** normal runs publish one post. Before #231, `select()` returned 2–3 and a post-prose filter in `pipeline.ts` (Stage 5b) discarded all but one — paying 2–3 Claude API calls per published post. That filter was itself a depth-1 detector cooldown ("don't repeat the previous detector"); rotation generalizes it and moves it before generation.

---

## Prose Generation

Implemented in `scripts/liner-notes/generate.ts`.

**Model:** `claude-sonnet-4-6` | **Temperature:** 0.7 | **Max tokens:** 400 (800 for `historical-moment`)

---

### System prompt

The same system prompt is used for every category and detector. It establishes voice, structure, what cultural references are permitted, and a list of banned anti-patterns. The full prompt (as it appears in the code):

```text
You write short, first-person liner notes for a personal concert archive spanning 1984 to present. You are the archive owner.

VOICE
- Always write in first person: "I saw," "I remember," "my concert history." Never "you" or "the archive owner."
- Tone: Product Marketer — warm, inviting, slightly reverent about live music. Like telling a friend about your record collection.
- Self-contained. Never reference "as mentioned above" or anything outside this post.

STRUCTURE
- 2–5 sentences. Aim for 60–150 words.
- Name specific artists, venues, and years from the data provided.
- Include at least one number (years, count, span, gap).
- End with something human: a reaction, a reflection, or a wry observation.

CATEGORY GUIDANCE
- Cultural Context: lead with the broader musical significance, bridge to "my experience of it."
- Personal Connection: lead with "I" and the personal moment, bridge to what it meant.
- Deep-Cut Correlation: lead with the surprising discovery, prove it with specific data, react to it.

CULTURAL CONTEXT RULES
You may include one cultural reference per post — but only if you are confident in it:
- ALWAYS ALLOWED: album names from the data I provide, artist formation years from the data, genres from the data.
- ALLOWED WITH CARE: major album release years for well-known artists, career milestones. Frame as approximate memory: "around the time," "they had just released," "that was the era of." Never cite specific dates or numbers not in my data.
- NEVER: chart positions, sales figures, cultural events unrelated to the artist, exact release dates not in the data, comparisons like "one of the greatest."
When in doubt, leave it out — the concert data is interesting enough on its own.

ANTI-PATTERNS
- No superlatives without data evidence ("legendary," "iconic").
- No vague gestures ("a celebrated career," "decades of influence").
- No filler ("it goes without saying," "needless to say").
- Never use the words "journey" or "tapestry."
- Every sentence must contain a specific fact.

OUTPUT
Return only the prose. No headline, no label, no preamble. Just the sentences.
```

---

### User prompt structure

Each finding gets its own API call with a user prompt assembled from the finding's data. The prompt has four sections:

```text
CATEGORY: personal
HEADLINE: Howard Jones: 39 Years of Shows
DETECTOR: artist-longevity

DATA POINTS:
{ ...finding.dataPoints as JSON ... }

ADDITIONAL CONTEXT (grounded in our data — Tier 1 only):
howard-jones: formed: 1983 | genres: Synth-pop, New Wave | albums in data: Human's Lib, Dream Into Action

INSTRUCTION:
This is a Personal Connection post. Lead with "I" and the specific personal moment.
Make it feel like a memory being surfaced for the first time, not a summary of facts.

Write the liner note prose now.
```

**Cultural context injection (`buildCulturalContextData`):** For up to 2 artists in the finding, the prompt includes any of the following that are present in the enriched data: `formed` year, `genres` array, and up to 3 unique album names from `artists-top-tracks.json`. Nothing is fabricated — if the data doesn't have it, it isn't included.

**Category instructions** (appended per-finding):

| Category | Instruction snippet |
| -------- | ------------------- |
| `cultural` | Lead with broader musical significance, bridge to your personal experience. Opening line should frame why this matters beyond your concert history. |
| `personal` | Lead with "I" and the specific personal moment. Make it feel like a memory being surfaced, not a summary of facts. |
| `deep-cut` | Lead with the surprising discovery, prove it with specific data points, then react with genuine surprise or delight. |

---

### Historical Moment: agentic web search

The `historical-moment` detector uses a different prompt and an **agentic loop** instead of a single API call.

The user prompt adds a search task before asking for prose:

```text
SEARCH TASK: Before writing, search the web for major world events and cultural happenings
in {month} {year} and in {city} during {year}. Focus on events that would resonate with a
concert-goer: music industry news, cultural moments, political events, sports, anything that
defined that moment in time. Only reference events you find in search results — do not invent
historical context.

Write the liner note prose now, weaving in 1–2 real historical details from your search.
```

The API call uses Anthropic's built-in `web_search_20250305` server-side tool (max 3 uses per call). After each `tool_use` response, the pipeline sends a continuation turn and loops until `stop_reason === "end_turn"` or 5 iterations, whichever comes first. This is why `historical-moment` uses 800 max tokens — multi-turn tool use requires headroom.

---

### Validation

After generation, prose is checked against three rules before being accepted. Failures are logged and the post is skipped (not thrown):

| Rule | Check |
| ---- | ----- |
| Word count | 40–500 words |
| First person | Must contain `" I "`, `"I "` at start, `" my "`, or `"my "` at start |
| Year mention | Must include at least one year from the finding's `years` array |

---

### Claim check (#529)

`checkVoice`/`checkSocial` catch *wording* — banned phrases, budgets, a handful of specific
fabrication shapes. Neither reads what a sentence **claims**, so a wrong count, a wrong
"first/last/only", or a claim the setlists contradict shipped straight past both. The
2026-09-10 sweep found 180 false claims in 47 of 55 published notes this way — see #526,
#527, #528 for the fixes and #529 for this mechanism.

Two modules, one Claude call per post:

- **`scripts/liner-notes/fact-sheet.ts`** — deterministic, no API call. `buildFactSheet()`
  assembles everything the archive's own data can support about a post's subjects: every
  show by each artist (headliner **and** opener, through `artist-aliases.json`), every show
  at each venue plus its closure status, album timing and setlists for those nights, an
  archive-wide summary, a fixed "not in the data" disclaimer (birth year, residence, crowd
  size, set times, ticket stubs), and any rows from **`data/owner-facts.json`** — a small
  hand-kept file of personal facts the owner has confirmed, so a true fact outside the
  concert data (e.g. "I lived in Orange County around 1992") does not get flagged forever.
  Every listed show carries its place in the archive (`show #150`, date order — the same
  count `milestone-marker` uses), and an artist's guest spots on another act's set are
  listed from the setlist `with` field, with the guest named on the host's setlist line.
  Without those two, every milestone and every `guest-bridge` note was rejected as an
  invented number or as a claim about someone with "0 shows" — which stalled the weekly
  run for three Mondays in Sep–Oct 2026, since selection is deterministic and the same
  doomed candidates came up each week.
- **`scripts/liner-notes/verify-claims.ts`** — one Sonnet 5 call (adaptive thinking, effort
  `"medium"`) per post: the fact sheet plus every copy field (headline, prose, hook, caption,
  beats). Returns a JSON array of issues — `{ field, sentence, kind, severity, evidence,
  replacement? }`. `kind` is one of `contradicted` / `invented-number` / `stale-relative-time`
  / `external` / `personal-invented` / `internal`. Severity is decided per issue, not per
  kind: `must-fix` (contradicted, invented-number, stale-relative-time, internal, any chart
  or sales claim, or an external claim the model is confident is false) blocks; `review`
  (an unconfirmable external claim, or a personal fact the fact sheet cannot vouch for) is
  logged but never blocks.

**Wired in twice, matching the two places a false claim can ship:**

- **Authoring.** `generate.ts`'s prose retry accepts an optional `verifyClaims`/`getFactSheet`
  (absent skips the check entirely). A must-fix issue becomes retry feedback: named, and fed
  back for a rewrite. Prose gets one extra attempt (`CLAIM_CHECK_ATTEMPTS = 2`); pipeline Stage
  4b also runs a backstop check on the final prose so the `historical-moment` web-search path
  is covered too, and drops the candidate on a must-fix issue exactly like a `checkVoice` error.
- **Post time.** `scripts/syndication/run.ts`'s `verifyPayloads()` checks every candidate
  payload — liner notes and On This Day alike — against **today's** data, before drawing or
  posting. A must-fix issue makes the payload ineligible; the run log names the sentence and
  the evidence. **Block and report, never rewrite at post time.**
- **Social copy and On This Day** are no longer claim-checked while they are written. The
  social writer's judge checks every statement against the brief instead (see
  [The social writer](#the-social-writer)); the post-time check above still applies to
  anything that reaches syndication.

**Cached, not re-spent.** `scripts/syndication/claim-cache.ts` keys a verdict on a hash of
(fact sheet + copy) — not the slug alone — in `data/claim-checks.json`, mirroring the
syndication ledger's shape (committed, `version`-checked, throws on corruption rather than
silently re-checking everything). A data refresh that moves a show under a post changes the
fact sheet text, which changes the hash, which forces a fresh check automatically — no
separate invalidation logic to keep in sync.

**An empty run is alerted, not silent.** When every candidate fails (or none is selected),
the pipeline writes `published=0` to `$GITHUB_OUTPUT`, emits a `::warning::`, and reports one
alert to the owner's email (`scripts/liner-notes/run-alert.ts`; absent `OWNER_ALERT_*` →
logged only). The email goes once when empty runs start, and once when a run publishes again.
A crash counts as publishing nothing. The workflow commits the held list first, then **fails
the run** — a red run makes GitHub email the owner too, and is kept as the backup. Until
November 2026 it was a green run with a warning, and four empty Mondays went unnoticed.

**Ambiguity means stop**, the kill switch's own posture: if the verifier itself fails (a bad
API response, malformed JSON), the post is held — skipped this run, not published unchecked.

**Calibration, not a fixed pass bar picked in advance.** `npm run verify-claims --
--dump-prompts <dir>` writes the exact system/user prompt per post with **no network call**,
so the model can be evaluated by a Claude Code subagent on the plan's own usage rather than
the API — see the "Testing without API spend" comment on #529 for the full method (dump the
pre-sweep and corrected corpora, fan out subagents, score locally against
`git diff 27bb24f c44cdc9 -- public/data/liner-notes.json`).

---

## Claude Code Skills

Two Claude Code skills support ongoing work on the liner notes system. They are loaded automatically by Claude Code when the task context matches.

---

### `liner-notes-voice` (`.claude/skills/liner-notes-voice/SKILL.md`)

**When it activates:** Writing or reviewing prose — editing the system prompt in `generate.ts`, reviewing AI-generated posts for voice consistency, writing test fixtures, or deciding whether a cultural reference is permitted.

**What it contains:**

- The full voice brief with do/don't examples
- Structural rules (sentence count, required number, human ending)
- Category-specific example posts for Cultural, Personal, and Deep-Cut
- The **cultural context confidence tier system** (Tier 1 / Tier 2 / Tier 3) with examples of what each permits
- A full banned-phrase list with reasons
- A pre-acceptance validation checklist
- API parameter guidance (temperature rationale)

**Cultural context tiers (summary):**

| Tier | What's allowed |
| ---- | -------------- |
| Tier 1 — Always | Artists, albums, genres, dates already in `concerts.json` or enriched data |
| Tier 2 — Approximate only | Major career milestones for well-known artists; must use hedged language ("around the time," "they had just released") |
| Tier 3 — Never | Chart positions, sales figures, unrelated cultural events, exact dates not in the data |

---

### `liner-notes-pipeline` (`.claude/skills/liner-notes-pipeline/SKILL.md`)

**When it activates:** Technical work on the pipeline — adding or modifying detectors, debugging runs, understanding the data flow, adding output formats, or integrating liner notes into the build pipeline.

**What it contains:**

- Pipeline overview diagram (`analyze → score → generate → curate → pipeline`)
- Key file reference table
- CLI flag reference
- Detector table with trigger conditions, categories, and auto-tags for all Tier 1 detectors
- Detector contract rules (what every detector must and must not do)
- Scoring rubric summary
- Deduplication rules and override behavior
- Deep link URL patterns
- **Pipeline isolation rules** — the pipeline runs only in its own workflow, so it cannot break the main build; a crash or an empty run fails loudly (non-zero exit, red workflow)
- Output schema reference

---

Full type definitions live in `scripts/liner-notes/types.ts` (pipeline) and `src/types/liner-notes.ts` (app-facing).

### `AnalysisFinding` (pipeline internal)

```typescript
{
  id: string                    // Deterministic, e.g. "longevity-depeche-mode"
  detector: DetectorName        // See detector list above
  category: "cultural" | "personal" | "deep-cut"
  temporality: "evergreen" | "timely"
  timeliness?: { relevantDate, windowStart, windowEnd }
  headline: string              // 5–12 words
  dataPoints: Record<string, unknown>  // Detector-specific structured data
  artists: string[]             // Normalized names ("depeche-mode")
  venues: string[]              // Normalized names ("the-hollywood-bowl")
  years: number[]
  suggestedImage?: { type: "artist"|"venue"|"album", ... }
  suggestedTrack?: { artistNormalized, trackName?, recordedByNormalized?, albumName? }
  tags: string[]                // Auto-derived ("#artist-longevity", "#multi-decade")
  score?: number                // Populated by scorer (0–60)
  prose?: string                // Populated by generator
}
```

### `LinerNotesPost` (public, in liner-notes.json)

```typescript
{
  id: string                    // Same as AnalysisFinding.id
  slug: string                  // URL-safe permalink key
  category: PostCategory
  temporality: PostTemporality
  headline: string
  prose: string
  image: { url, alt, source: "artist"|"venue"|"album"|"placeholder", ref?, albumName?, credit? }
  audio?: { trackName, artistName, albumName, previewUrl, albumArt, streamingUrl, source: "itunes",
            role?: "subject" | "best-known" }   // set only when the post names a song (#299)
  artists: string[]
  venues: string[]
  years: number[]
  tags: string[]
  deepLinks: { label, url, type: "artist"|"venue"|"timeline" }[]
  relatedSlugs: string[]        // 0–2 related posts by shared artists/venues/tags
  score: number
  detector: string
  publishedAt: string           // ISO timestamp
}
```

### `LinerNotesData` (root of liner-notes.json)

```typescript
{
  generatedAt: string
  dataHash: string              // First 8 chars of SHA256 of concerts.json
  posts: LinerNotesPost[]       // Newest first
  metadata: {
    totalPosts: number
    averageScore: number
    lastPipelineRun: string
    concertsAnalyzed: number
    feedUrl: string
  }
}
```

---

## Artist Alias Map (#227)

Artist *name* is not artist *identity*. The archive stores every billing as a separate artist:

```
The Brian Setzer Orchestra          1995, 1998, 2002, 2017
Brian Setzer '68 Comeback Special   2000
Brian Setzer and the Nashvillians   2009
Brian Setzer                        2024
```

Eight shows, four marquees, one man. A cover detector that doesn't know this announces *"you've heard Rock This Town from four different artists."*

**`data/artist-aliases.json` — hand-maintained.** There is no parser and no derivation; nothing in the concert data can infer that The Brian Setzer Orchestra is Brian Setzer. Add rows by hand. It sits in `data/` alongside `venue-status.csv`, the existing hand-maintained precedent — *not* `public/data/`, because nothing at runtime reads it.

### Two relations, and the distinction is the point

| Relation | Behaviour | Example |
| -------- | --------- | ------- |
| `sameAct` | **Collapse.** Different marquees, one act. | the four Setzer billings |
| `sharesMember` | **Link, never collapse.** Different acts, a person in common. | Oingo Boingo ↔ Danny Elfman |

Over-collapsing is the more expensive mistake, because it destroys findings silently rather than producing visibly silly ones. Danny Elfman playing Oingo Boingo songs at the Hollywood Bowl 35 years later is a story *precisely because* they are two different acts. Same for Wham! ↔ George Michael and Brian Setzer ↔ Stray Cats.

`sharesMember` also carries setlist guests who never appear on a bill — Terri Nunn → Berlin, Gwen Stefani → No Doubt, Brian Baker → Bad Religion. That link is what lets a guest resolve to an act actually seen.

### Consumers

Three, since #227 Q4:

| consumer | reads | uses |
| -------- | ----- | ---- |
| liner notes pipeline | `data/artist-aliases.json` via `scripts/liner-notes/artist-aliases.ts` | both relations |
| Artist scene (SPA) | `/data/artist-aliases.json` via `src/utils/artistAliases.ts` | `sameAct` only — merges the mosaic cards |
| MCP server | `/data/artist-aliases.json` via `workers/mcp-server/src/aliases.ts` | `sameAct` only — merges artist history |

The two readers outside the pipeline are deliberately narrower: they use `sameAct` and ignore `sharesMember`. That relation exists to keep acts *apart*, so folding Oingo Boingo into Danny Elfman in the mosaic would invert its purpose.

`scripts/sync-artist-aliases.ts` publishes the source file to `public/data/`, wired into `build-data` so the two can't drift. The MCP reads it from the live site like every other data file.

### Failure mode

An artist with no entry resolves to itself: no collapse, no relations, never an error. An empty or malformed file degrades to the identity map, which is exactly today's behaviour. A test asserts every slug in the map matches an artist that actually appears on a bill, since a typo'd slug would otherwise silently never match.

**No `successor` relation.** Joy Division → New Order is the obvious candidate and Joy Division isn't in the archive, so it would be speculative. Add it when something needs it.

---

## Song Joins (#229)

Until #229 every detector took `concerts: Concert[]` and none had ever opened a setlist — 2,700-odd performances across 159 concerts, entirely unexploited. `scripts/liner-notes/setlists.ts` builds the index and five detectors join against it.

| Detector | The join | Tag |
| -------- | -------- | --- |
| `artist-longevity` | the song played at **every** show on record | `#never-left` |
| `opener-to-headliner` | the song played in **both** roles | `#same-song` |
| `drought-comeback` | what they opened the **comeback** with | `#first-song-back` |
| `rare-sighting` | what the **only** night opened and closed with | `#only-setlist` |
| `venue-ghost` | the **last** song played in a room that's gone | `#last-song` |

`artist-longevity` absorbs `never-left` and `venue-ghost` absorbs `last-song-standing`, both from #228 — two detectors telling one story would spend two rotation slots on it.

### Three rules

**The index is keyed on date + artist, never `concertId`.** Row ids are re-import artifacts; keying on one shipped a duplicate post in #242.

**Tape entries are excluded.** setlist.fm marks PA music, walk-on tracks and video interludes with `tape: true`. Taking the literal last row made `venue-ghost` claim RFK Stadium closed with an AC/DC record played over the fireworks, when the Foo Fighters' last song was *"Best of You"*. Same for the first song back: #229 records New Order returning after 37 years with a Wagner prelude, but that entry is tape — they actually opened with *"Regret"*.

**Song data is a join, never a lone title.** The rule from the issue: delete the song from the sentence, and if the story still stands, the song was garnish. `generate.ts` carries this as an explicit prompt section, because the data points alone don't stop a model naming a title and moving on.

### Degrading silently

A concert without a setlist produces the same finding it always did, minus the song detail — the pipeline never emits a stub sentence or a half-populated data point. Asserted directly: running `analyze()` with and without the index yields identical finding ids and counts.

### Scoring

A finding carrying a song join earns **+2 Data Richness**. Without it the enrichment mostly wouldn't surface: selection publishes each detector's highest-scoring finding, and both `rare-sighting`'s and `venue-ghost`'s champions were findings with no setlist on record — 42 of 68 enriched rare-sightings would have sat behind one that had nothing to say. The bonus only ranks findings against others from the same detector, which is all the score is for.

---

## Setlist Deep Links

A finding that is about **one specific night** sets `AnalysisFinding.concertDate`, and `buildDeepLinks` turns it into a `?show=` link into that night's setlist (#198):

```text
/?scene=artists&artist=social-distortion&show=2024-12-05
```

Grammar and the full list of surfaces that emit it: [docs/DEEP_LINKING.md](DEEP_LINKING.md).

### Which detectors set it

| Sets `concertDate` | Why not |
| ------------------ | ------- |
| `calendar-anniversary`, `rare-sighting`, `historical-moment`, `festival-mega-bill`, `city-pulse`, `album-context`, `milestone-marker` | — |
| `genre-outlier` | Only when the outlier is a single show |
| `artist-longevity`, `venue-loyalty`, `drought-comeback`, `venue-ghost`, `opener-to-headliner`, `geographic-chapter`, `concert-streak` | Span several nights — there is no single night to anchor to. `drought-comeback` and `opener-to-headliner` each concern two specific shows and could carry one once it's decided which; tracked with the song-join work in [#229](https://github.com/mmorper/concerts/issues/229). |

> **History:** for the archive's entire life this emitted nothing — the field existed and no detector ever set it, so all 56 posts shipped without a setlist link. `calendar-anniversary` had a `concertDate` key inside its `dataPoints` and `album-context` had a local variable of that name, which is how a grep made it look wired.

### Two invariants

1. **`artists[0]` must have headlined `concertDate`.** The link pairs the finding's primary artist with the date, so a detector that puts a different artist first produces a link to a night that artist didn't play — exactly what `city-pulse` did before [#239](https://github.com/mmorper/concerts/issues/239).
2. **The night must actually have songs on record.** `CurateOptions.datesWithSetlists` is built from `setlists-cache.json`; a link is only emitted for nights in it. 118 of 184 concerts qualify. A link promising a setlist and opening an empty panel is worse than no link. Omitting the option emits unconditionally, which is what the unit tests rely on.

Both are asserted in `test/pipeline/liner-notes-integrity.test.ts` against the real published feed.

---

## Image & Audio Resolution

### Image priority chain (`curate.ts → resolveImage`)

1. Detector's `suggestedImage` hint → artist photo, venue photo, or album art
2. Album art from primary artist's top tracks
3. Artist photo from artist metadata
4. Venue photo from venue metadata
5. Placeholder: `/images/venues/fallback-active.jpg`

Apple Music album art URLs are upsized from `100x100` to `600x600` automatically.

### `ref` is the source of truth, `url` is derived

Every non-placeholder image carries a `ref` — the normalized venue or artist key
it came from (plus `albumName` for album art). **`ref` is authoritative; `url` is
a cache.** Never hand-edit `url`: Stage 5c recomputes it from `ref` on the next
run and your edit disappears.

This exists because a resolved third-party URL can be revoked at any time.
Google Places photo URLs die when the underlying photo is unpublished from a
place listing — a *content event*, not an expiry clock, so it cannot be avoided
by tuning a TTL or refreshing more often. Before #252 a post froze the URL at
publish time and nothing ever revisited it, so a revoked photo meant a broken
image on the live site indefinitely. `venues-metadata.json` and
`artists-metadata.json` already self-heal on the weekly data refresh; resolving
through `ref` lets published posts inherit that healing.

### Stage 5c: image refresh (`refresh-images.ts`)

Runs over **every** post on every pipeline run — new and long-published:

1. **Backfill** `ref` on posts written before the field existed.
2. **Re-resolve** `url` from `ref` against current metadata. Local, no network.
3. **Validate** remote URLs with a `HEAD` request. On a definitive `4xx`, walk
   the post's own artists/venues for a live alternative, and only settle for the
   placeholder if nothing resolves.

Two deliberate properties:

- **It runs before the no-new-posts early return.** Image rot is independent of
  whether a run produced content; skipping the refresh on a quiet week is exactly
  how a post stays broken.
- **A `5xx`, timeout or network error never downgrades a post.** Only a `4xx` is
  treated as evidence the image is gone. Otherwise one bad CI run could rewrite
  every post to a placeholder at once.

Step 3 hits the image CDNs directly, **not** the Google Places API — no key, no
quota, no billing. Posts whose image changed are also re-fed to OG card
generation in Stage 8, since a card composited from a revoked photo is stale the
same way the post was.

Runnable on its own, without an Anthropic key or a generation cycle:

```bash
npm run refresh:liner-note-images            # repair and write
npm run refresh:liner-note-images -- --dry-run
```

### Audio resolution (`curate.ts → resolveAudio`)

Most posts are about a night, an artist or a venue, and play the artist's
best-known previewable track. A handful are about **one specific song**, and for
those the footer plays that song (#299).

A detector opts in by setting two fields on `suggestedTrack`:

| field | meaning |
| ----- | ------- |
| `artistNormalized` | whose best-known track is the **fallback** — the act the post is about |
| `trackName` | the subject song |
| `recordedByNormalized` | **whose recording of it to look for** |

The last one is not a formality. The act that played a song live is often not
the act that recorded it, and searching the wrong one returns a confidently
wrong result: iTunes answers `Nile Rodgers` + `"Notorious"` with *Axel F*. A
`trackName` without a `recordedByNormalized` is ignored.

**Order of preference:**

1. The song itself, fetched from iTunes ahead of the build and verified.
2. The song, if it happens to be in the cached top tracks — the recording
   artist's list is searched before the post's own artist.
3. The artist's best-known track, tagged `role: "best-known"` so the player can
   say *"Not the song above — here's what they're best known for."*
4. No audio.

**Two guards, and both are load-bearing.** A candidate is accepted only if its
title folds equal through `foldSongTitle()` *and* it is by the artist asked for.
Title alone is not enough: searching `Gorillaz` + `"The Valley of the Pagans"`
returns a **lullaby cover by Sweet Little Band** as result #1, with the right
title and a working preview. Whatever is chosen is written into
`liner-notes.json` and permalinked, so an unverified result is permanent — an
honest labelled fallback beats a wrong song.

**Cost and failure.** One iTunes call per published post that names a song, so
roughly one request a week — negligible against the budget that constrains the
artist sweep. Nothing here throws: a failed lookup falls back, and a **403 stops
the sweep** rather than retrying, because a 403 means the client is blocked and
every later request will fail the same way.

Which detectors set a subject song, and which deliberately do not:

| detector | subject song | why |
| -------- | ------------ | --- |
| `full-circle` | `dataPoints.song`, recorded by the original act | the post *is* the song |
| `guest-bridge` | the song walked on for, recorded by the **host** | the guest's own act stays the fallback |
| `road-tested` | the song heard furthest ahead of the record | ties break on title, so a rerun is stable |
| `rare-sighting` | — | knows *two* songs and the story is the night; `openedWith`/`closedWith` are `describeSong` output, so a cover arrives as `"Song (X cover)"` |
| `most-witnessed-album` | — | the subject is a record, and `songs` is a Set with no per-song counts — there is no principled "the one to play" |

---

## Frontend Components

All components live in `src/components/liner-notes/`.

| Component | Route / Role |
| --------- | ------------ |
| `LinerNotesPage.tsx` | `/liner-notes` — blog feed, category filter chips, pagination (10 per page) |
| `LinerNoteCard.tsx` | Individual post card — image, prose, mini player, deep links |
| `LinerNotePermalink.tsx` | `/liner-notes/:slug` — full post view, related posts, JSON-LD structured data |
| `LinerNoteMiniPlayer.tsx` | Inline audio player (iTunes 30s preview) |
| `CategoryFilterChips.tsx` | Pill buttons for All / Cultural / Personal / Deep-Cut |
| `PageNav.tsx` | Shared nav: Archive, Liner Notes, What's Playing, About |

**Category accent colors:**

| Category | Display Label | Accent |
| -------- | ------------- | ------ |
| `cultural` | The Scene | `#1e3a8a` (New Wave blue) |
| `personal` | I Was There | `#5b21b6` (Alternative violet) |
| `deep-cut` | Deep Cuts | `#0e7490` (Teal) |

---

## Performance & Cost

| Step | Typical Duration |
| ---- | ---------------- |
| Analysis (9 detectors, no API) | ~500 ms |
| Scoring | ~50 ms |
| Prose generation (1 post × Claude API) | ~10 seconds |
| **Full run** | **~12 seconds** |

- **API cost:** ~$0.03–0.05 per weekly run (one call; #231 removed the 2–3 generate-then-discard calls)
- **Requires:** `ANTHROPIC_API_KEY` in environment (only needed for generation; `--analyze-only` and `--dry-run` work without it)

---

## Maintenance Notes

### Finding ids must be stable

`AnalysisFinding.id` is load-bearing, not cosmetic: `mergePosts` deduplicates published posts on it, and slug preservation (#234) looks the previous post up by it. An id that changes for the same story republishes it as a *new* post with a `-2` slug rather than replacing the old one.

**Never key an id on `concert.id`.** Row ids are re-import artifacts — the same warning `docs/DEEP_LINKING.md` gives for URLs applies here for the same reason. `festival-mega-bill` did, and it shipped two posts about the Foo Fighters at RFK Stadium on 2015-07-04, six months apart (#242).

Use stable content instead — date plus headliner is what both this and the deep-link grammar settled on:

```ts
id: `festival-mega-bill-${slugify(`${concert.date}-${concert.headliner}`)}`,
```

A test renumbers every `concert.id` and asserts no finding id moves.

### Adding a new Tier 1 detector

1. Add the detector name to `DetectorName` in `scripts/liner-notes/types.ts`
2. Implement `detect{Name}(concerts, metadata): AnalysisFinding[]` in `analyze.ts`
3. Register it in the `analyzeAll()` dispatcher
4. Add a `score{Name}()` case in `score.ts` returning a `ScoreBreakdown`
5. Add category voice guidance to the system prompt in `generate.ts` if needed
6. Update this doc — add a detector section above and remove it from the Tier 2 section

### Promoting a Tier 2 detector to Tier 1

Same steps as above. File a GitHub issue before starting, link it in the Tier 2 section, then remove the entry when shipped and close the issue.

### Updating prose voice rules

Edit `generate.ts → buildSystemPrompt()`. See the `liner-notes-voice` Claude Code skill (`.claude/skills/liner-notes-voice/`) for the full voice brief used during content reviews.

### Running the pipeline manually

See the [Running the Pipeline](#running-the-pipeline) section above for full flag reference and stage-by-stage behavior.

---

## Related Documentation

| Topic | File |
| ----- | ---- |
| Data pipeline (full build-data flow) | [docs/DATA_PIPELINE.md](DATA_PIPELINE.md) |
| URL deep link patterns | [docs/DEEP_LINKING.md](DEEP_LINKING.md) |
| Voice & tone guidelines | `.claude/skills/liner-notes-voice/SKILL.md` |
| Pipeline skill reference | `.claude/skills/liner-notes-pipeline/SKILL.md` |
| Original design spec | [docs/specs/implemented/agentic-liner-notes-v3.md](specs/implemented/agentic-liner-notes-v3.md) |
