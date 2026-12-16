# Operator Dashboard — Operations Guide

Ongoing administration of the **internal** operator console at
`https://concerts.morperhaus.org/dashboard`. This is a private tool (Cloudflare Access, owner
only) — it is intentionally not linked from the site or any public material.

- **First-time setup** (one-time): [`DASHBOARD_GO_LIVE.md`](./DASHBOARD_GO_LIVE.md).
- **Secrets — where they live & how to rotate:** [`SECRETS.md`](./SECRETS.md).
- **Design / data contract:** [`specs/implemented/concerts-dashboard-kit/`](./specs/implemented/concerts-dashboard-kit/).

---

## Architecture in one paragraph

A daily cron in the **`dashboard-refresh`** worker pulls from Cloudflare (traffic + 5xx, scoped
to `concerts.morperhaus.org`), GA4 (sessions/engagement), the `ask_turns` Analytics Engine ledger
(spend + Ask volume), `mcp_queries` (external MCP), and GitHub, then writes a single
`dashboard:snapshot` JSON to the **`CONCERTS_DASHBOARD`** KV namespace. The `/dashboard` Pages
function reads that snapshot. The **`ask-chat`** worker serves the live Cost & Control admin API.
Nothing blocks the page if a source fails — that section shows "pending" and the error is listed.

## Access

- URL: `https://concerts.morperhaus.org/dashboard`
- Gate: **Cloudflare Access** → Google SSO, restricted to `mike@morper.net`, 24h sessions.
- The **same** Access application also fences `/api/ask/admin*` (shared AUD), so one login covers
  the dashboard and the live admin API. Don't create a second app — `ask-chat` verifies that AUD.

## Daily refresh (the cron)

- Schedule: **`0 6 * * *`** (06:00 UTC), defined in `workers/dashboard-refresh/wrangler.toml`.
  The same file has a second cron, **`0 16 * * MON`**, for the weekly report (see "Owner email").
  Write the weekday as `MON`, never `1`: Cloudflare counts 1 = Sunday.
  `scheduled()` tells them apart by `event.cron`.
- A snapshot older than **26h** shows a **stale** badge on the Overview.

### Manual refresh (on demand)

Requires the `REFRESH_KEY` secret (see SECRETS.md). Streams back the snapshot it just wrote:

```bash
curl "https://concerts-dashboard-refresh.morps.workers.dev/?key=<REFRESH_KEY>"
```

(The `*.workers.dev` URL is harmless without the key; the key is the gate.)

## Owner email

The project emails one reader: the owner. Spec:
[`specs/implemented/global-owner-email.md`](./specs/implemented/global-owner-email.md).

**Where it goes.** Every Worker that sends has a `send_email` binding locked to
`alerts@morperhaus.org`, as both sender and recipient. A send to any other address fails. Email
Routing forwards `alerts@` to the owner's inbox.

**To change the inbox,** edit the `alerts@morperhaus.org` rule under Email Routing → Routing rules
in the Cloudflare dashboard. No deploy is needed, and the repo never holds the inbox address.

### Alerts: once when they start, once when they clear

A problem emails once when it starts and once when it clears. A problem that lasts isn't re-sent.
It's listed under "Still open" in each weekly report until it clears.

| Source | What fires |
|---|---|
| Syndication (GitHub Actions, via `POST /alert`) | A channel failing. A channel silent for 10+ days. The claim check blocking two runs in a row. Quiet while paused. |
| Liner notes (GitHub Actions, via `POST /alert`) | A run that publishes nothing. |
| Daily check (this Worker, after the 06:00 snapshot) | Syndication health not written for 72 h. The data refresh not run for 9 days. The Now Spinning listener offline 24 h, its recognizer failing, or its health unreadable. A dashboard source in `error` two days running. |
| Spend (`ask-chat`, its own binding) | 50, 75 and 100% of the daily cap. |
| Query cap (`mcp-server`, its own binding) | 80% of the daily `query` cap. |

Open alerts live in KV under `alerts:open:<source>`. KV is written only after a send succeeds, so a
failed send is retried on the next report.

**Daily cap.** At most 20 alert emails a day (UTC), counted in KV under `alerts:sent:<day>`. Past
that, alerts are logged and one email says the cap was hit. Nothing is lost: each source retries on
its next report. Spend alerts and the weekly report don't count toward the cap.

