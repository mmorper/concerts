# Morperhaus Concert Archives - Project Context

## Quick Start

**Version:** v7.1.0 (Production)
**Status:** Live at concerts.morperhaus.org
**Last Sync:** 2026-12-26

### Commands

```bash
npm run dev          # Development server
npm run build        # Production build
npm run preview      # Preview production build
npm run build-data   # Fetch & enrich concert data
```

### Key Files

- **Roadmap:** [docs/ROADMAP.md](../docs/ROADMAP.md) - Short/medium-term feature planning
- **Changelog:** [src/data/changelog.json](../src/data/changelog.json) - Release history
- **Main App:** [src/App.tsx](../src/App.tsx)
- **Concert Data:** [public/data/concerts.json](../public/data/concerts.json)
- **Version Management:** [.claude/version-management.md](./.claude/version-management.md)
- **Operator dashboard (internal):** [docs/DASHBOARD_OPERATIONS.md](../docs/DASHBOARD_OPERATIONS.md) — admin/ops guide for the private `/dashboard` console

---

## Architecture

**6 Full-Viewport Scenes** with snap scrolling + standalone pages:

| # | Scene | Component | Tech |
|---|-------|-----------|------|
| 1 | Timeline | Scene1Hero.tsx | D3.js + Hover Preview |
| 2 | Venue Network | Scene4Bands.tsx | D3.js force |
| 3 | Geography | Scene3Map.tsx | Leaflet + Venue Photos |
| 4 | Genres | Scene5Genres.tsx | D3.js sunburst |
| 5 | Artists | ArtistScene/ | Framer Motion + Gatefold |
| 6 | Ask the Archive | components/ask/ | Chat over the MCP tools (ask-chat Worker), ⌘K spotlight |

**Standalone Pages:**

| Route | Purpose |
|-------|---------|
| `/liner-notes` | AI-written weekly stories from the archive (v4.4.0) |
| `/liner-notes/:slug` | Individual post permalink |
| `/whats-playing` | App release notes & changelog (v4.4.0) |
| `/how-it-works` | Interactive data enrichment cascade, 7 tiers (v4.6.0) |
| `/about` | Creator backstory & E-E-A-T signals |
| `/about-mcp` | The MCP connector — add the archive to Claude |
| `/dashboard` | Internal operator console (Cloudflare Access) |

**Tech Stack:** Vite 8 + React 18 + TypeScript 7 + Tailwind 4 + D3 7 + Framer Motion 11 + Leaflet

**Infrastructure:** Cloudflare Pages (hosting) + five Workers, each with its own CI and auto-deploy: `meta-injector` (dynamic OG tags), `mcp-server` (`/mcp` connector), `ask-chat` (Ask the Archive), `dashboard-refresh` (operator dashboard), `now-spinning` (Now Spinning display). GitHub Actions run the data refresh, weekly liner notes, and daily syndication / On This Day.

**Data:** 186 concerts (1984-2027), 261 artists (108 headliners), 80 venues
**SEO:** 92/100 (last analyzed: 2026-02-05)

---

## Documentation Map

```
docs/
├── ROADMAP.md             # Short/medium-term feature planning (ACTIVE)
├── DEEP_LINKING.md        # URL navigation system (scene & entity deep links)
├── LINER_NOTES_PIPELINE.md # Liner notes generation architecture & detector reference
├── SYNDICATION.md         # Social posting: kill switch, channels, schedule, retraction
├── api-setup.md           # API configuration
├── BUILD.md               # Build pipeline & deployment
├── DATA_PIPELINE.md       # Data fetch/validation/enrichment
├── WORKFLOW.md            # Development workflow & process
├── design/                # Visual design system
│   ├── scene-design-guide.md
│   ├── color-specification.md
│   └── changelog-style-guide.md
└── specs/
    ├── implemented/       # Completed feature specs
    ├── future/            # Planned features
    └── archive/           # Superseded specs & historical docs
```

---

