# Morperhaus Concert Archives

Interactive web application for exploring personal concert history (1984-present).

**Live:** https://concerts.morperhaus.org
**Version:** v7.1.0 | 187 concerts, 263 artists, 81 venues
**Stack:** Vite 8, React 18, TypeScript 7, Tailwind 4, D3.js 7, Leaflet

---

## Quick Start

```bash
npm run dev          # Start dev server
npm run build        # Production build
npm run build-data   # Refresh data pipeline
```

---

## Skill References

**Before implementing UI changes**, read:
- `.claude/skills/design-system/SKILL.md` — Colors, typography, component patterns

**Before querying or modifying data**, read:
- `.claude/skills/data-schema/SKILL.md` — Data structures, normalization, relationships

**Before working with external APIs**, read:
- `.claude/skills/api-integration/SKILL.md` — Ticketmaster, setlist.fm, geocoding patterns

**Before adding user interactions or features**, read:
- `.claude/skills/analytics/SKILL.md` — Event tracking, GA4 patterns, naming conventions

**Before working with personal photography or video**, read:
- `.claude/skills/media-pipeline/SKILL.md` — safety invariants (the Photos library is
  never modified), the imagery rubric, attribution rules, inbox contract, and the findings
  that must not be re-derived

**Before working on the liner notes pipeline or detectors**, read:
- `docs/LINER_NOTES_PIPELINE.md` — Full pipeline architecture, detector reference, schema
- `.claude/skills/liner-notes-voice/SKILL.md` — Voice & tone rules for prose generation

**Before touching anything that posts to social channels**, read:
- `docs/SYNDICATION.md` — Kill switch, channels, schedule, retraction, credentials

---

## Slash Commands

| Command | Purpose |
|---------|---------|
| `/release` | Ship a version (changelog, git, deploy) |
| `/changelog` | Create changelog entry |
| `/roadmap` | Update README "What's Next" from issues |
| `/release-undo` | Rollback a release |
| `/spec` | Create feature specification |
| `/implement` | Start work on a spec |
| `/context-sync` | Update context files |
| `/validate` | Run all validation checks |
| `/data-refresh` | Orchestrate data pipeline |
| `/media-add` | Add a show's photos and videos from chat |
| `/interview` | Ask the owner about shows and story ideas; record his answers |
| `/seo` | SEO analysis & optimization report |
| `/preview` | Start dev server with context |
| `/hotfix` | Emergency patch workflow |
| `/handoff` | Create session handoff document |
| `/commands` | List all project slash commands |

---

## Key Documentation

| When | Read |
|------|------|
| Adding concerts | `docs/DATA_PIPELINE.md` |
| Releasing versions | `.claude/commands/release.md` |
| URL navigation | `docs/DEEP_LINKING.md` |
| Writing changelogs | `.claude/readme-maintenance.md` (voice guidelines) |
| Current state & recent work | `.claude/context.md` |
| Liner notes pipeline & detectors | `docs/LINER_NOTES_PIPELINE.md` |
| Social posting — pausing it, channels, schedule | `docs/SYNDICATION.md` |
| Running tests / why CI is split | `test/README.md` — the root suite excludes `workers/**`; each Worker has its own config and its own CI workflow |
| Rotating a secret / where keys live | `docs/SECRETS.md` |
| Operating the internal dashboard | `docs/DASHBOARD_OPERATIONS.md` |
| Now Spinning: setting up, updating and troubleshooting it (not the shared Pi itself) | `docs/NOW_SPINNING_OPERATIONS.md` |

---

## Project Structure

```
src/
├── components/scenes/     # Scenes 1-5: Timeline, Venues, Map, Genres, Artists
├── components/ask/        # Scene 6: Ask the Archive (scene, ⌘K spotlight, chat)
├── services/              # API clients (Ticketmaster, setlist.fm)
├── hooks/                 # React hooks
├── types/                 # TypeScript interfaces
└── data/                  # Changelog data

public/data/               # Generated data files
scripts/                   # Data pipeline scripts
workers/                   # Cloudflare Workers (meta-injector, mcp-server, ask-chat,
                           #   dashboard-refresh, now-spinning)
now-spinning/pi/           # Now Spinning: the Raspberry Pi listener (Python, uv)
now-spinning/tvos/         # Now Spinning: the tvOS app (SwiftUI, XcodeGen)
docs/                      # Documentation & specs
.claude/                   # Claude Code configuration
```

---

## Key Files

| Purpose | Path |
|---------|------|
| Concert data | `public/data/concerts.json` |
| Artist metadata | `public/data/artists-metadata.json` |
| Venue metadata | `public/data/venues-metadata.json` |
| Changelog | `src/data/changelog.json` |
| Types | `src/types/concert.ts` |
| Normalization | `src/utils/normalize.ts` |

---

## Conventions

- **Normalized names:** Hyphenated lowercase (`"Depeche Mode"` → `"depeche-mode"`)
- **Deep links:** `/?scene=artists&artist=depeche-mode`, plus `&show=YYYY-MM-DD` for one
  night's setlist. Grammar and the list of surfaces that emit it: `docs/DEEP_LINKING.md`
  (v1.2). Build URLs with `src/utils/deepLinks.ts` and assert against
  `test/fixtures/deep-link-urls.json` — never hand-build them.
- **Commit prefixes:** `feat:`, `fix:`, `docs:`, `data:`, `refactor:`
- **Version validation:** `npm run validate:version`
- **Scene roster:** `SCENE_MAP` / `SCENE_NAMES` / `SCENE_LABELS` in
  `src/components/changelog/constants.ts` are the single source of truth. Adding
  a scene means adding it there, then running `npm run validate:docs` — it fails
  naming the prose in README, `docs/ROADMAP.md` and this file that still
  disagrees. Stats in those files are checked the same way, against
  `concerts.json`. CI runs it on every PR (#284).
- **QA before merge:** every PR a Claude session opens gets an independent QA pass before it
  is called ready to merge. The authoring session starts it without being asked, on a different
  model from its own. The loop and its few exceptions (`/release`, `/hotfix`, Dependabot) are
  in `.claude/skills/steward/SKILL.md`; the rubric is `.claude/skills/qa-review/SKILL.md`. The
  owner merges; QA never authorises a merge.

**Avoid:**
- Creating new docs without checking if content belongs in existing files
- Adding features or refactoring beyond what's requested
- Time estimates in plans (focus on what, not when)
- Over-engineering: prefer simple, focused solutions