### The weekly report

Mondays at 16:00 UTC (8 am Pacific), after the data refresh and liner notes. It's always sent,
even on a quiet week, so **a Monday with no report means the system itself is down.** It covers
Monday to Sunday just ended. Built in `workers/dashboard-refresh/src/weekly.ts`.

- **Waiting on you:** every draft you haven't approved, by headline: notes, a note's social post,
  and On This Day posts (by day). Left out when nothing is waiting.
- **Coming up:** shows whose date falls in the next 7 days, with your photo and video counts, and
  whether an On This Day post of yours is approved or waiting for any of those days. Without one, the
  plain post goes out on its own on the days that qualify.
- **In the queue:** the notes cleared to post and the day each is planned for (Pacific), the first
  four by name. A planned day can move when something else posts. It also counts the notes on the
  site that are held from posting, and says so when the queue is empty.
- **Time to add more:** shown only when the queue is empty or its last planned post is under 4 weeks
  away (`REFILL_DAYS`). It says when the last queued note posts, points at any drafts waiting on you, and
  gives the steps to start more: new ideas arrive every Monday from the Story Proposals schedule (or run it by hand), then `/interview` in a session.
  Left out while the queue is long enough, and while the queue file is missing or stale.
- **Up next by channel:** for each channel, the queued notes and approved On This Day posts
  planned for the next 7 days, by day. A paused channel, or one without credentials, says so
  and lists nothing. The plain On
  This Day post isn't planned ahead, so it isn't listed. Left out while the queue file is missing
  or stale.
- **What people asked:** Ask questions this week and last, up to 5 of the week's questions (most-asked
  first), and what Ask couldn't answer.
- **What went out:** liner notes that reached a channel that week, On This Day posts published
  that week, and visits from social. A note's day is the day it was posted, which can be weeks
  after the date it carries on the site.
- **By channel:** for each channel, what reached it that week and on which day. A channel that
  posted in the last two weeks but not this one says "nothing this week". Left out when no
  channel posted this week.
- **Audience:** visitors against the 4-week average, returning share, spikes, top sources, pages
  and artists. A spike is a day at 3× the median of the 28 days before it and at least 50 visits.
  Top lists show 3 items, each seen at least 3 times.
- **Still open:** every open alert, with the day it started.

The approval, On This Day, queue and per-channel lines come from `public/data/posting-desk.json`, which the
syndicate job rewrites on every completed run (`scripts/syndication/desk.ts`). It is as fresh as
the last run, normally that morning's. While posting is paused the job doesn't run, so the file
isn't rewritten: once it is more than two days old the report gives the count, the day it was
written and "Posting may be paused", and leaves the planned days out. If it doesn't load, the report says the queue didn't load
and "What went out" falls back to the dates on the site.