## Key Documentation Reference

| Document | Use When |
|----------|----------|
| [.claude/quality-standards.md](quality-standards.md) | **Before submitting any changes** |
| [docs/DEEP_LINKING.md](../docs/DEEP_LINKING.md) | Creating URLs, implementing navigation |
| [docs/DATA_PIPELINE.md](../docs/DATA_PIPELINE.md) | Working with concert data, running enrichment |
| [docs/LINER_NOTES_PIPELINE.md](../docs/LINER_NOTES_PIPELINE.md) | Liner notes generation, detectors, schema |
| [docs/BUILD.md](../docs/BUILD.md) | Deploying, regenerating OG images |
| [docs/WORKFLOW.md](../docs/WORKFLOW.md) | Development lifecycle, data refresh workflow |
| [docs/api-setup.md](../docs/api-setup.md) | Configuring API credentials, troubleshooting auth |

**Deep Linking Quick Reference:**
- Scene URLs: `/?scene={timeline|venues|geography|genres|artists}`
- Artist deep link: `/?scene=artists&artist={normalized-name}`
- Venue deep link (graph): `/?scene=venues&venue={normalized-name}`
- Venue deep link (map): `/?scene=geography&venue={normalized-name}`
- Year deep link: `/?scene=timeline&year=YYYY`
- Normalization: lowercase, replace special chars with hyphens, collapse multiple hyphens

---

## Current Status

**Live Site:** https://concerts.morperhaus.org

**v6.0.0 (2026-08-10):**

