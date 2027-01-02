# Now Spinning Recap — a year of vinyl, with the archive's memory of it

**Status:** Implemented. Phases 1–2 live since 2026-12-13; Phases 3–4 (monthly recap video, on the TV) live since 2026-12-14 (#821, #822, #823, #824, #827). The year in review is a separate, later piece of work (#828).
**Target:** the log runs before 2027-01-01; the first recap covers calendar 2027
**Depends on:** Now Spinning (v7.0.0, [spec](global-now-spinning/global-now-spinning-spec.md))

---

## Summary

A "Wrapped"-style recap of everything played on the living-room turntable in a year, told as a
short multi-scene animation. Where streaming recaps can only count plays, this one can say which
records were also heard live, and on which nights.

It needs one thing Now Spinning deliberately didn't keep: a log of what was played. The owner
decided on 2026-12-13 to keep one. That reverses the Now Spinning spec's "no play history"
decision, so this spec supersedes it on that point (the How It Works chapter's wording changes with
it). Everything else in that spec's privacy section still holds: no microphone, a fingerprint and
not audio goes to Shazam, and the Pi's own journal never names a song.

## Decisions (owner, 2026-12-13)

| Question | Decision |
|---|---|
| Keep a play log | Yes, one row per song, with the date and time it was played. |
| Where it lives | The lasting copy is in the owner's **private** repository, never in this public one. The Worker keeps the live log; a daily job there copies it. |
| Which year | Calendar 2027 onward. December 2026 is a test run. |
| How long | Forever, so later recaps can compare years. |
| Where the recap appears | Not settled: probably a video, the TV, and maybe the site or social. Only the logging had a deadline. |

## Phase 1: the play log

**In the Worker** (`workers/now-spinning/src/play-log.ts`). The room's Durable Object already has a
SQLite database; the log is two tables in it, so there is no new Cloudflare resource.

- `plays`: one row per song. Start time (UTC), local date and time (`DISPLAY_TZ`), end time and
  approximate seconds; what the TV showed (artist, title, album, year, cover); what Shazam said
  (artist, title, album, ISRC, Shazam id); the archive's answer (`screen`, number of nights); and
  folded keys (`act_key`, `song_key`) for counting across spellings.
- `sessions`: one row per listening session, from the first sound until the record stops or the
  listener goes quiet, with the seconds of music Shazam couldn't identify, so "hours spinning" is
  honest.

Rules, pure and tested like `room-logic.ts`:

- The listener re-reports a song about once a minute; it is logged once.
- The same title back to back is one play under a different Shazam id when one of the two
  namings is one the archive couldn't place (seen 2026-12-13: an act named in another script for a
  few clips). The play keeps the naming the archive knew best, Shazam's fields included. The same
  title by two acts the archive does place stays two plays.
- A play ends at a gap, the next song, an unidentified stretch, or a stop. When the room lapses to
  idle because the listener went quiet, the play and session end when it last reported.
- The same song back within 90 s of a gap is the same play (a quiet passage); later than that it is
  a second play. A resumed play's length includes the quiet passage.
- A failure creating or writing the log is caught and never costs the screen its update. Workers Logs says only
  that it failed, never a song.

**Reading it.** `GET /api/now-spinning/plays?year=YYYY[&afterPlay=N&afterSession=N]`, pages of
500. It needs its own token, `NOW_SPINNING_EXPORT_TOKEN`, which can read the log and nothing else;
until it is set (and differs from the other two) this route alone answers 503. Apart from the
month's totals below, nothing else reads the log: not the displays, the site, the dashboard,
Analytics Engine or GA4.

The month's totals, added 2026-12-20 at the owner's request: `GET /api/now-spinning/month` gives this
month's totals (plays, minutes, days, heard live, plays per day) and its top five artists and songs
and top four albums with cover URLs, with no token, for his iPad Home Screen widget. No time of day
and no full play list. Cached two minutes in the Worker's edge cache.

