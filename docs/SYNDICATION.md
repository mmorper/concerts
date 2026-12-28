# Social Syndication

How the archive posts to social channels, and how to stop it.

The site is canonical. Every social post is a deliberately lossy pointer back
to it — the goal is clicks to the archive, not an audience on someone else's
platform. This is the **POSSE** pattern: Publish on your Own Site, Syndicate
Elsewhere.

Design rationale lives in [`specs/future/global-social-syndication.md`](specs/future/global-social-syndication.md);
this doc is how to operate it.

---

## 🛑 Stop everything

### From a phone

**Actions → Syndicate → Run workflow → mode: `pause`.** Leave `channels` blank
to stop everything, or name one to stop only that. Add a `reason` — it goes
into the commit.

That is the whole procedure. The workflow writes the switch, commits it and
pushes, so it takes effect exactly the way a pause from a laptop does. `resume`
is the same dialog with a different mode.

It runs before the workflow's own kill-switch gate on purpose: that gate skips
every later step when the switch is engaged, which would otherwise make
`resume` the one mode that could never run.

### From a machine

```bash
npm run syndicate -- --pause "why"
npm run syndicate -- --pause "why" --channels mastodon   # one channel only
npm run syndicate -- --resume
npm run syndicate -- --resume --channels mastodon
git add data/syndication-pause.json && git commit -m "chore: pause syndication" && git push
```

Or `/social-pause` in Claude Code, which does all of that including the push.

**It only takes effect once pushed.** The scheduled workflow reads the switch
from the repository, not from your machine. A pause sitting in a working copy
stops nothing. The workflow path above pushes for you, which is most of why it
exists.

Check state at any time:

```bash
npm run syndicate -- --status
```

`--status` lists the global switch *and* every channel stopped on its own, even
while the global one is engaged — so "what is actually off" is one question
with one answer, rather than something you discover after resuming.

For an immediate stop that does not wait on CI, also disable the **Syndicate**
workflow in the GitHub Actions UI. Useful, but not the mechanism — a workflow
disabled in a web UI is invisible in the code, and six months later nobody
knows why it happened or that it did.

### One channel, not all of them

Mastodon misbehaving should not cost Bluesky its posts. A `channels` map in the
same file stops one and leaves the rest running:

```jsonc
{
  "paused": false,
  "channels": {
    "mastodon": { "paused": true, "reason": "instance is down", "pausedAt": "..." }
  }
}
```

Every rule below applies again, scoped: a malformed channel entry pauses **that
channel**, `SYNDICATION_PAUSED_CHANNELS=mastodon` pauses it whatever the file
says, and no environment variable can resume one.

**The global switch outranks the map.** `paused: true` stops every channel
regardless of what the map says, because "stop everything" has to mean it. For
the same reason, resuming one channel does not lift a global pause — the CLI
says so rather than letting you think it worked.

**Retraction still works on a paused channel.** You pause a channel precisely
when you may need to pull something off it.

### How the switch behaves

`data/syndication-pause.json`, committed. Two independent layers honour it: the
workflow gates its own step (for every mode except `retract`, which only
deletes), and `run.ts` checks before anything reaches an adapter.

The defaults are deliberately asymmetric — **ambiguity means stop**:

| State | Result |
|---|---|
| File missing | Active. The normal state needs no ceremony. |
| `paused: true` | Paused. |
| Malformed or unreadable | **Paused**, and says why. |
| `SYNDICATION_PAUSED=1` | Paused, whatever the file says. |
| `channels.<name>.paused: true` | That channel paused; the rest keep posting. |
| A malformed channel entry | **That channel** paused. Same asymmetry, scoped. |
| `SYNDICATION_PAUSED_CHANNELS=mastodon` | Those channels paused, whatever the file says. |

The malformed case is inverted from the ledger, which *throws* on corruption
because silently starting fresh there would re-post everything. Here, "I cannot
tell" has to read as "do not post".

**No environment variable can force a resume.** An emergency stop should work
from anywhere; an emergency start should require editing the file that records
why it stopped.

**Still works while paused:** retraction (a kill switch that disabled the undo
would be the wrong shape), ledger seeding (writes no posts), and dry runs.
From the GitHub workflow only retraction runs while paused; seeding and dry
runs work from the command line.

---

## 🗑 Unpublish something

```bash
npm run syndicate -- --retract <slug>
```

Deletes the post from every channel it went to. The ledger stores the returned
post IDs precisely so this is possible — it is impossible to retrofit once
those IDs are gone, which is why it shipped in Phase 1 rather than later.

This matters more than it looks. A note deleted from the site leaves its social
copies standing on servers we do not control. Retraction is the answer to that,
and the reason full automation was acceptable at all.

---

## ✏️ Correct something

```bash
npm run syndicate -- --correct <slug>
```

Or **Actions → Syndicate → Run workflow → mode: `correct`**, with the slug. The
channel credentials live only in GitHub Actions, so the workflow is the usual way.

Replaces a live post with the note's current copy, on every channel it is live
on. Fix the note first — `liner-notes.json` is the source — merge, then run this.

**Retraction is the wrong tool for a post that is wrong rather than unwanted.**
Any ledger row blocks a slug forever, so a retracted post never comes back,
corrected or not. That is how "My West Coast Chapter" — "I never left California
once" — would have stayed down after its note was fixed (2026-09-10).

**Order is the safety.** The corrected payload is built and its card drawn
*before* anything is deleted, so an ineligible or undrawable correction leaves
the old post standing. If the delete lands and the repost fails, the row is
marked `pendingCorrection` — still blocking every normal run — and running
`--correct` again posts without deleting a second time. The replaced post's
identifiers move into the row's `corrections` history rather than disappearing.

**It honours the pause switch**, unlike retraction: a correction publishes.

