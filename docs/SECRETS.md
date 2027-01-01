# Secrets & Credential Management

How secrets are stored across this project and how to rotate them safely. This is the
**operational** companion to [`api-setup.md`](./api-setup.md) — that doc explains how to
*obtain* each key; this one explains *where each lives* and *how to rotate it*.

> **Why this doc exists:** secrets are sprawled across several stores. On 2026-06-17 the
> Anthropic key was rotated but only one of its six homes was updated; because the old key
> was already revoked, a production worker and both CI workflows silently ran on a dead key
> until the gap was found. The matrix below is the inventory that prevents a repeat.

---

## The golden rules

1. **Update every home _before_ revoking the old credential.** Revoking first = guaranteed
   outage. Order is always: rotate-new → propagate to all homes → verify → *then* revoke old.
2. **Never print a secret value.** Compare across files by fingerprint, never by `cat`:
   ```bash
   grep -i '^ANTHROPIC_API_KEY' <file> | sed 's/^[^=]*=//' | tr -d '"' | xargs printf '%s' | shasum -a 256 | cut -c1-12
   ```
   Same 12-char hash = same value. (Also compare `last6` of the value as a sanity check.)
3. **Pipe, don't paste.** When setting a remote secret, stream it from the local file so the
   value never appears in your terminal, shell history, or this transcript (see commands below).
4. **Local secret files are gitignored** (`.env`, `**/.dev.vars`). Never commit them; never
   add a real value to a `*.example` file.
5. **`VITE_`-prefixed vars are NOT secret** — Vite compiles them into the public client bundle.
   Anything truly secret must never carry the `VITE_` prefix.

---

## Secret → store matrix

Every secret and every place it must be set. "Local" = gitignored file for dev; "Prod" =
the live runtime store; "CI" = GitHub Actions repo secret.

### Anthropic API key — **6 homes** (the one that bit us)

| Home | Store | Used by |
|------|-------|---------|
| root `.env` | local | `scripts/` — liner-notes pipeline, narration generation |
| `workers/ask-chat/.dev.vars` | local | ask-chat dev server |
| ask-chat | **prod** `wrangler secret` | ask-chat agent loop (`/api/ask/chat`) |
| `workers/mcp-server/.dev.vars` | local | mcp-server dev server |
| mcp-server | **prod** `wrangler secret` | MCP `query` tool (`/mcp`) |
| GitHub Actions | **CI** repo secret | `liner-notes.yml`, `data-refresh.yml` |

> meta-injector does **not** use the Anthropic key.

### Worker-only secrets (ask-chat) — prod `wrangler secret` + local `.dev.vars`

| Secret | Purpose | Notes |
|--------|---------|-------|
| `SESSION_HMAC_KEY` | signs the short-lived Turnstile→session token | local dev mints sessions with `scripts/mint-dev-session.mjs` using the **same** value |
| `TURNSTILE_SECRET` | Turnstile server-side verification (session issuance) | public **site** key is separate (frontend, not secret) |

`ACCESS_TEAM_DOMAIN` / `ACCESS_AUD` in `ask-chat/wrangler.toml` `[vars]` are **identifiers,
not secrets** — they identify the Cloudflare Access app; knowing them grants nothing.

### Worker-only secrets (dashboard-refresh) — prod `wrangler secret` (single home each)

The operator dashboard's daily snapshot builder. Each has **one home** (the prod worker) — they
were set straight to prod, so there is normally no `.dev.vars` for this worker. See
[`DASHBOARD_OPERATIONS.md`](./DASHBOARD_OPERATIONS.md) for how they're used.

