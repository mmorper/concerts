# Now Spinning Recap — a year of vinyl, with the archive's memory of it

**Status:** Phase 1 (the play log) in progress · Phases 2–3 planned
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

## Phase 2: a monthly check

One private line in the weekly owner email (for example "38 songs spun this month"), read from the
private copy, so a broken log is noticed long before December. Its exact home is decided when
it's built.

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