---

## 🎬 Post a video

One video at a time, to Instagram only. The owner approves each exact post once. It then
posts itself on the day he approved, or someone starts it by hand.

Each post is a file in `data/reels/`: the caption, the video's and the cover's public
addresses, and `approved`. The code is `scripts/syndication/reel.ts`.

1. **Get the owner's approval** of the caption, the video, the cover and putting the files
   online. This repo and its Actions logs are public, so a draft caption never goes in either.
2. **Host the files**, on the owner's Mac (its `.env` has the `R2_MEDIA_` keys). Write the
   approved `caption` to `data/reels/<slug>.json`, then
   `npm run reel -- now-spinning --upload film.mp4 cover.jpg`. Run `npm run reel -- now-spinning`
   for the approval code, add `"approved": { "on": "YYYY-MM-DD", "of": "<code>" }`, and only then
   commit the file. To queue it, put `"postOn": "YYYY-MM-DD"` in `approved` before that run. The
   code is made from the caption, both files and the day, so changing any of them voids the
   approval.
3. **Dry run:** Actions → Syndicate → mode `reel-dry-run`, slug `now-spinning` (or
   `npm run reel -- now-spinning`). It fetches both files, checks them against their recorded
   hashes, prints every field Instagram would get, and lists anything still in the way. It is
   given no Instagram credentials, so it can't post.
4. **Post now** (a video with no `postOn`, or on its day): the same dialog with mode `reel`.
   It refuses without a matching approval, while posting is paused, if the ledger already has
   the video, if anything else has posted that day, or on a day kept for an On This Day post.

**Queued videos.** The hourly Syndicate runs post a video on its `postOn` day, from 09:00
Los Angeles time, and never on another day. No note goes out that day, new, archived or
being retried, and the plan moves around it. Pick a day that isn't kept for On This Day: the dry
run checks. If a show added later makes it an On This Day day, that post keeps the day and the
owner is told by email that the video needs a new one. A
network failure, or a copyright check that hasn't finished, is tried again on the next run. A copyright stop is not: the run writes
`stopped` into the file, and removing it takes the owner's decision. Either way, a video that
didn't go out reaches the owner by email (once posting resumes, if everything was paused). To take one out of the queue, delete its file.

**A known recording in the video.** Instagram checks the upload before it is published and says
whether it found a copyright match. By default a match, or no clear answer, stops the run with
nothing published. If the owner has said to publish anyway, add `"evenIfFlagged": true` to
`approved`, then run the dry run again: that choice changes the approval code. A clean check is not a promise: Instagram can still mute or block a Reel later.

**Look before you post.** Instagram's API has refused every delete, so a bad post has to be
deleted in the app. Mode `retract` with slug `reel-now-spinning` then records that it is gone.
A retracted slug never posts again, so a corrected video needs a new one.