A section with nothing in it is left out. A source that fails says so in one line ("GA didn't
answer this week"), and the rest still sends. GA runs one batch at a time, after everything else.

### Test triggers

Each needs the `REFRESH_KEY` (1Password). Each sends a real email.

```bash
curl -s "https://concerts-dashboard-refresh.morps.workers.dev/?key=<REFRESH_KEY>&alert=test"
```

```bash
curl -s "https://concerts-dashboard-refresh.morps.workers.dev/?key=<REFRESH_KEY>&alert=watchdog"
```

```bash
curl -s "https://concerts-dashboard-refresh.morps.workers.dev/?key=<REFRESH_KEY>&alert=weekly"
```

- `alert=test`: a fixed test message. Proves the binding, DKIM, DMARC and the forward.
- `alert=watchdog`: the daily check against the stored snapshot. It starts and clears real alerts.
- `alert=weekly`: this week's report, sent now. The response also carries the text.

## Reading the Syndication panel (Overview)

One row per live channel, and the dot is the judgement:

| Dot | Means |
|---|---|
| green | posted within the last 4 days |
| amber | 4–9 days quiet — plausible, since On This Day skips most days |
| red | 10+ days quiet, **or** the last run failed on that channel |

Source is `public/data/syndication-health.json`, written by the syndicate job
itself — so `syndication: not_configured` means no run has written one yet, not
that anything is broken. A file that stops updating is the signal that the
**workflow** stopped; a channel whose timestamp stops while the file keeps
updating is a dead **token**.

Note the snapshot lag: `dashboard-refresh` runs at 06:00 UTC and syndicate at
10:00, so the panel shows yesterday's run. For live state read the file directly
or check the workflow.

Full detail, including the alerting rules, is in
[`SYNDICATION.md`](./SYNDICATION.md) under *Is it still posting?*.

## Reading "Source status" (bottom of Overview)

| Status | Meaning | Action |
|--------|---------|--------|
| `ok` | source configured and returning data | none |
| `not_configured` | feature intentionally skipped (e.g. `github` with no `GH_TOKEN`) | none, unless you want it |
| `error` | an API/schema failure for that one source | read the **"Partial data"** banner — it names the source + error |

Most `error` cases are a **field-name mismatch** against a live API (GA / CF GraphQL / GitHub
shapes are doc-verified, not always live-tested). The fix is usually a one-line query tweak in
`workers/dashboard-refresh/src/index.ts`, then redeploy + manual refresh. A dead source never
blanks the page.

`archiveHealth` is the exception to "one source, one failure": it fetches **nine** files from
`public/data/` and any one of them 404-ing fails the whole section. So an `archiveHealth: error`
right after a data change usually means a file stopped being published, not that a formula broke —
check the `DATA_FILES` list in `index.ts` against what `public/data/` actually ships. Coverage
formulas themselves degrade quietly instead: a file that parses but is missing the block a stage
reads shows `0 / 0`, never an error.

## Admin-IP allowlist (Cost & Control tab)

Allowlisted IPs **bypass the public rate limits and the daily spend cap** on `/api/ask/chat`, so
you can test/debug Ask without burning budget. Managed live from the tab (no redeploy):

- Stored in `ASK_CONTROL` KV under `admin:ips`; read on the turn path with a ~60s isolation cache,
  so a change takes effect within ~a minute.
- `ASK_ADMIN_IPS` (comma-separated env on `ask-chat`) is an optional **break-glass bootstrap**,
  unioned with the KV list.
- Add your current public IP (`curl -s ifconfig.me`) via the tab's **Add** field.
- Admin turns are still recorded in the `ask_turns` ledger; they just skip the gates.
- **Not yet built:** *per-IP reset* (surgically clearing one visitor's spend counter) — needs a
  `SpendCounter.reset()` RPC. The tab labels it "planned".

## Spend caps (keep two values in sync)

| Value | Where | Role |
|-------|-------|------|
| `ASK_MONTHLY_USD` | `workers/ask-chat/wrangler.toml` `[vars]` | **the real cap** enforced on every turn |
| `CAP_USD` | `workers/dashboard-refresh/wrangler.toml` `[vars]` | the cap the dashboard *displays* |

Change both together, then **redeploy** the affected worker(s) — `[vars]` are baked at deploy time.

## Deploys (workers DO auto-deploy on merge)

Every Worker ships from CI on merge to `main`, each gated on its own tests and filtered to its
own directory — `ask-chat`, `dashboard-refresh`, `mcp-server` (#261) and `meta-injector` (#262).
Nothing here needs a manual `wrangler deploy` any more.

The `/dashboard` **frontend** ships automatically via Cloudflare Pages on merge to `main`.

**A deploy is not a refresh.** The dashboard renders a KV snapshot, so a change to how a metric is
computed does not appear until the next 06:00 UTC cron — or a **manual refresh** (above), which is
what you want after merging a coverage change.

Manual deploy is still the escape hatch when CI cannot run:

```bash
cd workers/dashboard-refresh && npx wrangler deploy
```

> If `wrangler` fails with `Authentication error [code: 10000]`, your shell has a stale
> `CLOUDFLARE_API_TOKEN` exported (from the root `.env`) overriding your `wrangler login`.
> `unset CLOUDFLARE_API_TOKEN` (or prefix `env -u CLOUDFLARE_API_TOKEN`) and retry.

## Recovering a bad snapshot

If a refresh writes a corrupt/partial snapshot, either trigger a **manual refresh** (above) or
delete the `dashboard:snapshot` key in the `CONCERTS_DASHBOARD` KV namespace (Cloudflare dashboard
→ Workers & Pages → KV) — the next 06:00 UTC cron rebuilds it from scratch.
