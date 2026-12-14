# Now Spinning Recap — a year of vinyl, with the archive's memory of it

**Status:** Phase 1 (the play log) live since 2026-12-13 · Phase 2 in progress · Phase 3 planned
**Target:** the log runs before 2027-01-01; the first recap covers calendar 2027
**Depends on:** Now Spinning (v7.0.0, [spec](../implemented/global-now-spinning/global-now-spinning-spec.md))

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
until it is set (and differs from the other two) this route alone answers 503. Nothing else reads
the log: not the displays, the site, the dashboard, Analytics Engine or GA4.

**The private copy.** A scheduled workflow in the owner's private repository runs once a day,
fetches the current year (and the previous one during the first week of January) and commits
`plays/YYYY.json` when it changed. It refuses to overwrite a file with fewer rows than it holds.

**Limits, said plainly.** Shazam identifies songs, not the physical record, so "top albums" is a
best guess from the songs. Songs Shazam can't identify count only as time. The listener can't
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

## Phase 3: the recap

Built from the private copy, rendered with the video project (`video/`, HyperFrames). The data a
recap is built from stays in the private repository; only the finished video is published, and
only if the owner chooses. Candidate scenes, about 60–90 seconds in all:

1. The year in vinyl: hours, songs, sessions
2. Top artist, and how many times it was seen live
3. Top songs and albums, with covers
4. Home and live: songs spun at home and also heard in concert
5. Spun a lot, never seen live
6. Decades on the turntable against decades at shows
7. Listening rhythm: busiest month, longest session, favourite time of day
8. Before and after the show: an act spun in the weeks around seeing them that year
9. Anniversary spins: a song played on the date it was heard live years before
10. First and last spin of the year; new to the turntable; longest streak of days
11. Closing card

The TV could play it in late December; a site page is possible but optional.

## Setting up (once)

1. Generate the token: `openssl rand -hex 32`. Keep it in 1Password.
2. `cd workers/now-spinning && npx wrangler secret put NOW_SPINNING_EXPORT_TOKEN`
3. Add the same value to the private repository's Actions secrets as `NOW_SPINNING_EXPORT_TOKEN`,
   then run its "Copy Now Spinning plays" workflow once by hand.

See [`SECRETS.md`](../../SECRETS.md).