**Which record it was.** Shazam's album name is often wrong for a compilation, so the Worker matches
each play to the owner's Discogs collection by track list (`shelf.ts`, `discogs.ts`), and the export
adds `record_id` (Discogs' release id), `record_title` and `record_artist`, all null when it can't
tell.

- It looks at records by that act that hold the song, and the songs around it settle which one. A
  tie goes to the record the play already had, or stays blank. The latest songs are matched again
  with each new one, so a later song can settle an earlier one.
- A song nothing fits joins the record around it if that record has a nearly identical title by the
  same act. On a compilation, the act is the track's own credit.
- A schedule (every minute, usually with nothing to do) lists the collection every four hours,
  reads new records' track lists a few at a time, then goes back over the whole log. It's off until
  `DISCOGS_TOKEN` is set.
- The Worker asks Discogs through the Pi (`relay.ts`, `now-spinning/pi/now_spinning/relay.py`).
  Discogs counts requests by IP address and Workers share one: from it, 12 of 12 test requests got
  `429` on 2026-12-25, while the house's own allowance was unused. While the Pi isn't connected, the
  schedule waits.
- A record that leaves the collection stays on the plays from before it left.
- The collection passes through the Pi, which keeps none of it, and otherwise leaves the Worker only
  as the record named on each exported play. Health
  carries `shelf: { records, listedAt, missing }`: counts and a time.

**Add to the shelf** (owner, 2026-12-25). When the songs come from a record that isn't in the
collection, the TV says which one it looks like and offers to add it. `suggest.ts` keeps the offers,
`guess.ts` makes the guess.

- It asks at five different unplaced songs by an act while that act plays, or three once it's over.
  A hits album's songs are partly on albums he has, so songs matched to a record of his that isn't
  really on count too, as long as two songs are on nothing he has. A record is really on where four
  of its songs (or all of a shorter one's) play in its own order, with at most two others between any
  two and at most two of its tracks skipped. A hits album that happens to do that is noticed by its
  other songs only. A guess earns songs that are on his records only by holding nearly everything. It
  is the record holding most of them, with some weight for how many people own it and for songs
  played in its order, in the vinyl version most people own. It comes with up to two others and,
  where age or colour tells the versions apart, one question.
- The offer shows with the song as one line and a button, once a listen. When the record is over, the TV asks
  "Add this to your collection?" by itself, once (each offer's `ask`). "Not now" leaves it until that
  record plays again, and so does the remote's Back, which also holds the other questions until
  another record has played. It never opens while he's using the remote. "It isn't mine" ends it, and "None of these" guesses again as more songs play.
- Only "Add it" changes Discogs. The Worker checks the record isn't already there, adds it to the
  Uncategorized folder, and places the songs already played. Undo, for ten minutes, removes only the
  copy it added. Answers need their own token, `NOW_SPINNING_SHELF_TOKEN` (`docs/SECRETS.md`); the
  display token still can't write.
- Covers come from Discogs, whose terms allow nothing older than six hours on screen. They are read
  again after five hours and dropped at six. The terms also ask for the line "Data provided by
  Discogs."; the owner leaves it off, since this only shows on the TV at home.

**What should we play?** (owner, 2026-12-25). While nothing plays, the TV suggests three records with
their covers, a closer look at any of them, and the whole shelf to browse. `library.ts` builds it for
`GET /api/now-spinning/library` (display token): `records` in filing order and `picks`, up to thirty
with a reason each, shown three at a time.

- The shelf also opens while a record plays (owner, 2026-12-30): Up from the song. It stays open from
  song to song, with the one playing in a line below it, and Menu or two minutes without a press go back
  to the song.
- The shelf has a search (owner, 2026-12-30), before A in the letters: by artist, title or song. The
  library sends each record's songs, and the act's other names ("Yazoo" for Yaz).
- The reasons: seen on this day, a show coming up, not played since a date, seen live, or not played
  since the log began. With nothing to say of any record, three are offered without one. Three together have different reasons and acts where there's a choice. A record
  played in the last 7 days isn't suggested, and nothing is said about plays while the shelf is still
  being matched, or when a song by that act couldn't be placed on a record.
- The shows come from the site's `concerts.json`, joined through the lookup's manifest, so they don't
  wait for a release. "Never seen them live. Yet." needs a trusted archive, as the lookup's does.
- Records are filed without "The", and people by surname, as a shop does. Discogs says who is a person
  (`/artists/{id}`, asked once for each, when the schedule has nothing else to do). Pressings of one
  album are one record.
- Covers are the ones in the collection's list, so they cost no extra requests. The list is read every
  four hours. The Worker sends no cover read more than four and a quarter hours ago, and the app
  keeps what it's sent for an hour and a half at most, so none is on screen past Discogs' six.
  The Apple TV's home screen has no such limit: an expiry date there would put "1 hour Left" in
  place of the caption. It relies on tvOS asking again, which it did every three minutes, and
  whenever the icon got focus, in the Simulator. After a long sleep an older cover may show until
  the new list arrives (not tested).

**The private copy.** A scheduled workflow in the owner's private repository runs once a day,
fetches the current year (and the previous one during the first week of January) and commits
`plays/YYYY.json` when it changed. It refuses to overwrite a file with fewer rows than it holds.

**Limits, said plainly.** Shazam identifies songs, not the physical record, so `album` is a best
guess from the song. `record_title` is better, but only for records in the Discogs collection. Songs Shazam can't identify count only as time. The listener can't
know who is in the room.

## Phase 2: noticing a log that has stopped

Two safeguards, so a broken log is noticed long before December (owner, 2026-12-13):

- **The count.** The listener's health (`GET /api/now-spinning/health`, display token) also carries
  `log: { playsThisMonth, lastPlayDate }`: a count for the current month in the home's time zone
  and the date of the last play. Never a song. `null` when the Worker can't read its log. The
  weekly owner email (`dashboard-refresh`, `spinningLines`) turns it into one line under "NOW
  SPINNING", for example "38 songs logged so far in December, the last on 12 Dec." With none this
  month, it says so, and from the 8th on adds that the log may have stopped (in a month's first
  week, nothing yet is ordinary).
- **The copy job.** The project's Monday health check flags the private repository's daily copy
  workflow when it has no successful run in 7 days, its latest run failed, or GitHub has disabled
  it (GitHub disables scheduled workflows after 60 days without a commit, which a long stretch
  with no records could cause). It re-enables a disabled workflow.

A listener that's offline or failing is already shown on the TV, so no new alert was added for it.

## Phase 3: the monthly recap video

Built in the private repository (`recap/`), from its copy of the log, and rendered with
HyperFrames. A month is about 60–75 seconds, cut to the beat of an original music bed in the style
of that month's top artists (no song clips). Each of the 12 months has its own "edition": layout,
transitions, type and chart designs change, so a year watched in a row doesn't repeat. Scenes drop
out when a month has nothing for them: the numbers, the calendar, the clock, the top artist (with
the owner's own photo or clip from a show), the top songs and album, songs also heard live, spun a
lot but never seen live, this month in concert history, against last month, a listening persona,
and the next show on the calendar.

The owner's rules: photos and videos never crop heads off the top; the monthly recap never uses
year-end framing (the year in review is a separate video, from early 2028); an act whose songs
were only heard played by others is never described as seen.

A workflow there renders last month on the 1st, from a fresh copy of the log, and
can re-render any month by hand. The year in review comes later and is out of scope here.

## Phase 4: recaps on the TV

The tvOS app plays the recaps like episodes of a show (owner, 2026-12-13/14).

### Getting a video to the TV

1. The monthly workflow, after rendering, also takes a still (the poster) and uploads both:
   `PUT /api/now-spinning/recaps/YYYY-MM.mp4` and `…/YYYY-MM.jpg`, with a fourth token,
   `NOW_SPINNING_RECAP_TOKEN`, which can upload recaps and nothing else. It sends the video's
   length in `X-Recap-Seconds`.
2. The Worker writes them to the existing `concerts-media` R2 bucket under `now-spinning/recaps/`.
   The address is the month: `media.morperhaus.org/now-spinning/recaps/YYYY-MM.mp4`. The bucket is
   public, so anyone with the address can watch (owner's choice, 2027-01-01). A re-render overwrites
   the month; no other month is touched. December 2026 was first sent under a longer name, and a
   second route on this Worker leads that address to the plain one.
   A video made where the token isn't held: the private repository's "Send a recap to the TV"
   workflow first names the exact file (`PUT …/recaps/expect/YYYY-MM.mp4`, recap token,
   `{ sha256, bytes, seconds }`). That one file may then be sent once, without the token, within an
   hour. R2 checks the hash and keeps nothing else.
3. `GET /api/now-spinning/recaps` (display token) lists them newest first:
   `{ recaps: [{ month: "2026-12", title: "December 2026", seconds, video, poster, updated }] }`.
   `video` and `poster` carry `?v=<upload time>` so a re-render isn't hidden by the CDN cache.

The upload route answers 503 until its token is set and differs from the other three, like the
export route; nothing else changes.

### The remote

The recaps are the third of three tabs along the top while nothing plays: **Pick a record**
(three of them), **All records** (the whole shelf) and **Recaps**. They were first a shelf raised with Up, which nothing on
the screen said; the owner chose the tabs on 2027-01-01.

| While nothing plays | Does |
|---|---|
| Play/Pause | Plays the newest recap. |
| Up | Leads to the tabs. Left and right change the page, Down goes into it. |
| Menu / Back | Goes back to Pick a record. |

**The page** reads like a show's page in the TV app. The newest recap is large at the top, over a
frame taken from 93% of the way through its video, so each video needs a picture worth showing
there. A season is a year, an episode a month (December 2026 is the pilot; the year in review will
be a season's finale). Each tile shows the poster, the month, the length, a dot until it's been
watched, and a bar for how far it got. Selecting a tile plays it. Seasons are rows, newest first. The
next month stands at the end of the first row with the day it arrives.

**Playing** uses Apple's own player (AVPlayerViewController), so it behaves like any show:
click shows the transport bar, left and right scrub, Menu goes back. Swiping down opens an
**Episodes** tab (`customInfoViewControllers`) to jump to another month. Near the end a
**Next** button (`contextualActions`) offers the next newer month, or the next older one when
this is the newest. Watched progress is kept on the Apple TV; past 90% counts as watched. A month
that is rendered again starts unwatched, so its dot comes back.

**A record always wins.** When a song is identified while a recap plays, the recap stops and
the song is shown; the place is kept for next time. Nothing plays by itself.

The Recaps tab has a dot while the newest recap is unwatched, and is there only when the list has
something in it. With no records at all there are no tabs: the idle screen has the line "<Month>
recap is ready · press Play" while the newest is unwatched, and Up opens the recaps.

**The Apple TV's home screen** shows the newest recap, and three records to play, above the apps while
the app has focus in the top row. Selecting the recap plays it, unless a record is playing. Selecting a
record opens the app on it, and Back leads to "What should we play?" with that record first. The three
are drawn anew for the home screen, so the app's other suggestions differ.

## Setting up (once)

1. Generate the token: `openssl rand -hex 32`. Keep it in 1Password.
2. `cd workers/now-spinning && npx wrangler secret put NOW_SPINNING_EXPORT_TOKEN`
3. Add the same value to the private repository's Actions secrets as `NOW_SPINNING_EXPORT_TOKEN`,
   then run its "Copy Now Spinning plays" workflow once by hand.

For Phase 4, the same again with `NOW_SPINNING_RECAP_TOKEN`: set it on the Worker and in the
private repository's Actions secrets, keep it in 1Password, then run its "Monthly Now Spinning
recap" workflow once by hand.

See [`SECRETS.md`](../../SECRETS.md).
