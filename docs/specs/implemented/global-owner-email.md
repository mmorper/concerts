# Owner Email: Alerts and a Weekly Report

**Status:** Implemented (Windows 1–3). The first Monday cron send is still to confirm.
**Target Version:** next
**Priority:** High
**Estimated Complexity:** Medium
**Dependencies:**
- Workers Paid plan (#692, live since 2026-11-26)
- Email Routing on `morperhaus.org` (already live)
- The GA quota fix (#748). GA failed on 6 of the 21 days to 2026-12-03.
- A working `GH_TOKEN` on `dashboard-refresh`. It has answered 401 since at least 2026-11-13.

---

## Executive Summary

Two kinds of email, to one reader: the owner. There is no subscriber list and no public mail.

1. **Alerts, close to real time.** Something broke, or something stopped happening.
2. **A weekly report, Mondays.** What's coming up, what people asked, what went out, and who came.

### Why

The project already decides when something is wrong. It never tells anyone. Four places hold
alert rules today. Each sends to `NOTIFY_WEBHOOK_URL`, and that secret has never been set: not in
GitHub, not on any Worker (checked 2026-12-03).

The cost is real. Syndication went silent twice (28 Aug, #451, and 5 Sep), and both times it was
found by chance. The dashboard's GitHub source has failed every day for three weeks, and nobody
noticed. Only liner notes reach the owner today: an empty run goes red, and GitHub emails about it.

### Two kinds of failure

This split shapes the design:

- **Loud:** something ran and broke. A token is refused, the claim check blocks everything,
  spend crosses a line. The job knows at that moment, so **the job reports it, right then.**
- **Silent:** something never ran. The workflow stopped, the Pi went dark, the data refresh
  didn't happen. Nothing breaks, so nothing can report it. **Only a daily check from outside can
  notice the absence.**

Every alert is sent **once when it starts** and **once when it clears**. A problem that lasts
isn't re-sent. It's listed at the foot of each weekly report until it clears.

---

## 🚀 Implementation Quick Start

**Copy/paste this prompt when starting a NEW Claude Code session (no prior context):**

```
I need to implement the Owner Email feature (alerts + weekly report) for Morperhaus Concerts.

**IMPORTANT CONTEXT WINDOW MANAGEMENT:**
- This is a fresh session with NO prior context about the project
- You have access to the full codebase and can read any files
- At the end of EACH implementation window, you MUST:
  1. Assess remaining context window capacity
  2. If <30% remains, STOP and ask if I want to continue in a new session
  3. Provide a handoff summary for the next session
- Implement the spec AS WRITTEN - it's the source of truth
- Ask clarifying questions if anything is ambiguous

**Feature Overview:**
- dashboard-refresh becomes the one place that sends mail: a `send_email` binding locked to the owner
- It tracks open alerts per source, and emails when an alert starts and when it clears
- GitHub Actions jobs (syndicate, liner notes) report their alerts to it over a keyed endpoint
- Its daily cron catches silent failures (things that stopped happening)
- ask-chat and mcp-server email spend milestones directly
- A Monday cron sends the weekly report, which also proves the system is alive

**Key References:**
- Full spec: docs/specs/implemented/global-owner-email.md
- Dashboard operations: docs/DASHBOARD_OPERATIONS.md
- Syndication health rules: docs/SYNDICATION.md ("Is it still posting?")
- Secrets map: docs/SECRETS.md
- Cloudflare: https://developers.cloudflare.com/email-service/api/send-emails/workers-api/
- Binding restrictions: https://developers.cloudflare.com/email-service/configuration/send-bindings/

**Implementation Approach:**
- Window 1: The sender. Binding, open-alert tracking, POST /alert, test send. Prove delivery.
- Window 2: The alert sources. Syndicate, liner notes, spend tripwires, the daily silent check.
- Window 3: The weekly report, then the docs.

**Design Philosophy:**
Email the owner when something starts, when it stops, and once a week. Nothing else.

Every PR gets an independent QA pass before it is called ready (CLAUDE.md, "QA before merge").

Let's start with Window 1. Should I begin by confirming the owner setup is done?
```

---

## Design Philosophy

- **Owner only, enforced.** Every binding is locked to one address. A bug or a leaked key can
  only ever email the owner.
- **Start and end, not every run.** A dead token emails once, not every morning.
- **The weekly report is the heartbeat.** If Monday's email doesn't arrive, the system itself is
  down.
- **Lead with change, not totals.** At about 20 visits a day, raw counts mean little. "Up 40% on
  the 4-week average" means something.
- **No address in the repo.** The repo is public. Mail goes to `alerts@morperhaus.org`, and Email
  Routing forwards it to the owner's inbox. The inbox can change with no deploy.

---

## Architecture

```
 GitHub Actions                      dashboard-refresh Worker                 Owner
 ──────────────                      ────────────────────────                 ─────
 syndicate ── POST /alert ─────────▶ report(source, findings)
 liner-notes ─ POST /alert ────────▶   diff against KV alerts:open:<source>
                                       new → "started" · gone → "cleared" ──▶ ✉
 daily cron 06:00 ── silent check ──▶ report("watchdog", …)
 Monday cron 16:00 ── weekly report ──────────────────────────────────────▶ ✉

 ask-chat ─────── spend milestone ── own send_email binding ──────────────▶ ✉
 mcp-server ───── query-cap milestone ── own send_email binding ──────────▶ ✉
```

Spend alerts skip the start/clear tracking. They already latch per milestone per day, and they
reset at midnight UTC by design.

### The binding (all three Workers)

```toml
[[send_email]]
name = "OWNER_EMAIL"
destination_address = "alerts@morperhaus.org"
allowed_sender_addresses = ["alerts@morperhaus.org"]
```

A send to anyone else fails with `E_RECIPIENT_NOT_ALLOWED`. In `Env` the binding is optional
(`OWNER_EMAIL?: SendEmail`). If it's absent, the alert is logged and nothing is sent.

Check the structured `send()` field names (`from`, `to`, `subject`, `text`) against the Workers
API docs when you build. Email Sending is in beta.

### Open-alert tracking: `report(source, findings)`

In `workers/dashboard-refresh/src/alerts.ts`.

- `Finding = { key: string; text: string }`. The `key` is stable, e.g. `syndication:bluesky:failing`.
  The `text` may change from day to day ("quiet for 11 days").
- KV `alerts:open:<source>` holds the open findings, each with the time it started.
- Each call compares what the caller sends now with what's stored:
  - a key not stored before means it **started**
  - a stored key that's missing now means it **cleared**
  - a key in both is unchanged, so no email
- Each call sends at most **one** email, holding everything that started and everything that
  cleared.
- **Write KV only after a successful send.** A failed send is retried on the next report. It
  isn't lost.
- **A cap of 20 alert emails a day**, counted in KV. Past the cap, alerts are logged, and one
  final email says the cap was hit. This protects the sender's reputation and the monthly quota
  from a looping bug.

### `POST /alert` (for GitHub Actions)

- On the existing `*.workers.dev` address, beside the `REFRESH_KEY` trigger.
- `Authorization: Bearer <OWNER_ALERT_KEY>`, compared in constant time.
- Body: `{ source, findings }`. The `source` must be on an allowlist: `syndication`, `liner-notes`.
- It calls `report()`. A caller sends its **full current list every run**, an empty list when all
  is well. That's how alerts clear.
- Bad key → 401. Unknown source → 400. A send failure → 502 (the caller logs it and carries on).

### Sources

| Source | Where | Sends |
|---|---|---|
| `syndication` | `scripts/syndication/index.ts`, after `deriveHealth` | `alertsFor(health)`, changed to return `{ key, text }`. Failing channel, quiet 10+ days, claim check blocking 2 runs in a row. Keys: `syndication:<channel>:failing`, `syndication:<channel>:quiet`, `syndication:claim-check-blocked`. A run limited with `--channels` logs and doesn't report, since its list would clear every other channel's alerts. |
| `liner-notes` | `scripts/liner-notes/run-alert.ts`, called on every exit of `pipeline.ts` | One finding (`liner-notes:nothing-published`, the reason in its text) when a run publishes nothing, `[]` when it publishes. A crash counts as nothing published. Dry and analyze-only runs never report. Keep the red run: it's GitHub's backup email. |
| `watchdog` | `dashboard-refresh` daily cron | The silent-failure rules below |
| spend | `ask-chat/src/notify.ts` | 50 / 75 / 100% of the daily cap |
| query cap | `mcp-server/src/data.ts` | 80% of the daily `query` cap |

The shared script helper `scripts/utils/owner-alert.ts` exports `reportAlerts(source, findings)`.
It reads `OWNER_ALERT_URL` (a GitHub Actions **variable**) and `OWNER_ALERT_KEY` (a **secret**).
If either is unset, it logs and returns. It never throws, so it can't fail a run that otherwise
succeeded. It replaces both scripts' `NOTIFY_WEBHOOK_URL` code.

**Spend tripwires.** Swap the webhook `fetch` for the binding. Also fix the order: today the latch
is written *before* the push, so a failed push loses that milestone for the day. Write the latch
after a successful send. Remove `NOTIFY_WEBHOOK_URL` from both Workers' types.

### Silent-failure rules (`watchdog`, daily after the snapshot)

| Rule | Key | Source |
|---|---|---|
| The syndication health file not written for 72 h | `watchdog:syndication-stale` | `snapshot.syndication.generatedAt` |
| The data refresh hasn't run for 9 days | `watchdog:data-stale` | `snapshot.archiveHealth.lastBuildAt` |
| The Now Spinning listener, seen before, offline 24 h+ | `watchdog:listener-offline` | `GET /api/now-spinning/health` |
| The Now Spinning recognizer reports `failing` | `watchdog:recognizer-failing` | same |
| A dashboard source in `error` **two days running** | `watchdog:source:<name>` | today's snapshot and `dashboard:history:<yesterday>` |
| The listener's health can't be read | `watchdog:listener-health-unreadable` | same as the listener rules |

**Why 72 h, not 48:** GitHub runs the syndicate cron hours late, and it has skipped a calendar
day (runs on 30 Nov 23:04 UTC, then 2 Dec 07:30 UTC). 48 h would misfire on a healthy job.

**Why two days for sources:** a one-day failure is usually a passing quota or network blip.
A failure two days running is a broken key, like `GH_TOKEN` today. `spend` isn't checked on its
own: it comes from the same query as `ask` and fails with it.

**Why 9 days for data:** settled 2026-12-03 from git history. The Monday data refresh moves
`lastBuildAt` every week, new concerts or not: `concerts.json` had 186 concerts on both 23 and
30 Nov, and `metadata.lastUpdated` moved both times. From August to December the gap was 7 days
(the refresh lands between 07:00 and 20:00 UTC), with one exception: 14 days from 10 to 24 Aug,
when the 17 Aug refresh never landed. That one should alert, and at 9 days it would have. A
missed Monday fires on Thursday's 06:00 check.

**Quiet while syndication is paused** (settled 2026-12-03). The stale rule stays quiet when the
repo's kill switch is engaged, read from the public repo
(`raw.githubusercontent.com/mmorper/concerts/main/data/syndication-pause.json`), or when the
health file itself says `paused`. A pause by repository variable doesn't stop the workflow, so
the file keeps moving and says `paused`. A switch that can't be read never silences the alert.

**The listener** checks in every few minutes, all day (a systemd service on the Pi), so 24 h of
silence means it is off or broken. The recognizer rule only applies while the listener is
online: an offline listener's last report is old news, and "offline" already says more.

`NOW_SPINNING_DISPLAY_TOKEN` is already set on this Worker (docs/SECRETS.md) but no code reads it
yet. Add it to `Env`. If the health fetch itself fails, that becomes a finding. It never crashes
the cron.

The whole watchdog runs in its own try/catch **after** `writeSnapshot`. It can never stop the
snapshot being written.

---

## The weekly report

Monday at 16:00 UTC (8 am Pacific). Add `"0 16 * * MON"` to `[triggers] crons` and branch on
`event.cron` in `scheduled()`. That time is after the data refresh (07:00) and liner notes (08:00).
Write the weekday as `MON`, never `1`: Cloudflare counts 1 = Sunday, which sent the first report on
Sunday 6 Dec 2026.
It's always sent, even on a quiet week.

```
Subject: Morperhaus Concerts: week of 30 Nov

COMING UP
- Tue 9 Dec: Depeche Mode, 1988, Rose Bowl. Photos: none
- Fri 12 Dec: The Cure, 1992, Great Western Forum. Photos: 4
On This Day writes each post that morning. It may pick another show, or skip the day.
A show with your photos gets your photo on the card.

WHAT PEOPLE ASKED  (9 questions, last week 4)
- "how many times have I seen the cure"  ×3
Couldn't answer:
- alison moyet
- have you ever seen depeche mode

WHAT WENT OUT
- Liner note: Thompson Twins, 1984 (Mon)
- On This Day: Pet Shop Boys, 1991 (Thu)
Visits from social: Mastodon 26, Bluesky 17.

AUDIENCE
- 141 visitors, up 40% on the 4-week average (last week 98)
- 22% returning
- Spike: Fri 28 Nov, 195 visits (normal ~20). Top page /how-it-works/now-spinning,
  top source reddit.com
- Top sources: direct, reddit.com, bluesky
- Top pages: /, /how-it-works/now-spinning, /liner-notes
- Top artists opened: Thompson Twins (6), Danny Elfman (4), Human League (3)

NOW SPINNING
- 38 songs logged so far in December, the last on 12 Dec.

STILL OPEN
- bluesky: 3 failed runs in a row: 401 Unauthorized (since Tue)

Dashboard: https://concerts.morperhaus.org/dashboard
```

NOW SPINNING (added 2026-12-13) is the play log's count for the month, from the listener's health
endpoint; it's left out when the display token isn't set. See
[the recap spec](../future/global-now-spinning-recap.md) §Phase 2.

The example numbers are illustrative. Build it in `workers/dashboard-refresh/src/weekly.ts`.

### Sections and data

**Coming up.** Concerts whose month-day falls in the next 7 days, from `concerts.json`. "Photos"
counts this date's `media-index.json` assets with `source: "personal"`. Don't reproduce On This
Day's scoring: the post is generated that morning, and the section only promises a candidate. Say
so in the email.

**What people asked.** `ask_turns` for the last 7 days and the 7 before (the same AE SQL the
dashboard uses). The week's questions, most-asked first, with a ×n count on repeats. "Couldn't answer" comes from the `contentGaps` and
`wishlist` logic in `assembleTopics`, run over 7 days instead of 30. Show at most 5.

**What went out.** Posts whose `publishedAt` falls in the last 7 days, from `liner-notes.json` and
`on-this-day.json`. Both files carry `publishedAt` today. This covers new posts only. The daily
back-catalogue drip to social lives in the private ledger and isn't listed. Visits from social
come from GA `sessionSource` (below).

**Audience.** One GA batch of 5 reports, run once, after the AE queries, never alongside another
batch:

| # | Report |
|---|---|
| 0 | `totalUsers`, `newUsers`, `sessions`, over 3 ranges: the last 7 days, the 7 before, and the 28 before that (the baseline) |
| 1 | `date` × `sessions`, 35 days (spike detection) |
| 2 | `sessionSource` × `sessions`, 7 days, top 5 |
| 3 | `pagePath` × `screenPageViews`, 7 days, top 5 |
| 4 | `customEvent:artist_name` × `eventCount`, `artist_card_opened`, 7 days, top 5 |

- "Returning" = `(totalUsers − newUsers) / totalUsers`.
- **A spike** is a day at ≥ 3× the median of the 28 days before it **and** ≥ 50 sessions. GA
  leaves out days with no sessions, so a missing day counts as 0 in the median. Report
  at most 2. For each, a second batch (run after the first) asks for `landingPage` and
  `sessionSource` on that one date, top 1 each.
- **Top lists:** 3 items, each with n ≥ 3. A section with nothing over the bar is left out. It
  isn't printed as an empty heading.
- **GA unavailable:** the Audience section says "GA didn't answer this week". The rest still sends.

**Still open.** Every `alerts:open:*` finding, with the day it started.

The weekly report uses `OWNER_EMAIL` directly. It doesn't go through `report()`, and the 20-a-day
cap doesn't apply to it.

---

## Owner setup (Cloudflare dashboard, once, before Window 1)

1. **Compute → Email Service → Email Sending → Onboard Domain → `morperhaus.org`.** This adds
   records on `cf-bounce.morperhaus.org`. Root MX is untouched, so Email Routing keeps working.
   **Keep the existing `_dmarc` record** (`p=reject; adkim=s; aspf=s`). Don't let onboarding
   replace it.
2. **Email Routing → Routing rules:** `alerts@morperhaus.org` → the owner's inbox.
3. **New secret `OWNER_ALERT_KEY`:** `openssl rand -hex 32`. Store it in three places:
   - 1Password
   - `wrangler secret put OWNER_ALERT_KEY` in `workers/dashboard-refresh`
   - a GitHub Actions secret
   Then set the GitHub Actions **variable** `OWNER_ALERT_URL` to
   `https://concerts-dashboard-refresh.morps.workers.dev/alert`.

### Cost

`alerts@morperhaus.org` is a routing address, not a verified destination address, so these emails
count toward the 3,000 a month included in the plan. Expected volume is under 40 a month.

---

## Testing Strategy

### Unit (each Worker's own Vitest suite, plus the root suite for `scripts/`)

- `report()`: a new key sends "started". A missing key sends "cleared". Unchanged keys send
  nothing. Started and cleared in one call make one email. A failed send writes nothing to KV.
  The 21st email of the day is held, and only one cap notice is sent.
- `POST /alert`: 401 on a bad or missing key. 400 on an unknown source. A good call reaches
  `report()`.
- Watchdog rules: each fires, and stays quiet, at its edge (71 vs 73 h, 8 vs 10 days, 23 vs 25 h).
  A one-day source error doesn't fire; two days does. A never-seen listener never fires.
- Weekly: spike edges (2.9× vs 3×, 49 vs 50 sessions). Items under n = 3 drop out. An empty
  section is left out. Missing GA still sends the rest.
- `alertsFor` returns stable keys while the text changes.
- `reportAlerts` never throws: unset env, network error, 502.
- Spend tripwires: no latch written when the send throws.

### Manual

- [ ] `GET /?key=<REFRESH_KEY>&alert=test` delivers, and the headers show DKIM `pass` with
      `d=morperhaus.org` and DMARC `pass`
- [ ] `&alert=watchdog` and `&alert=weekly` run the real thing on demand
- [ ] A normal syndicate run logs the endpoint's response (`✓ owner alert reported`). A dry run
      never reports: it must touch no state, and an empty list from it would clear real alerts.
- [ ] The first real weekly report reads right on a phone

---

## Implementation Plan

### Window 1: the sender

**Create:** `src/alerts.ts`, `src/alerts.test.ts`. **Modify:** `wrangler.toml` (the binding),
`src/index.ts` (Env, `POST /alert`, `&alert=test`).

- [ ] A test email lands and passes DMARC
- [ ] `report()` and the endpoint are covered by tests as above

### Window 2: alert sources

**Create:** `scripts/utils/owner-alert.ts` and its test, and a watchdog module with its test.
**Modify:**
- `scripts/syndication/health.ts`, `scripts/syndication/index.ts`, `scripts/liner-notes/pipeline.ts`
- `.github/workflows/syndicate.yml`, `.github/workflows/liner-notes.yml`: pass `OWNER_ALERT_*`,
  and drop `NOTIFY_WEBHOOK_URL`
- `ask-chat`: `notify.ts`, `types.ts`, `wrangler.toml`
- `mcp-server`: `data.ts`, `types.ts`, `wrangler.toml`

- [x] Every source starts and clears an alert in a test
- [x] `NOTIFY_WEBHOOK_URL` is gone from code, workflows and docs (historical specs under
      `docs/specs/implemented/` keep it, as a record)

### Window 3: the weekly report and docs

**Create:** `src/weekly.ts`, `src/weekly.test.ts`. **Modify:** `wrangler.toml` (the second
cron), `src/index.ts` (cron branch, `&alert=weekly`).

**Docs:**
- `DASHBOARD_OPERATIONS.md`: a new "Owner email" section covering what fires, start and clear,
  the weekly report, the test triggers, the daily cap, and how to change the inbox.
- `SYNDICATION.md` ("Is it still posting?"): alerts now arrive by email, with start and clear.
- `SECRETS.md`: add `OWNER_ALERT_KEY` (three homes) and the `OWNER_ALERT_URL` variable. Remove
  `NOTIFY_WEBHOOK_URL`. Note the dashboard now reads `NOW_SPINNING_DISPLAY_TOKEN`.

- [x] The weekly report sends on demand (`&alert=weekly`), and the Monday cron branch is tested.
      The first real Monday send is still to confirm.
- [x] `SYNDICATION.md` and `SECRETS.md` were updated in Window 2; `DASHBOARD_OPERATIONS.md` here
- [ ] All three Workers' CI and the root CI are green, including `typecheck:scripts`

---

## Future Enhancements

- Likes and reposts per post in "What went out". Bluesky and Mastodon expose these publicly.
- Cloudflare request counts beside a GA spike, to help tell people from bots.
- 5xx spikes against `dashboard:history:*`.
- A per-IP reset link in the spend email, once `SpendCounter.reset()` exists.

## Declined

- **Acting by replying to an email** (e.g. "pause"). SYNDICATION.md requires a designed write
  path for any control, and an email reply would be an unguarded one.
- **A Now Spinning "what you spun"** section. The listener kept no history by design. Adding one
  is a separate decision. *2026-12-13: a private play log now exists
  ([recap spec](../future/global-now-spinning-recap.md)); a monthly line is its Phase 2.*
- **Any mail to anyone but the owner.**

---

## Questions for Review

- ~~**`lastBuildAt` cadence.**~~ Settled 2026-12-03: it moves every Monday, new concerts or not.
  9 days stands. See "Why 9 days for data".
- ~~**Pausing syndication.**~~ Settled 2026-12-03: stay quiet while paused, on both sides. The
  watchdog reads the kill switch; `alertsFor` never starts a "nothing posted" alert for a paused
  channel. A failing channel's alert stays open while paused and clears on its next real post.
  See "Quiet while syndication is paused" and docs/SYNDICATION.md.
- ~~**Spike floor.**~~ Settled 2026-12-03: 50 stands. Measured on 193 days of GA history in
  `dashboard:history:*` (23 May to 1 Dec). A normal day is far below the guess of 20: the median
  is 2, and about 15 since November. At that size 3× alone means little, so the floor does the
  work. At 50, four days fire: 1 Nov (55), 5 Nov (69), 8 Nov (757) and 28 Nov (195). At 25,
  another five fire, all ordinary days now (25 to 41). No week had more than two spikes.

---

## Revision History

- **2026-12-03:** v1, morning summary only (as `global-owner-alerts.md`)
- **2026-12-03:** v2, two streams: real-time alerts with start and clear, plus the weekly report
- **2026-12-03:** Window 1 shipped (#749). Window 2: the open questions on `lastBuildAt` and
  pausing settled; alert keys, the listener-health finding and `&alert=watchdog` recorded
- **2026-12-03:** Window 3: the weekly report and `&alert=weekly`. Spike floor settled at 50 from
  real data. Moved to `implemented/`
- **Author:** Claude (Opus 5.5), with Mike
- **Status:** Implemented