| Secret | Purpose | Notes |
|--------|---------|-------|
| `CF_API_TOKEN` | Cloudflare GraphQL (traffic/5xx) + Analytics Engine SQL (`ask_turns`/`mcp_queries`) | Account token, **Account Analytics: Read**. Rotate at Cloudflare → My Profile → API Tokens. |
| `GA_SA_KEY_JSON` | GA4 service-account key (full JSON) for sessions/engagement | **Shared with the Pitch dashboard** (`pitch-dashboard-ga@pitch-analytics-mcp…`). Rotating the SA key affects **both** dashboards — update Pitch too. |
| `GA_IMPERSONATE_SUBJECT` | domain-wide-delegation subject the SA impersonates (`mike@morper.net`) | identifier-ish, not a credential; required because GA access is via DWD |
| `GA_PROPERTY` | numeric GA4 property id (`343639505`) | not secret (an identifier); stored as a secret for convenience |
| `REFRESH_KEY` | gates the manual-refresh endpoint (`GET /?key=…`) | optional; any random string. Rotate by `wrangler secret put` + re-share. |
| `GH_TOKEN` | fine-grained PAT (`mmorper/concerts`, read Contents/Issues/PRs) for the Development tab | optional; expires (current one: about 3 March 2027) — regenerate on the GitHub PAT page and re-put |

**`OWNER_ALERT_KEY` is the exception: three homes.** It's the bearer key GitHub Actions jobs use
to report alerts to `POST /alert` on this Worker (`docs/specs/implemented/global-owner-email.md`).

| Home | Where |
|---|---|
| 1Password | the copy to restore from |
| prod `wrangler secret` | `dashboard-refresh` |
| GitHub Actions | repo secret `OWNER_ALERT_KEY` |

Rotate all three together, or GitHub's reports get 401 and stop arriving. Unset on the Worker,
`/alert` answers 503 to everyone. The endpoint's address is the GitHub Actions **variable**
`OWNER_ALERT_URL` (not a secret).

### Now Spinning tokens — two tokens, several homes each (#687)

The Now Spinning Worker (`workers/now-spinning`) takes two tokens. The **ingest** token lets the
Pi write; the **display** token lets a display read. Neither can do the other's job, so a leaked
Pi token can't read what's playing and a display can't post a song. The Pi's token also opens the
relay to Discogs (below), which hands over `DISCOGS_TOKEN` with each request, so if it leaks,
replace both. Until **both** are set, the
Worker answers `503` to everything.

Generate each with `openssl rand -hex 32`, and make them different. Hex, not base64: the web
page sends its token as a WebSocket subprotocol, which may not contain `/` or `=`.

| Secret | Homes | Notes |
|--------|-------|-------|
| `NOW_SPINNING_INGEST_TOKEN` | 1Password (the copy to restore from) · prod `wrangler secret` (now-spinning) · `workers/now-spinning/.dev.vars` (gitignored; create it from 1Password on each Mac) · the Pi's `/etc/now-spinning/env` (root-only) | Rotating it: set the new value on the Worker and on the Pi together; until both match, songs aren't shown. |
| `NOW_SPINNING_DISPLAY_TOKEN` | 1Password (the copy to restore from) · prod `wrangler secret` (now-spinning) · `workers/now-spinning/.dev.vars` (gitignored; create it from 1Password on each Mac) · prod `wrangler secret` (dashboard-refresh, to read `/health`) · `Secrets.xcconfig` on Mike's Mac (built into the tvOS app) · each browser that has opened `/now-spinning` | Rotating it signs every display out: rebuild the tvOS app from Xcode, and open `/now-spinning#token=…` again in each browser. |

```bash
cd workers/now-spinning
npx wrangler secret put NOW_SPINNING_INGEST_TOKEN     # paste at the prompt, never on the command line
npx wrangler secret put NOW_SPINNING_DISPLAY_TOKEN
```

A third token, `NOW_SPINNING_EXPORT_TOKEN`, reads the play log (`GET /api/now-spinning/plays`) and
nothing else. Until it is set, and differs from the other two, that route alone answers `503`.

`GET /api/now-spinning/month` takes no token, on purpose: it gives only this month's totals (plays,
minutes, days spun, plays heard live, plays per day) and top artists, songs and albums with cover
URLs (no times of day, no full play list), for the owner's iPad widget.

| Secret | Homes | Notes |
|--------|-------|-------|
| `NOW_SPINNING_EXPORT_TOKEN` | 1Password (the copy to restore from) · prod `wrangler secret` (now-spinning) · the private memories repository's Actions secrets (its daily "Copy Now Spinning plays" workflow) | Rotating it: set the new value in both places; until they match, the daily copy fails and the Worker keeps logging. |