- ✅ Song → album attribution across the archive — 1,716 of 1,912 unique artist·song pairs (89.7%), three tiers: top-tracks 253, MusicBrainz 1,428, iTunes 35 (#276/#282)
- ✅ Two detectors off the back of it: `road-tested` (14 findings) and `most-witnessed-album`; `get_concert_setlist` annotates every song with its album (#277)
- ✅ Liner note footers play the song the post is about, and label the fallback when they cannot (#299)
- ✅ Wrong-band audio corrected or removed for 12 artists; Re-Flex's discography was a French remixer's (#275/#300)
- ✅ One archive-stats derivation replaces six; `validate:docs` now guards the shape, not just the prose (#295)
- ✅ Dashboard can see attribution coverage; `lastBuildAt` moves when the resolver runs (#289)

**v6.3.0 Production (Latest — 2026-11-02):**

- ✅ Photos panel — a night's photos and clips slide out of the gatefold: full bleed, card credits, share links, hosted video on R2, a phone layout; each act's own frames plus the room (#602–#618)
- ✅ Ask rebuilt search-first: matches as you type, answers led by a picture and a Playfair line, a layout per answer kind, the crate as a carousel and as ⌘K's empty state (#628–#659)
- ✅ Media inside Ask — `AskMediaViewer` shows the whole night over the answer; gatefold and Ask share `useMediaReel`, media events carry `surface` (#666)
- ✅ Shareable answers — signed snapshots in `ASK_SHARES` KV, Share button, previews by subject, phone share sheets previewed too (#660–#662, #667)
- ✅ Follow-up chips (#655); answers in place, leaving Ask keeps the conversation (#665); search reaches shows abroad (#664)
- ✅ One share icon (lucide `Share`) everywhere; `useShareLink` picks the share sheet on any touch device, iPad included (#668)

**v6.2.0 (2026-10-31):**

- ✅ Ask answers with media — my photographs framed on their `media:crop` box with per-act/per-night attribution, Cover Art Archive sleeves, Deezer portraits, venue photos; personal → sourced → derived ladder at selection and load time (#593)
- ✅ Six new exhibit kinds: `album`, `discography`, `show`, `era`, `shape`, `songs`; artist choice chips with faces; photo lightbox (Esc never reaches the Spotlight)
- ✅ Card and prose share one resolver: `setlistSelection`, `careerPositionNight`, `careerShapeData` extracted in `workers/mcp-server/src/tools.ts`, career text byte-identical on the real archive
- ✅ `/ask-dev?fixtures` renders every card from generated fixtures with no backend; spec in `docs/specs/implemented/ask-media-enrichment/`

**v6.1.0 (2026-10-31):**

- ✅ Social syndication live — Bluesky + Mastodon drip one liner note a day plus On This Day posts; kill switch, retraction, `syndicate:preview`, per-channel health (epic #323, `docs/SYNDICATION.md`)
- ✅ Instagram adapter + R2 card host (#556/#557), **live since 2026-12-06** (#601)
- ✅ Personal media pipeline — `npm run media` (prep → review → ingest → crop), PhotoKit-safe, 30+ shows culled (`.claude/skills/media-pipeline/SKILL.md`)
- ✅ Automatic claim check for liner notes and social copy (#529), notes corrected after owner review (#526/#527)
- ✅ Liner notes no longer publish nothing: failures held for 8 weeks, every gate falls through to a deeper reserve, fact sheet sees every show a post names, exact date spans; empty run fails red (PR #591)
- ✅ Ask the Archive answers album questions — `get_album_info` + album-annotated setlists (#317, PR #591)
- ✅ Model move to Sonnet 5 across all surfaces (#500/#502); TypeScript 7 at the root (#523); `@anthropic-ai/sdk` 1.x (#590)

**Recent Releases:**

- **v7.1.0** (2026-12-26): The night, on the big screen — the Now Spinning TV app grows up. Browse a night's photos with the remote and open them full screen; the index and Worker now carry up to 24 photos a night with per-photo act, city and song place (#844). "What should we play?" and Browse your records (#841). Each play matched to a record in the Discogs collection, with new ones added from the TV (#838, #842); the Worker reaches Discogs through the Pi's WebSocket (#840). Idle-screen notice when the receiver can't be reached (#839). Private play log (#818) and monthly recaps on the TV (#824). Also since v7.0.2: the liner-notes rewrite and writing standard (#758–#761, #787), story proposals and the note writer (#765–#769, #830), On This Day posts written by code (#795), owner alerts and the weekly report (#749–#751), a real not-found page and 404s (#743, #747). The photo index `data/now-spinning` is built with the site, so photo changes need a site deploy; the TV app is installed by hand from the Mac
- **v7.0.2** (2026-11-27): Polish after How It Works (PR #737–#739). Share cards for every How It Works page, driven by one list (`public/data/how-it-works.json`, read by the site, the meta-injector at request time, and `npm run og:how-it-works`); the desktop scene rail adapts its tone to each scene (light on Timeline, dark elsewhere, frosted over Artists, sliding active pill); one `PageHeader` for every standalone page, How It Works chapters included. No liner-notes entry
- **v7.0.1** (2026-11-27): How It Works — a section with two chapters (PR #733, #734). Now Spinning explained with playable diagrams (`src/components/how-it-works/now-spinning/`); How the Archive Is Built replaces the Enrichment Cascade (`/cascade` redirects): one row followed from sheet to site with a live fact tally (`archive/facts.ts`), real street maps, and three questions that open Ask. Menus: text-free desktop rail (Ask magnifier, six dots, a “more” menu), phone bar Ask · Liner Notes · How It Works · About, PageNav with the current page underlined. No liner-notes entry
- **v7.0.0** (2026-11-27): Now Spinning — a record on the turntable at home shows on the TV with the nights it was heard live (epic #687). Raspberry Pi listener (`now-spinning/pi/`, Shazam fingerprint, receiver control, display wake, return to the Apple TV input; #724–#726), Worker + Durable Object (`workers/now-spinning`, #705; Workers Paid #722/#723), web display (#707), tvOS app (`now-spinning/tvos/`, #708). Opening acts counted in most-played songs (#703); artist photo fixes (#680/#683). Follow-ups in v7.0.x: #697
- **v6.3.0** (2026-11-02): The whole night — Photos panel with 150 photos and 22 clips from 46 nights; Ask rebuilt search-first with media playing inside it; shareable answers with subject previews; follow-up chips; one share icon and the share sheet on iPad

---

## Active Work & Next Steps

### In flight — Social Syndication (v6.5.0)

**Epic** [#323](https://github.com/mmorper/concerts/issues/323) · **Spec** [global-social-syndication.md](../docs/specs/future/global-social-syndication.md) · **Operator doc** [SYNDICATION.md](../docs/SYNDICATION.md)

| Channel | State |
| --- | --- |
| Bluesky | Live — daily drip + On This Day, @-mentions for artists/venues |
| Mastodon | Live — no @-mentions yet (#454) |
| Instagram | **Live** since 2026-12-06 — back catalogue seeded, new notes only ([#601](https://github.com/mmorper/concerts/issues/601)) |
| X | Unbuilt ([#335](https://github.com/mmorper/concerts/issues/335)) |
| Video (L3) | Gated on the HyperFrames pilot decision (#100) |

`public/data/syndication-health.json` is the at-a-glance state: per-channel last success, posted counts, consecutive failures. Kill switch: `/social-pause`.

### Watch — weekly liner notes

Four Mondays between 2026-09-14 and 2026-10-26 published nothing. Fixed in PR #591 (held findings in `data/liner-notes-held.json`, reserve 4, fact sheet covers referenced shows, exact spans). **Check the Monday run after it merges**: a red run now means nothing published and GitHub emails the owner. The live fact checker has not been exercised against the fix.

### Operational to-dos (owner)

- [#164](https://github.com/mmorper/concerts/issues/164) — superseded by owner email (docs/specs/implemented/global-owner-email.md): every alert path now emails the owner through Cloudflare Email Sending. `NOTIFY_WEBHOOK_URL` is gone. All three windows done: alerts start and clear by email, and a weekly report goes out Mondays at 16:00 UTC (`&alert=weekly` sends one on demand).
- [#515](https://github.com/mmorper/concerts/issues/515) — TypeScript 7: root done (#523); four Workers (ask-chat, dashboard-refresh, mcp-server, now-spinning) are still on 5.7.

### Paused Initiatives

**Artist Discography UI — #5** (deferred 2026-08-11)

- **Status:** Data layer shipped; the **visual design does not exist**. Deliberately unmilestoned rather than parked on a v6.5 — a version number would stand in for a decision not yet made.
- **Why it is not a scheduling accident:** #5 was opened 2026-02-03, the day after #1. Six releases have shipped past it. It is not blocked and not unimportant; nobody has cracked what it should look like.
- **The spec misleads.** [docs/specs/future/artists-discography.md](../docs/specs/future/artists-discography.md) is 899 lines and reads as ready. It is a **data** spec — MusicBrainz endpoints, cover art, client architecture. That half shipped in v5.4/v6.0. The visual question was never answered.
- **What unblocks it — not inspiration.** This data has never been on screen in any form, so designing a panel means guessing what reads well. Cheap surfaces put it on screen inside an existing visual language first: #286 (How It Works Tier 3) shipped, and #317 (Ask answers album questions) shipped in PR #591. [#22](https://github.com/mmorper/concerts/issues/22) (setlist items — "which album, press play") is the one left. Learn which framing lands, then design the panel.
- **Knock-on:** [#115](https://github.com/mmorper/concerts/issues/115) is **no longer sequenced behind #5** and goes standalone — with an `llm.txt` fix attached, since `llm.txt:127`/`:678` publish `discography.json` to agents and moving it would 404 for them. Sitemap album routes stay out until #5 lands.

To resume: decide the visual framing first — that is the whole blocker. #5's own numbers are stale (`discography.json` is 4.6 MB / 260 artists / 11,366 releases, not 2.5 MB / 247 / 15k+).


**HyperFrames video pilot — Social Distortion Thread** (shelved 2026-05-17)

- **Status:** First pilot video built, rendered, and delivered with audio. Paused awaiting pilot review decision [#100](https://github.com/mmorper/concerts/issues/100). Templates A/B/D ([#99](https://github.com/mmorper/concerts/issues/99)) not started.
- **Branch:** `pilot/hyperframes-poc` is gone; the video workspace landed on `main` in #400
- **Tag:** `pilot/social-distortion-thread-v1` at commit `09f065d` (permanent reference even if branch is ever deleted)
- **Start here if resuming:** [docs/specs/future/hyperframes-poc/README.md](../docs/specs/future/hyperframes-poc/README.md) — the folder's front door (#447). Supersedes the old `HANDOFF.md`, which was deleted as stale.
- **Pattern library (reusable for future videos):** [video/PATTERNS.md](../video/PATTERNS.md)
- **Postmortem:** [video/compositions/social-distortion-thread/POSTMORTEM.md](../video/compositions/social-distortion-thread/POSTMORTEM.md)
- **Final MP4** is gitignored (regenerable in ~37s via `cd video && node scripts/render.mjs --slug social-distortion-thread`)

To resume: read the folder README, make the [#100](https://github.com/mmorper/concerts/issues/100) green/yellow/red call, then either merge or iterate.

---

See [docs/ROADMAP.md](../docs/ROADMAP.md) for current priorities.

**Open GitHub issues (top of the queue):**

1. **#164** — Alert transport: owner email, Windows 1–2 done; the weekly report is next
2. **#335** — X adapter
3. **#454** — Mastodon @-mentions
4. **#22** — Audio preview on setlist items (next step toward #5)
5. **#115** — `discography.json` (4.9 MB) shipped but unused by the client — #317 confirmed Ask doesn't need it
6. **#100** — HyperFrames pilot green/yellow/red call
7. **#515** — TypeScript 7 in the Workers
8. **#69** — Genre coverage for openers
9. **#68** — Deferred liner-notes detectors

---

## Documentation Guidelines

**Before creating new documentation:**
1. **Review existing docs first** — Check if content belongs in existing files
2. **Consolidate when possible** — Prefer editing over creating new files
3. **Follow existing structure:**
   - `docs/ROADMAP.md` — Current priorities and planned features
   - `src/data/changelog.json` — Release history with highlights
   - `docs/WORKFLOW.md` — Development workflow and process
   - `docs/BUILD.md` — Build pipeline and deployment
   - `docs/DATA_PIPELINE.md` — Data fetch/validation/enrichment
   - `docs/specs/future/` — Detailed specs for planned features
   - `docs/specs/implemented/` — Completed feature implementation details

---

## Version Release Workflow

Use the `/release` command in Claude Code to automate the release process:

```
/release minor          # New feature
/release patch          # Bug fix
/release --dry-run      # Preview changes
```

The command handles: changelog, package.json, ROADMAP, README, context.md, spec file moves, validation, git commit/tag/push.

See `.claude/commands/commands.md` for full documentation.

---

## Recent Commits (Last 10)

- `6ce1ba2` — test: compare by id, not a detector name the type does not allow
- `3e1ed6b` — chore(deps): bump @anthropic-ai/sdk in /workers/mcp-server (#587)
- `ee5f37c` — chore(deps): bump @anthropic-ai/sdk from 0.135.0 to 1.3.0 (#590)
- `15b995c` — content: update syndication ledger + health [automated]
- `d74ed71` — chore(deps-dev): bump googleapis (#589)
- `779fcc2` — chore(deps-dev): bump @cloudflare/workers-types (#586)
- `e022dae` — chore(deps): bump dotenv (#588)
- `057a18a` — chore(deps-dev): bump @cloudflare/workers-types (#585)
- `f564392` — chore(deps-dev): bump @cloudflare/workers-types (#584)
- `1f1ec4c` — chore(deps): bump agents in /workers/mcp-server in the mcp-agents group (#583)

---

*Last updated: 2026-12-26 by Claude Code for v7.1.0 release*