The files must meet [Instagram's Reel limits](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media):
H.264 MP4 with the index at the front and no edit lists, AAC at 128 kbps, 3 seconds to
15 minutes, under 300 MB; the cover a JPEG under 8 MB, 9:16. The code checks size, the index
and the JPEG; check the rest with `ffprobe` (`-v trace` shows an `elst` box if there is an
edit list). Reels take no alt text through the API.

**If the run posts but fails to save the ledger, run it again straight away.** It finds the
live post by its caption and records it. Days later it might not, and would post twice.
When posting by hand, wait until that day's 10:00 UTC run has finished: that run doesn't check
whether a Reel has already gone out before it sends a brand-new note.

A video counts as that day's post, so no archived note goes out the same day, and the next
one is spaced from it.

**Bluesky and Mastodon have no video support here yet.** Checked 2026-12-27: Bluesky takes
10 minutes and 300 MB, and mastodon.social takes about 104 MB, so both films fit as they are.

---

## What posts, where, when

### Two content streams

| Stream | Cadence | Source |
|---|---|---|
| **Liner notes** | ~1/week | `public/data/liner-notes.json` |
| **On This Day** | ~1.4/week, irregular | `public/data/on-this-day.json` |

On This Day exists because liner notes publish once a week (`POSTS_PER_RUN = 1`)
and that is thin. It posts about what happened on today's calendar day in a
previous year — **only on days that actually hit**. 142 of 366 calendar days
carry a show. Widening the window to "this week in" to manufacture a daily
rhythm is explicitly rejected: it makes every post weaker and turns the account
into a content mill.

### Channels

| Channel | Handle | Status |
|---|---|---|
| Bluesky | `@concerts.morperhaus.org` | **Live** |
| Mastodon | `@concertsmorperhaus@mastodon.social` | **Live** |
| Instagram | `@concertsmorperhaus` | **Live** since 2026-12-06 — back catalogue seeded, new notes only (#601) |
| X | `@concertsmorps` | Phase 3 (#335) |

The X handle is deliberately different — X caps handles at 15 characters and
`concertsmorperhaus` is 18. Not a typo.

### What a post looks like

Since 2026-09-26 both live channels post the **4:5 card as a native image**, not
a link card. On a phone that is about 2.4× the screen area of the old 1.91:1
card. On Bluesky the link is a line of text under the caption ("Setlist and the
full night →", or "Read the note →"), then one line of mentions and tags.
Mastodon prints the same words followed by the URL, since it cannot hide a URL
behind text, then its 4–5 tags. It carries no mentions: no act has a Mastodon
handle on file.

- **On This Day cards lead with the artist.** The eyebrow says how long ago, the
  display line is the artist, and the meta line is the rest of the bill and the
  room. The hook is the post text, so it is not repeated on the card.
- **On This Day uses the owner's photo when that night has one.** Only a frame from
  that exact night counts: the headliner's, then an opener's, then the room. The frame
  carries the byline, and the link opens it in the gatefold's Photos panel, even when
  a liner note covers the night. An opener's frame puts that act on the display line,
  so a photo never runs under the wrong name. Otherwise the post takes the artist
  image and links as before.
- **Liner-note cards keep the hook.** Their caption and hook are different
  sentences.
- **Tags:** the lead artist, then one genre tag from the reviewed map in
  `tags.ts` (`GENRE_TAGS`), then other artists, venues, city, decade. Venue and
  city tags over 20 characters are dropped.

Design record: [`specs/future/social-creative-mobile-benchmark.md`](specs/future/social-creative-mobile-benchmark.md)
and [`specs/future/social-portrait-posts.md`](specs/future/social-portrait-posts.md).

### Schedule (UTC)

> ▶ **Posting resumed 2026-12-06** after the writing-quality rework. The kill
> switch is off and the hourly drip schedule in `syndicate.yml` is back on. The
> Liner Notes schedule stays commented out in its workflow file: it wrote copy
> with no owner approval, and a note now goes out only after the owner has
> approved it. It still runs by hand. New notes now start from the **Story
> Proposals** run every Monday (2026-12-16, on the owner's word), which drafts
> ideas, notes and social posts and publishes nothing; each waits for his
> approval.
>
> **On This Day runs on its own again** (2026-12-06, on the owner's word). Its
> daily run calls no model: on a day that qualifies it publishes the owner's
> approved draft if there is one, and otherwise the plain post, which code
> writes from the archive's records. See
> [The plain On This Day post](#the-plain-on-this-day-post).
>
> A newly published note is seeded into the ledger (`--seed-ledger`) so it
> leaves through the spaced drip, not the 10:00 run, which would send up to
> three at once. The day's On This Day post is put on file by the 14:12 run
> (06:12 Pacific in winter, 07:12 in summer), which then starts a Syndicate
> run itself to send it. It does not wait for the 10:00 run: GitHub starts
> scheduled runs late, by twelve hours in this job's first two days, and a
> post filed after the 10:00 run would never be sent. A day gets one post, and
> On This Day has the day: Syndicate works out which days ahead clear the bar
> for an On This Day post and sends no note on one, new or from the backlog,
> so the note goes out on the next free day. (A by-hand `backlog` dispatch
> is an override and is not held back.) If a note has gone out all the
> same (sent by hand, say), Syndicate leaves the On This Day post unsent,
> lists it as skipped, and it expires. A post put on file by hand with mode
> `publish` is sent by dispatching **Syndicate** by hand, under the same rule.
>
> X is not an enabled channel and most posts have no `x` row in the ledger.
> Run `--seed-ledger --channels x` before X is ever turned on, or every post
> is new to it at once.
>
> The owner's rule (2026-12-05): nothing on the site or a channel may look
> like a queue being emptied. Posts waiting to go out leave one at a time, on
> days and at hours that vary, never several in a day and never on a fixed
> weekly beat. The drip now works that way; see
> [The back-catalogue drip](#the-back-catalogue-drip) below.

| Time | Workflow | What it does |
|---|---|---|
| 09:00 Mondays | Story Proposals | Drafts story ideas, notes and their social posts for the owner to approve. Publishes and posts nothing. (The old Liner Notes writer, 08:00 Mondays, stays off: it published with no review.) |
| 10:00 daily | **Syndicate** | Posts what is new. The only workflow that posts to a platform |
| 14:12 daily | On This Day | Scores today (the date in California). If it clears the bar, puts the day's post on file with its card: the owner's approved draft, or else the plain post, then starts a Syndicate run to send it. No model call. **Most days: nothing.** |
| Hourly, 15:00–05:00 UTC | **Syndicate** (drip runs) | Sends one archived note if the spacing plan says one is due. Most runs send nothing |

The gaps matter: a post's permalink, card and RSS entry must all be committed
and deployed before anything points at them. A social post that lands before
its permalink is a broken link to a stranger.

---

## Commands

```bash
npm run syndicate                        # post what is new
npm run syndicate -- --dry-run           # build payloads, print, post nothing
npm run syndicate -- --status            # is posting on or off?
npm run syndicate -- --pause "reason"    # stop everything
npm run syndicate -- --resume            # allow posting again
npm run syndicate -- --retract <slug>    # unpublish from every channel
npm run syndicate -- --correct <slug>    # replace live posts with the corrected copy
npm run syndicate -- --seed-ledger       # suppress the back catalogue (once)
npm run syndicate -- --channels bluesky  # restrict the fan-out
npm run syndicate -- --drip              # one archived note, if the spacing plan says it is due
npm run syndicate -- --backlog 1         # one archived note now, ignoring the spacing
npm run syndicate -- --limit 2 --no-jitter

npm run generate:on-this-day             # draft today's On This Day post (writes a file, posts nothing)
npm run generate:on-this-day -- --survey # a year of supply, no writes
npm run generate:on-this-day -- --publish # today's approved draft becomes a card and a row in on-this-day.json; posts nothing
npm run generate:on-this-day -- --plain  # print the plain post for the day; no model call, no file
npm run generate:on-this-day -- --auto   # what the schedule runs: approved draft if there is one, else the plain post
npm run write:social                     # draft the social post for each passed note draft
```

**A dry run does not prove the credentials work** — it never calls a platform.
The first real proof is the first live run, which fails loudly with a `401`
naming the channel.

### Proof the queue before it posts

```bash
npm run contact-sheet                  # every pending post, both channels
npm run contact-sheet -- --limit 10
npm run contact-sheet -- --slug <slug>
npm run contact-sheet -- --no-render   # reuse what is already in .renditions/
```

Writes `.renditions/contact-sheet.html` — the card, the caption, the shortened
link, the mention and the tags, per channel, for everything still queued.

A dry run proves the pipeline runs. It proves nothing about whether the post is
any good. What goes wrong is visual and textual at once: a hook overflowing its
box, a press shot of the wrong band, a caption that reads fine alone and badly
under the image, a mention pointing at a stranger. None of that is legible in a
JSON dump and all of it is obvious on a page.

Every string on the sheet comes from `composeBlueskyText` and
`composeMastodonStatus` — the same functions the adapters call. Re-implementing
the formatting for display would produce a proof sheet that agrees with itself
and disagrees with production, and the reviewer would sign off on something that
was never going to ship.

Mentions render as links to the account's **DID**, so "is this really the right
account" is one click away from the sheet.

---

## First run, once

> ⚠️ **Seed the ledger before the first real run.** 57 notes are already
> published; an empty ledger means the first run fires all of them at once, on
> a brand-new account, in one burst.

```bash
npm run syndicate -- --seed-ledger
```

This writes a `skipped` row for every existing post × channel pair, so the back
catalogue is suppressed rather than posted. Already done — `data/syndication-log.json`
carries 228 seeded rows.

### Social copy is drafted, never attached

Since December 2026 no command writes social copy into `liner-notes.json` or
`on-this-day.json`. The old prompt and `npm run backfill:social` are deleted.
The hook, caption and beats are written by the social writer
(`scripts/liner-notes/write-social.ts`), which saves a draft under
`data/social-drafts/` and stops:

```bash
npm run write:social -- --id <proposal id>   # the post for one drafted note
npm run write:social                         # every passed note draft with no social draft
npm run generate:on-this-day                 # today's On This Day draft
```

Each draft records whether it passed, the judge's scores, and the caption's
length on every channel beside that channel's limit. How it is written and
what the gates check is in `LINER_NOTES_PIPELINE.md`, "The social writer".

Syndication builds its payloads from `post.social` on a published note or On
This Day post, never from `data/social-drafts/`. A draft is copied across only
for On This Day, by `--auto` on the schedule or by hand with
`generate:on-this-day -- --publish`
(`scripts/on-this-day/publish.ts`). It refuses unless the draft passed its
checks, carries `approvedOn` (set by hand on the owner's word, never by a
model), is about the show the archive has for that day, and today is that day:
the copy says "today", so a row entered early would go out early. It renders
the card, adds the row and posts nothing. A note's social draft still has no
publish step. The `social` copy already on eight published notes was
written by the old prompt and is still there. Those eight are marked
`doNotSyndicate`, so no run can send or re-send them. When a note's hook,
caption and beats have been rewritten, remove its `doNotSyndicate` line.

---

## How it works

```text
liner-notes.json ──► buildPayload() ──────┐
                                          ├──► SyndicationPayload ──► verifyPayloads() ──► N dumb adapters
on-this-day.json ──► buildOnThisDayPayload()      (frozen)          (claim check, #529)     bluesky, mastodon
                                                                       │                       │
                                                                       ▼                       ▼
                                                          data/claim-checks.json    data/syndication-log.json
                                                            (hash of fact sheet          (slug × platform)
                                                             + copy → verdict)
```

**`verifyPayloads()` runs in `run.ts`, after the payload is built and before a card is
drawn.** It is not part of `buildPayload`/`buildOnThisDayPayload` themselves — those stay
synchronous and `SyndicationPayload` stays frozen (see below) — so a must-fix claim-check
issue is reported the same way a failed card render is: dropped from the run, with the
reason in the log, never a change to the payload shape. See "Claim check (#529)" in
[`LINER_NOTES_PIPELINE.md`](LINER_NOTES_PIPELINE.md) for the full mechanism.

**One canonical payload, N dumb adapters.** Adapters truncate and format only —
they never make content decisions. That keeps the voice consistent without
auditing N prompt variants, makes a new channel a formatting function rather
than a pipeline, and means one voice-check failure blocks syndication
everywhere by construction.

**Two streams, one payload.** `kind` is the only field that differs between
them, and the only thing that reads it is `withUtm` for campaign attribution.
No adapter branches on it.

### Authored, never derived

The hook, caption and carousel beats are written **on purpose**, in the
archive's voice, by the social writer (`write-social.ts`) — not chopped out of the first
paragraph of the prose. Every RSS-to-social bridge fails here, and it is the
single most visible tell that an account is automated.

Phase 0 measured the cost: 28 of the first 57 published headlines follow one of
five detector templates, and "Caught Once, Never Again" alone accounts for
nine. A profile grid of derived copy reads as robotic no matter how it is art
directed. `checkSocial()` fails a hook that merely restates its headline.

### Never bare type

Every post carries imagery. The rubric, in priority order: **personal beats
sourced beats derived**, and typography is a layer over an image, never the
image itself. `eligible: false` is where that becomes code — a payload with no
publishable media does not post.

`MediaAsset.tier` and `.source` record what actually shipped, per host. That is
not bookkeeping: if a content-ID or DMCA strike ever arrives, "every post
carrying a TheAudioDB press shot" is one `grep` rather than an archaeology
project.

### The ledger

`data/syndication-log.json`, keyed `slug × platform`, committed because it is
diffable, reviewable and greppable.

- **Never post if the pair exists** — re-running does not double-post.
- **Per-pair state** — Bluesky succeeding and Mastodon failing leaves exactly
  one row to retry. Retrying the batch would double-post to Bluesky.
- **Any row blocks**, including `retracted`. A pulled post coming back next
  week is what a naive "skip if posted" check gets catastrophically wrong.
- **Seeded** so the back catalogue never fires. An empty ledger means the first
  run posts everything at once.

### Modules

| File | Job |
| ---- | --- |
| `scripts/syndication/types.ts` | The frozen payload and ledger shapes |
| `scripts/syndication/budgets.ts` | Measured text budgets; the caption figure is *derived* from Bluesky's limit |
| `scripts/syndication/payload.ts` | Both payload builders, credit resolution, eligibility |
| `scripts/syndication/provenance.ts` | Image host → `tier` / `source` |
| `scripts/syndication/tags.ts` | Entity tags; four per-channel answers |
| `scripts/syndication/facets.ts` | Bluesky byte-offset rich text |
| `scripts/syndication/text.ts` | Bytes vs graphemes vs code units |
| `scripts/syndication/ledger.ts` | Idempotency, seeding, the retraction index |
| `scripts/syndication/claim-cache.ts` | The claim-check verdict cache — keyed on a hash of (fact sheet + copy), not the slug alone |
| `scripts/syndication/pause.ts` | The kill switch |
| `scripts/syndication/run.ts` | Fan-out, jitter, partial-failure resume |
| `scripts/liner-notes/write-social.ts` | The social writer: brief, writer, length and voice gates, judge, proofreader. Writes drafts to `data/social-drafts/`; never posts |
| `scripts/syndication/handles.ts` | `@artist` / `@venue` lookup; built out of refusals |
| `scripts/syndication/harvest-handles.ts` | Proposes handles for review. Never a publish path |
| `scripts/syndication/contact-sheet.ts` | Proofs the queue as a page. Reads only |
| `scripts/on-this-day/` | The second stream — detection, scoring, the plain post, brief, card, CLI |
| `scripts/liner-notes/fact-sheet.ts` | The claim check's deterministic evidence — every show a post's subjects played |
| `scripts/liner-notes/verify-claims.ts` | The claim check's judgment — one Sonnet 5 call per post, block-and-report only |

---

## Naming the account, not just the name

A post about The Human League carries `#TheHumanLeague`. When we know the
artist's — or the venue's — real account on the channel we are posting to, it
carries `@thehumanleague` instead.

```bash
npm run harvest:handles                # propose candidates into a worksheet
npm run harvest:handles -- --new-only  # only what the archive has just gained
npm run harvest:handles -- --venues    # one entity kind
npm run harvest:handles -- --promote   # accept the self-proving rows
npm run harvest:handles -- --accept artist:blondie:bluesky,venue:the-anthem:bluesky
npm run harvest:handles -- --verify    # re-resolve stored DIDs, report renames
```

### New artists and venues look after themselves

The archive gains artists and venues whenever concerts are added, so
`npm run build-data` harvests for them — `--new-only`, then `--promote`.

It has to be incremental to survive. A full crawl is twenty minutes at
MusicBrainz's one request per second; the incremental run for two new entities
is seconds. A step that expensive is a step everybody learns to skip with
`--skip-handles`.

That works because the worksheet records `attempted` for **every** entity a
harvest looked at, including the ones that produced nothing. Recording the
misses is the load-bearing part: 129 of 336 entities have no account anywhere,
and without a record of having asked they would be re-crawled forever. Pass
`--recheck <days>` to re-ask about old attempts; it is off by default, because
an artist with no account today probably has no account next Tuesday.

**The step is never fatal.** MusicBrainz being down must not fail a data
refresh — the pipeline's job is concert data, and a missing handle costs a
hashtag we were going to print anyway. It publishes nothing on its own either:
proposals land in the worksheet, and only the self-proving `site-domain` rows
promote.

### It is an allowlist, and that is not caution for its own sake

Finding an artist's real account cannot be automated. Measured across all 257
artists, Bluesky's strongest available signal — a verification badge plus an
exact display-name match — returned `interpol.int` for the band Interpol. That
is INTERPOL, the international police organisation. It returned an MP for
Edinburgh East for the ska musician Chris Murray. Two wrong out of nineteen.

Loosening is worse: **80 artists have an account whose display name is
character-for-character theirs, and 41 of those have two or more.** The top hit
for "New Order" is a private individual.

So `handles.ts` never searches, guesses or touches the network. A mention is a
row in `data/social-handles.json` or it does not happen, and every row records
`evidence` from a closed union. **There is no member for "found by search"**, so
a handle discovered that way has nowhere to be written and cannot reach a post
even by accident — the same structural "never" that keeps detector tags out by
never reading `post.tags`.

### The two rules that prove themselves

Only these promote without a human.

- **A resolvable website domain** (Bluesky). If `depechemode.com` resolves as a
  handle, whoever controls DNS for the band's official site set it — proven by
  a TXT record or an HTTPS well-known file, which is stronger than a
  verification badge.
- **Coordinates, for venues.** We hold a geocode for all 79; MusicBrainz Places
  carry their own; a place within 2 km is the same building. That is a
  measurement rather than an opinion about names, which matters when the roster
  contains "The Forum" and "UCLA". Real matches cluster under 0.5 km.

### Instagram: the act's own website is the proof

Instagram has no equivalent of the domain rule, and MusicBrainz is not proof on its own: it
lists one member's personal account for Bowling for Soup. So a row goes in only
after somebody has looked at the act's or venue's **own official website** and found it
linking to that exact account. It is recorded as `"evidence": "site-link"`, with the date.

The first 101 rows (84 acts, 17 venues) were checked that way on 2026-12-28. The worksheet's
other Instagram candidates are unconfirmed and stay hashtags: the official site shows no
Instagram link, no longer exists, or hasn't been looked at. `--promote` never accepts an
Instagram row and `--verify` checks Bluesky only, so confirming one is always done by hand:
use `--accept` when the worksheet has the handle, or edit the file when the website shows a
different one. `--accept` records where the *candidate* came from, so change `evidence` to
`site-link` after it.

### Rules the pipeline enforces

- **A mention replaces its own entity's tag; it never joins it.**
  `@DepecheMode #DepecheMode` is the tell of an automated account.
- **At most two mentions per post, in a fixed order:** the lead artist, the
  venue, then any other act on the bill **that the post's text names**. The
  22-artist venue-loyalty note must never tag 22 accounts, and an act the post
  says nothing about is never tagged. (One mention until 2026-09-26; see
  `specs/future/social-portrait-posts.md`.)
- **Over 300 graphemes, the extras go first.** The second tag, then the second
  mention, then the last tag. The caption and the link are never trimmed.
- **The billing name only.** A post billed to Echo & The Bunnymen mentions the
  Bunnymen, never Ian McCulloch, however much livelier his account is.
- **On Instagram, mentions and tags together never pass five.** The mentions come first on
  the last line, then the hashtags that are left.
- **On Bluesky, the facet carries a DID, never a handle.** Handles are re-assignable; a DID
  is not. `--verify` reports renames and **never acts on one** — a rename looks
  identical whether the artist rebranded or the account changed hands.
- **A row nobody has confirmed in 18 months stops publishing; on Instagram, 12.** An
  Instagram username can pass to somebody else, and nothing in the row would show it. Not an error;
  the archive declining to vouch for something it has not looked at.
- **An opt-out is `"blocked": true`, never a deleted row.** A deleted row reads
  as never-harvested, so the next harvest would re-propose it and silently undo
  the request.

Every one of those lands on the hashtag, which was shipping anyway. There is no
error path and nothing logs a warning.

**Mastodon is deliberately not implemented.** One artist of 257 has an address,
and a status that *begins* with a mention is treated as a reply that reaches
only people following both accounts.

---

## Three things that are easy to get wrong

1. **Bluesky facets are UTF-8 byte offsets**, its limit counts **graphemes**,
   and `String.length` gives neither. All three units live in `text.ts`, and
   `FacetedText` makes offsets correct by construction rather than by search.
   An ASCII-only test passes while production ships mangled links — the tests
   deliberately use Björk and Motörhead.
2. **Bluesky will not scrape our OG tag.** The thumbnail must be uploaded as a
   blob first and referenced from the embed.
3. **Any ledger row blocks a post, including `retracted`.** See above.

---

## Credentials

Four secrets, set individually in **Settings → Secrets and variables →
Actions**. Full instructions with the exact menu paths are in
[`SECRETS.md`](SECRETS.md).

| Secret | Value |
|---|---|
| `BLUESKY_IDENTIFIER` | `concerts.morperhaus.org` |
| `BLUESKY_APP_PASSWORD` | An **app password**, never the account password |
| `MASTODON_BASE_URL` | `https://mastodon.social` |
| `MASTODON_ACCESS_TOKEN` | Scopes: `write:statuses` + `write:media` only |

Neither credential expires. Both are revocable from the account's own settings,
so if either leaks, **revoke first** and regenerate — the opposite of the
rotate-then-revoke order that applies to API keys with no revocation surface.

**A missing credential is not an error.** The channel is skipped with a notice
and the other still posts, so adding a channel later is not a broken run. It
also means a mistyped secret name looks like silence — which is why the dry run
checks for "no credentials configured" lines.

---

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| "Nothing to syndicate this run" | Normal. Ledger already covers everything, or nothing new was generated. |
| "SYNDICATION IS PAUSED" | The kill switch. `npm run syndicate -- --status`. |
| `⏭ bluesky: no credentials configured` | Secret missing or misnamed — most often all four pasted into one secret. |
| `401` from a channel | Wrong or revoked credential. The ledger records nothing; a retry resumes only that channel. |
| A post is `eligible: false` | The run log gives the reason. Usually no authored social copy, or no publishable media. |
| `⏭ some-slug: claim check: "..." — ...` | A must-fix claim-check issue (#529) blocked the payload. The run log names the sentence and the evidence; fix the note at the source and re-run. |
| `⚠ some-slug: claim check failed: ...` | The verifier itself failed (bad API response, malformed JSON) — the post is held, not published unchecked. Usually transient; re-run. |
| On This Day published nothing | Expected on most days. `--survey` shows the year's supply, and `--plain --date YYYY-MM-DD` prints what a day would say. |
| An On This Day post never reached a channel | It expires at the end of its day. The On This Day job starts the Syndicate run that sends its post. Look at that Syndicate run: the post listed as skipped means a note had already gone out that day. If the On This Day job did not run at all, dispatch On This Day by hand with mode `auto` and `save` ticked (see the schedule note above). |

---

## Authored, never derived

The one sentence this whole stage exists for: the social copy is written on
purpose, not chopped out of the note. `checkSocial()` enforces it with two rules.

| Rule | Fails when |
|---|---|
| `derived-copy` (headline) | The hook is the headline with different punctuation. |
| `derived-copy` (prose) | Any field shares **8+ words of phrasing** with the note's prose. |

**The prose rule exists because the headline rule was not enough.** It compared
the hook to the headline and nothing else — the prose was never passed in — so
copy chopped out of the paragraph was structurally invisible to the one check
built to prevent it. It shipped: the Tears For Fears hook read "Roland Orzabal's
voice felt like it could crack open the world", eleven words verbatim from its
own note, authored under every other rule on this branch.

Names are masked before comparing — artists, venues, cities and years. You
cannot paraphrase a band or a date, and a caption that names the artist the hook
could not is doing its job, not copying. Eight words is measured, not chosen: at
8 every flagged field is a genuine lift, and at 7 the rule starts catching facts
like "welsh alternative rock band formed in 1981".

Found by a parallel working session, not by this one. It is recorded here
because the check is easy to weaken by accident and the reasoning is not
obvious from the code.

## How much a run posts

**A day gets one post.** Liner notes, On This Day posts and videos share it, and
days are California days. An On This Day post or a scheduled video has its day
to itself: every note waits, even one retrying a channel that failed. On any
other day, if something has already gone out, a new note waits for the next day.
Two new notes ready at once go out a day apart.

**The 10:00 run looks at up to 3 and sends one.** It never sends an archived
note.

**A drip run posts at most 1.** It runs with `--limit 0 --drip`, so it leaves
the normal queue alone and sends one archived note or nothing.

**By hand, `backlog` ignores the one-a-day rule, and the ceiling is `3 + backlog`.** `-f backlog=N` on a dispatch (or
`--backlog N` on a machine) sends N archived notes at once on top of the normal
queue, and ignores the spacing below. `--backlog 2` once posted five: two
archived notes and three anniversaries that were already due. It is there for
a deliberate one-off, not for routine use.

**A blocked note does not stop the drip.** A drip run lines up the oldest
archived note and 3 spares and claim-checks them in order until one passes.
Only a note that passes is un-seeded. Before this, a note the check blocked
(Irvine Meadows, "nine years" for nineteen) stopped the drip for days in
October 2026.

**On This Day expires.** Its copy says "today", so a post whose day has passed
(`otd-YYYY-MM-DD` before today, UTC) is skipped as expired rather than retried.

## The plain On This Day post

`scripts/on-this-day/plain.ts`. On a day that qualifies and has no approved
draft, the scheduled run publishes words that code fills in from
`concerts.json`. No model is called and no memory is used.

- **What it says.** How long ago, the act, the venue and city, where the night
  falls among the times the owner has seen the act ("for the only time", "for
  the first of four times", "for the third and most recent time"), and who
  opened. A bill with more than three openers is counted, not listed. A day
  with several shows lists them, oldest first, and says no more.
- **Three opening shapes**, chosen by the date so that neighbouring posts
  differ and a day never changes its words. Nothing is random.
- **Only the owner's shows.** Every count comes from `attendedShows()`.
- **It cannot go over.** The opener sentence is dropped before the caption
  passes its budget; a first sentence that is itself too long publishes
  nothing.
- **An approved draft wins.** To give a day more than the plain words, run the
  workflow in `draft` mode for that date ahead of time and have the owner
  approve the draft (`approvedOn`). A draft he has not approved is never sent:
  the plain post goes out in its place.

The post still goes through the claim check and the imagery rules in
Syndicate like any other.

## The back-catalogue drip

Archived notes that have never been posted go out one at a time, oldest first.
The plan for when is in `scripts/syndication/drip.ts`. Days and hours are
counted in America/Los_Angeles.

- **Two to five days apart.** The gap is counted from the last liner note that
  reached a channel, whether that was the weekly note or a dripped one.
- **Never two posts in one day.** A day on which anything has already been
  posted, On This Day included, is skipped. A drip run that finds a new note
  to post sends nothing.
- **Never a Monday.** The weekly note has that day.
- **Never a day kept for On This Day.** A day that clears the bar for an On This Day post
  belongs to that post, whether or not it is on file yet. The Monday email's planned days
  already leave those days out.
- **No weekday beat.** A note does not use the weekday that either of the last
  two notes used.
- **A different time each time.** Planned between 08:00 and 21:00, never in
  the same hour as the note before it and never on a five-minute mark.
- **No randomness at run time.** The gap and the time come from the note's
  slug, and the starting point comes from the ledger. Running it twice gives
  the same answer, and `test/pipeline/syndication-drip.test.ts` pins the rules
  above.

The plan gives the earliest moment a note may leave. It goes on the first drip
run at or after that moment. Those runs are hourly, at a different minute each
hour, so the real time is a few minutes to an hour later than planned, and a
note planned for late evening can leave shortly after 21:00. The runs are set
in UTC, so their local hour moves by one at each clock change. A run
that is not yet due logs `next backlog note: <slug>, not before <time>` and
makes no claim-check call.

If posting has been off for a while, the next note is not sent late for a past
day. It is planned for the first allowed day from today.

**A note waits for its shows.** A note is never sent on or before the date of a
show it is about, and never while the note's own date (`publishedAt`) is
earlier than such a show. The shows are the nights it links a setlist for, plus
any show in one of its years by one of its artists or at one of its venues.
This applies to every liner note, not only the drip. In the drip, a waiting
note gives its turn to the next one. The fix for a note dated too early is to
correct its date on the site; nothing moves a date back to make a post fit.

**A held note is not in the drip.** Any note with `doNotSyndicate` is skipped,
for as long as the line is there.

**The drip schedule is separate from the 10:00 run.** If the hourly `cron`
lines in `syndicate.yml` are commented out, the drip does not run and nothing
else changes.

### Why it is slow

Neither Bluesky nor Mastodon amplifies anything: reach is followers × time, so
spending a finite archive quickly into an account with few followers gets the
least out of it. A profile with only a handful of posts does not win a follower
either, which was the case for the faster daily drip that ran from #453 until
the December 2026 pause. The owner's rule above settles it: a slower drip that
reads as a person posting is worth more than a full profile that reads as a
machine.

## What is queued, and what is waiting on the owner?

`public/data/posting-desk.json`, rewritten by every completed run
(`scripts/syndication/desk.ts`). It is not rewritten while posting is paused,
because the run is skipped; the email says so once the file is two days old. The Monday email reads it
(`docs/DASHBOARD_OPERATIONS.md`, "The weekly report"). It holds:

- `queue`: the notes cleared to post, in drip order, each with its planned day.
  The plan moves when anything else posts. It plans the whole backlog, where the
  live run plans only the note at the front: if that note is waiting on a show
  still to come, the run holds everything behind it too (#788).
- `heldOnSite`: notes on the site that have never been posted and are not
  cleared to be.
- `waiting`: drafts the owner has not approved, by headline. The owner chose to
  let these headlines be public before approval (2026-12-06). The text of a
  draft is never written here, and neither is the headline of a draft that
  failed its checks.
- `onThisDayReady`: days with an approved On This Day post still to publish.
- `posted`: liner notes that reached a channel in the last 14 days.
- `deliveries`: every post, liner note or On This Day, that reached a channel in
  the last 14 days, one row per post per channel with the time it went out.
- `channels`: the channels the scheduled run posts to, whether each is paused
  right now, and whether it has credentials. A queued note goes to every one
  that is set up and not paused.

## Is it still posting?

`public/data/syndication-health.json`, rewritten by every completed run and shown
on the Overview of `/dashboard`.

**The number that matters is the last success per channel.** A timestamp that
stops moving is a dead credential, a dead workflow or a dead channel, and which
one it is matters less than knowing it happened. This job has gone silent twice —
five consecutive nights from 28 August (#451) and again on 5 September — and both
times it was found by somebody happening to look.

| Signal | Means |
|---|---|
| `generatedAt` stops moving | the **workflow** stopped running |
| a channel's `lastSuccessAt` stops while the file keeps updating | that **channel** stopped — usually a token |
| `consecutiveFailures > 0` | the run is reaching the platform and being refused; `lastError` says how |
| `consecutiveBlockedRuns >= 2` | runs are finding candidates and the **claim check** is blocking all of them. Every channel looks healthy, because nothing reached a platform to fail |

The two are independent on purpose, because the two real outages had different
shapes: one channel refusing while the other posted, and everything going quiet
at once.

**Failures are carried forward in this file, not derived from the ledger.** The
ledger records `posted`, `seeded` and `retracted` and deliberately records nothing
for a failure, so a failed pair stays retryable. Correct for idempotency, useless
for detection: the ledger can say when a channel last succeeded and can never say
it has been failing since. A success clears the record outright — an error that
outlives its fault sends you hunting for a problem that is already fixed.

**Alerts are emailed to the owner**, once when they start and once when they clear
(docs/specs/implemented/global-owner-email.md). Every full run sends its whole list to the
dashboard Worker, an empty one when all is well; a run limited with `--channels` only
logs. Absent `OWNER_ALERT_URL` / `OWNER_ALERT_KEY` → alerts are printed in the run log and
the run still passes. Three triggers: any channel failing, a channel silent for 10+ days, or
the claim check holding back a note that was due on two runs in a row, with nothing sent
on either. That alert is about the note at the front of the queue, not the whole queue: the
notes behind it are waiting for their own days. The run log names the note and the sentence.

**A pause is not a silence.** A paused channel (or every channel, under the global switch)
never starts a "nothing posted" alert. A failing channel's alert stays open while paused,
and clears on its next real post. A "nothing posted" alert that was already open when the
channel was paused clears: a paused channel isn't watched for silence. When the global
switch stops the workflow, the health file stops moving too; the dashboard's daily check
reads the switch from the repo and stays quiet.
The silence threshold is ten days, not three — On This Day publishes on ~142 days a year, so a few quiet days
are normal.

**A channel without credentials is left out of selection.** Counting one would make every
note already on the live channels look unposted, re-picked every run. Before a new channel's
first live run, seed it: `npm run syndicate -- --seed-ledger --channels <channel>`, unless the
back catalogue should reach it. Instagram was seeded this way on 2026-12-06 (#601).

**A channel that has never posted is never alerted on.** X is in the ledger and not
yet live; absence is not a fault.

```bash
npm run syndicate -- --status     # the switch
# and the health file for the rest — it is committed, so `git log` shows the history
```

## Dashboard control: deliberately deferred

The kill switch is reachable from a phone via the workflow's `pause` mode, and
that closed the actual gap. A dashboard button is a convenience on top.

**When it is built, spec the WRITE PATH, not "social controls."** Today the
dashboard mirrors state — traffic, MCP usage, spend. A control that stops the
publishing pipeline would be the first time it becomes a lever, and levers need
answers to: who can pull it, where the state lives, what the audit trail is,
what happens when the write fails, and how it is not pulled by accident.

Pausing syndication is the first *user* of that write path, not the reason for
it. It belongs with #172.

If it is built: **commit to the repo via the GitHub API, not KV.** One source
of truth, git history records who and why, and it writes the same file the CLI
and the workflow already write. A second store gives you a second place to look
when posting stops and nobody remembers why.

---

## Not built yet

| | Blocked on |
|---|---|
| X adapter (#335) | The 4:5 render target (#342) |
| The 630×630 wide-card composition | #342 — Phase 1 posts the existing OG card |
| YouTube Shorts + TikTok | L3 video and #100 |
| `@artist` mentions on X | #335. Bluesky and Instagram have them; see *Naming the account* above |

---

## Related

| Topic | File |
| ----- | ---- |
| Design rationale and phase plan | [`specs/future/global-social-syndication.md`](specs/future/global-social-syndication.md) |
| Phase 0 creative decisions | [`specs/future/mocks-social-syndication/DECISIONS.md`](specs/future/mocks-social-syndication/DECISIONS.md) |
| Image provenance policy | [`specs/future/mocks-social-syndication/PROVENANCE.md`](specs/future/mocks-social-syndication/PROVENANCE.md) |
| Handles: the coverage and false-positive measurements | [`specs/future/social-artist-handles.md`](specs/future/social-artist-handles.md) |
| Credentials and rotation | [`SECRETS.md`](SECRETS.md) |
| Where the posts come from | [`LINER_NOTES_PIPELINE.md`](LINER_NOTES_PIPELINE.md) |
| Voice rules for social copy | `.claude/skills/liner-notes-voice/SKILL.md` |