A fourth, `NOW_SPINNING_RECAP_TOKEN`, uploads the monthly recap videos
(`PUT /api/now-spinning/recaps/YYYY-MM.mp4|jpg`) into the `concerts-media` bucket through the
Worker's R2 binding, and does nothing else. Until it is set, and differs from the other three,
uploads alone answer `503`. No R2 API token is involved. It can also name one file by its SHA-256
(`…/recaps/expect/<name>`), which may then be sent once within an hour without it.

| Secret | Homes | Notes |
|--------|-------|-------|
| `NOW_SPINNING_RECAP_TOKEN` | 1Password (the copy to restore from) · prod `wrangler secret` (now-spinning) · the private memories repository's Actions secrets (its "Monthly Now Spinning recap" and "Send a recap to the TV" workflows) | Rotating it: set the new value in both places, then run that workflow by hand; until they match, recaps still render but don't reach the TV. The code in each recap's file name is made from it, so recaps sent before a change keep their old address until they are sent again. |

`DISCOGS_TOKEN` reads the owner's Discogs collection, so each play can name the record it came
from. It is a Discogs personal token, which Discogs doesn't offer with limits: it can do anything in
the account, so it is never sent to a display. The Pi is handed it with each request it makes to
Discogs for the Worker (`now-spinning/pi/now_spinning/relay.py`); it keeps no copy. Until it is set, matching plays to records is off and
nothing else changes.

`NOW_SPINNING_SHELF_TOKEN` lets the TV app answer about a record that was played and isn't in that
collection (`POST /api/now-spinning/shelf/answer`), and does nothing else. The most it can do to
Discogs is add a record the Worker itself has offered, at most 20 a day, and undo that add within ten
minutes. Until it is set, differs from the other four, and `DISCOGS_TOKEN` is set too, no record is
ever offered. Generate it like the others (`openssl rand -hex 32`).

| Secret | Homes | Notes |
|--------|-------|-------|
| `DISCOGS_TOKEN` | 1Password (the copy to restore from) · prod `wrangler secret` (now-spinning) · the private memories repository's Actions secrets (its matching test) | Generate it at Discogs → Settings → Developers. Generating a new one ends the old one at once, so set both places straight away; until then the shelf keeps its last copy. |
| `NOW_SPINNING_SHELF_TOKEN` | 1Password (the copy to restore from) · prod `wrangler secret` (now-spinning) · `Secrets.xcconfig` on Mike's Mac (built into the tvOS app) | Rotating it: set the new value on the Worker and rebuild the tvOS app; until both match, the TV still offers records but can't add them. |

The same Worker reads two more secrets, `NOW_SPINNING_NAME_ME` and `NOW_SPINNING_NAME_WIFE`: the
two first names the screen uses for "just <name>". They are not credentials. They are secrets
only so that they stay out of this public repository; `wrangler.toml` is committed, so they must
never go in its `[vars]`. Homes: prod `wrangler secret` (now-spinning), and
`workers/now-spinning/.dev.vars` for local runs. Both are optional: unset, the screen says "just
one of us". How to set them:
[`NOW_SPINNING_OPERATIONS.md`](NOW_SPINNING_OPERATIONS.md#the-names-on-screen).

### Data-pipeline secrets — root `.env` (local) + GitHub Actions (CI)

Google OAuth + Maps/Places + music APIs, consumed by `scripts/` locally and by the
`data-refresh.yml` / `liner-notes.yml` workflows in CI:

`GOOGLE_SHEET_ID` · `GOOGLE_CLIENT_ID` · `GOOGLE_CLIENT_SECRET` · `GOOGLE_REDIRECT_URI` ·
`GOOGLE_REFRESH_TOKEN` · `GOOGLE_MAPS_API_KEY` · `GOOGLE_PLACES_API_KEY` · `SHEET_RANGE`

Not secrets, and nothing to set: TheAudioDB's free key is public ("123") and built into
`scripts/utils/theaudiodb-client.ts`. Set `THEAUDIODB_API_KEY` only for a Premium key. Last.fm
is gone from the pipeline (it serves the same grey star for every artist), so there is no
`LASTFM_API_KEY`.

Build-time / public (compiled into the client bundle — **not secret**, but set in CI for the
build): `VITE_SETLISTFM_API_KEY` · `VITE_GA_MEASUREMENT_ID` · `VITE_TURNSTILE_SITE_KEY` ·
`VITE_CARTO_API_KEY`.

### Client build-time vars — **3 homes each** (#448)

Every `VITE_*` the client reads is public and ships in the bundle. They are listed here not
because they are secret but because **three different machines can build this site, and each
reads from a different store.** Miss one and the feature turns itself off silently.

| Home | Store | Used by |
|------|-------|---------|
| root `.env` | local | `npm run dev` and local builds — gitignored, so it never reaches either CI |
| GitHub Actions | **CI** repo secret | `deploy.yml` — the `v*` tag build runs on a runner that only has a `git clone` |
| Cloudflare Pages | **prod** dashboard env var (Production + Preview) | the push-to-`main` git-integration build |

Three homes exist because **two deploy paths are live** (see the header of `deploy.yml`) plus
local. Vite inlines `VITE_*` at build time on whichever machine builds, so the Pages dashboard
value is invisible to a GitHub Actions build and the repo secret is invisible to a Pages build.
Each path needs its own copy. `.env` being complete proves nothing about the other two.

Current coverage:

| Var | `.env` | GH secret | Pages | Missing-value behaviour |
|-----|:--:|:--:|:--:|---|
| `VITE_CARTO_API_KEY` | ✅ | ✅ | ✅ | map falls back to Esri basemap |
| `VITE_GA_MEASUREMENT_ID` | ✅ | ✅ | ✅ | analytics silently disabled |
| `VITE_TURNSTILE_SITE_KEY` | ✅ | ✅ | ✅ | Ask session gate bypassed |
| `VITE_SETLISTFM_API_KEY` | ✅ | ✅ | — | setlist lookups fail |
| `VITE_TICKETMASTER_API_KEY` | ✅ | ✅ | ✅ | upcoming-tour lookups return null |
| `VITE_ASK_BASE_URL` | ✅ | n/a | n/a | empty is correct in prod (same-origin) |

All three stores now agree. When adding a new `VITE_*`, set it in all three or the feature
will work locally, work on `main`, and quietly not work on the next tagged release.

Note that nothing here has ever bitten production: `deploy.yml` was added 2026-08-12, after the
newest tag (`v6.0.0`, 2026-08-10), and every run of it so far has been a `workflow_dispatch`
preview. Production has only ever been built by the Pages path. The exposure is on the *next*
release, since `/release` pushes a `v*` tag.

Failure mode: no watermark and no error. The map falls back to Esri's keyless dark canvas
(`src/utils/basemap.ts`) and simply looks slightly different. Verify with a byte-size check
rather than by eye — a watermarked tile is larger than a clean one:

```bash
# clean ≈ 4980 bytes · watermarked ≈ 6977 bytes
curl -s -o /dev/null -w '%{size_download}\n' \
  "https://basemaps.cartocdn.com/rastertiles/dark_all/4/2/5.png?key=$KEY"
```

CARTO does **not** enforce the domain registered when requesting the key — verified by
serving the clean tile against a junk `Referer`. The registered domain is capacity-planning
metadata, not access control, so the key does gate quota (5M tile requests/month) and is
worth keeping out of the public repo even though it is readable in the deployed bundle.

### Syndication credentials — root `.env` (local) + GitHub Actions (CI)

Consumed by `scripts/syndication/` locally and by the `syndicate.yml` workflow in CI.
Two homes each, no prod store: nothing in the Workers or the client bundle ever holds these.

| Secret | Store | Used by | Notes |
|--------|-------|---------|-------|
| `BLUESKY_IDENTIFIER` | local + CI | Bluesky adapter | The handle — `concerts.morperhaus.org`, the custom domain, since 2026-08-22. Not secret on its own; kept alongside the password so both rotate together. The account moved off `concertsmorperhaus.bsky.social` and that handle no longer resolves; the DID `did:plc:zmrewnmc4lh2vytxmsa5flyd` is what actually persists across any future rename. |
| `BLUESKY_APP_PASSWORD` | local + CI | Bluesky adapter | **An app password, never the account password.** Scoped, revocable, and — unusually — it does not expire. Generated at Settings → Privacy and Security → App Passwords. |
| `MASTODON_BASE_URL` | local + CI | Mastodon adapter | The instance — `https://mastodon.social`. An identifier, not a secret, but the adapter is useless without it. |
| `MASTODON_ACCESS_TOKEN` | local + CI | Mastodon adapter | Settings → Development → your app. No expiry. Needs `write:statuses` and `write:media`. |
| `INSTAGRAM_USER_ID` | CI | Instagram adapter | The professional account's id: Graph API Explorer → `me/accounts?fields=instagram_business_account`. Not secret, kept with its token. |
| `INSTAGRAM_ACCESS_TOKEN` | CI | Instagram adapter | Meta Business **system-user** token, expiration *Never*. Business settings → Users → System users → Generate new token. Steps: `docs/specs/future/global-instagram-syndication.md` §"Account setup". |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | CI | `scripts/syndication/host.ts` | Set 2026-12-06 for the `concerts-syndication` bucket (#601). Cloudflare R2 API token, **Object Read & Write scoped to the one bucket**. Instagram fetches cards by URL, so they are hosted here briefly. |
| `R2_BUCKET`, `R2_PUBLIC_URL` | CI | `scripts/syndication/host.ts` | Set 2026-12-06 (#601): `concerts-syndication` and its public r2.dev URL. Configuration rather than secrets; kept together. |

`BLUESKY_SERVICE` overrides the PDS host (default `https://bsky.social`) and is
configuration, not a secret — set it only when pointing at a different service.

**The account handles, for reference** (public, not secrets):

| Channel | Handle | Note |
|---------|--------|------|
| Mastodon | `@concertsmorperhaus@mastodon.social` | Verified from the site via `rel="me"` in `index.html`. |
| Bluesky | `@concerts.morperhaus.org` | Custom domain, verified by DNS TXT. The old `concertsmorperhaus.bsky.social` no longer resolves. |
| Instagram | `@concertsmorperhaus` | Live since 2026-12-06 (#601). |
| X | `@concertsmorps` | **Deliberately different.** X caps handles at 15 characters and `concertsmorperhaus` is 18. Not a typo — do not "correct" it. Phase 3 (#335). |

The **bio copy and Mastodon metadata fields** for these accounts are recorded in
`docs/specs/future/global-social-syndication.md` §"Account Setup" — the profiles
live on servers we do not control, so the repo holds the source of truth.

**A missing credential is not an error.** `configured()` returns false, the run
skips that channel with a notice, and the other channel still posts. Adding
Mastodon a week after Bluesky must not be a broken run.

**Revoking beats rotating here.** Both credentials are revocable from the
account's own settings, and neither has an expiry to race — so if either leaks,
revoke it in the platform UI first and generate a new one, rather than
following the rotate-then-revoke order the golden rules impose on API keys with
no revocation surface.

### Media hosting — root `.env` only

Consumed by `npm run media:publish-video`, which puts trimmed clips on the site. **One home:**
it needs the renders, which exist only on the owner's Mac, so no CI job runs it and nothing
goes in GitHub Actions. A new worktree needs its own copy of `.env`.

| Secret | Store | Notes |
|--------|-------|-------|
| `R2_MEDIA_ACCOUNT_ID` | local | The Cloudflare account id. An identifier, kept with its token. |
| `R2_MEDIA_ACCESS_KEY_ID`, `R2_MEDIA_SECRET_ACCESS_KEY` | local | R2 API token, **Object Read & Write scoped to `concerts-media` only**. The secret is shown once. Mint at R2 → Manage API Tokens. |
| `R2_MEDIA_BUCKET` | local | `concerts-media`. Configuration, not a secret. |
| `R2_MEDIA_PUBLIC_URL` | local | `https://media.morperhaus.org`. Configuration, not a secret. |

`npm run reel -- <slug> --upload` uses them too, under `social/`.

These are separate from the `R2_` values above on purpose. A token is scoped to one bucket, so
sharing names would mean one job's credentials could reach the other's objects.

The bucket keeps r2.dev access off and serves through the custom domain, because r2.dev is
rate-limited and has no CDN cache. Its CORS policy, on the JSON tab of the bucket's Settings:

```json
[
  {
    "AllowedOrigins": ["https://concerts.morperhaus.org", "http://localhost:5173"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["Range"],
    "ExposeHeaders": ["Content-Length", "Content-Range", "Accept-Ranges"],
    "MaxAgeSeconds": 86400
  }
]
```

Playback does not need it: a plain `<video src>` loads without CORS. It is set up front because
changing it later means purging a year-long cache. `media:publish-video` warns if it is absent.

The bucket also holds a `robots.txt` at its root, because the site's `public/robots.txt` does not
cover this host. It tells AI training crawlers `Disallow: /`, and allows everyone else. Its crawler
list matches the training group in `public/robots.txt`, so a crawler added there is added here too.
Nothing in the repo writes this object: upload a new copy with `R2Host.put`, using the `R2_MEDIA_`
values above.

To rotate: mint a new token, update `.env`, run `npm run media:publish-video -- --only <clip>
--force` on a live clip to prove it, then revoke the old token. Nothing else holds it.

---

## Rotation runbook

Replace `<NAME>` with the secret. Example shown for `ANTHROPIC_API_KEY`; adapt the home list
from the matrix above for any other secret.

**1. Mint the new credential** in the provider console (Anthropic / Google / etc.).
**Do not revoke the old one yet.**

**2. Update every LOCAL home.** Edit each gitignored file by hand, or propagate from one
known-good file. Confirm convergence by fingerprint (never by printing):

```bash
for f in .env workers/ask-chat/.dev.vars workers/mcp-server/.dev.vars; do
  v=$(grep -i '^ANTHROPIC_API_KEY' "$f" | sed 's/^[^=]*=//' | tr -d '"' | xargs printf '%s')
  printf '%-40s %s\n' "$f" "$(printf '%s' "$v" | shasum -a 256 | cut -c1-12)"
done
# all three hashes must match
```

**3. Update every PROD home** — stream from the local file so the value is never printed:

```bash
# ask-chat prod
( cd workers/ask-chat && grep '^ANTHROPIC_API_KEY' .dev.vars | sed 's/^[^=]*=//' | tr -d '"' \
  | xargs printf '%s' | npx wrangler secret put ANTHROPIC_API_KEY )

# mcp-server prod
( cd workers/mcp-server && grep '^ANTHROPIC_API_KEY' .dev.vars | sed 's/^[^=]*=//' | tr -d '"' \
  | xargs printf '%s' | npx wrangler secret put ANTHROPIC_API_KEY )
```

`wrangler secret put` takes effect immediately — **no redeploy needed**; the running worker
picks it up on the next request.

**4. Update CI** — stream into the GitHub repo secret:

```bash
grep '^ANTHROPIC_API_KEY' .env | sed 's/^[^=]*=//' | tr -d '"' | xargs printf '%s' \
  | gh secret set ANTHROPIC_API_KEY
gh secret list | grep ANTHROPIC   # confirm the "Updated" timestamp is now
```

**5. Verify before revoking.**
- Prod MCP: call the `query` tool against `concerts.morperhaus.org/mcp` (a 401/auth error
  means a stale key somewhere).
- Prod ask-chat: `GET /api/ask/status` → `{mode}`; then a real `/api/ask/chat` turn.
- CI: `gh workflow run liner-notes.yml` (or wait for the next scheduled run).

**6. Now revoke the old credential** in the provider console. Done.

---

## Incident shortcut (leaked key)

If a key **leaks** (e.g. surfaces in a transcript/log), the old key is compromised and must
die — but the runbook order still holds to avoid an outage:

1. Mint new → propagate to **all** homes (steps 2–4) as fast as possible.
2. Verify (step 5).
3. Revoke the leaked key (step 6).

If you must revoke *immediately* (active abuse) and accept downtime, do so first — then expect
mcp-server `/mcp` and CI to fail until every home is updated. Know the matrix before choosing.

---

## See also

- [`api-setup.md`](./api-setup.md) — how to obtain each API key/credential.
- `workers/ask-chat/wrangler.toml` — inline secret list + Access identifiers.
- `docs/specs/implemented/global-ask-the-archive-chat/SPEC.md` §"Kill switch" — the ask-chat
  cost/abuse controls those secrets gate.
