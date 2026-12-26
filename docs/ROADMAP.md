# Roadmap

## Current State (v7.1.0)

- **186 concerts** spanning 1984-2027
- **261 artists** (including openers) with 100% imagery coverage
- **80 unique venues** across 36 cities
- **11,366 releases** joined against attendance — 178 shows carry album-cycle data
- **1,716 of 1,912 setlist songs** matched to the studio album they came from (89.7%)
- **6 interactive scenes**: Timeline, Venues, Geography, Genres, Artists, Ask the Archive
- **Standalone pages**: /liner-notes, /whats-playing, /how-it-works (landing; chapters /how-it-works/the-archive and /how-it-works/now-spinning), /about, /about-mcp, /dashboard
- **Syndication**: a liner note a day plus On This Day, on Bluesky and Mastodon
- **Now Spinning**: a record on the turntable at home shows on the TV with the nights it was heard live (a Raspberry Pi listener, a Worker, a tvOS app)
- **Latest**: Now Spinning on the TV — look through a night's photos with the remote, and pick what to play from the shelf

---

## Recently Completed

### ✅ Now Spinning on the TV: Photos, the Shelf & What to Play (v7.1.0)

**Status**: Released 2026-12-26 — #838–#842, #844
**Spec**: [global-now-spinning-spec.md](specs/implemented/global-now-spinning/global-now-spinning-spec.md)

Look through a night's photos with the remote and open one full screen, with the act, the venue, the date and where the song came in the set. When nothing plays, the TV offers three records to play and a shelf to browse A to Z. Each play is matched to a record in the owner's Discogs collection, and a record that isn't there can be added from the remote.

---

### ✅ Now Spinning (v7.0.0)

**Status**: Released 2026-11-27 — epic #687, #688–#730
**Spec**: [global-now-spinning-spec.md](specs/implemented/global-now-spinning/global-now-spinning-spec.md) · Operations: [NOW_SPINNING_OPERATIONS.md](NOW_SPINNING_OPERATIONS.md)

When a record plays on the living-room turntable, the TV shows the song, its album, and the nights it was heard live, with photos from those nights. A Raspberry Pi on the receiver's Zone 2 line output recognises the song (Shazam, fingerprint only); a Worker with a Durable Object runs the archive lookup and holds only the current state; the Morperhaus Now Spinning tvOS app shows it, brought forward by the Pi when a record starts. The Apple TV comes first: after records the listener puts the receiver back on the Apple TV input. Since 2026-12-13 the Worker also keeps a private play log for an annual recap ([spec](specs/implemented/global-now-spinning-recap.md)).

**Follow-ups (v7.0.x)**: the remaining equipment checks and the operator dashboard's listener line ([#697](https://github.com/mmorper/concerts/issues/697)).

---

### ✅ Ask the Archive — Search-First Redesign, Media Viewer & Shareable Answers (v6.3.0)

**Status**: Released 2026-11-02 — #628–#668
**Specs**: [global-ask-media.md](specs/future/global-ask-media.md) (Phase 4 remains), [global-ask-shareable-answers.md](specs/future/global-ask-shareable-answers.md) (Phase 4 remains)

Ask opens as a search box with matches as you type; answers lead with a picture and a Playfair line, with a layout per answer kind. Photos and clips play inside Ask, the whole night in a strip. Follow-up chips under each answer. Any answer can be shared: a signed snapshot reopens it word for word, and its link previews as its subject, phones included. One share icon everywhere, with the share sheet on phones and iPads.

---

### ✅ Photos & Clips in the Gatefold (v6.3.0)

**Status**: Released 2026-11-02 — #602–#618
**Spec**: [global-media-workflow.md](specs/future/global-media-workflow.md)

A night's photos slide out of the gatefold like its setlist: full bleed, with card credits, share links and hosted video. Each act sees its own frames and the room. Every still and clip has a share image, and show pages tell search engines what media they hold.

---

### ✅ Media in Ask the Archive Answers (v6.2.0)

**Status**: Released 2026-10-31 — [#593](https://github.com/mmorper/concerts/pull/593)
**Spec**: [ask-media-enrichment/SPEC.md](specs/implemented/ask-media-enrichment/SPEC.md)

Ask's answer cards carry the archive's media: my photographs (framed on each still's hand-drawn crop, attributed per act and per night), Cover Art Archive sleeves, Deezer portraits and venue photos, each falling through personal → sourced → derived at selection time and at load time. Six new card kinds — album, discography, night, era, shape, songs — built from the same resolvers as the prose; artist choice chips carry faces; a photo viewer for every photo.

---

### ✅ Setlist Song → Album Attribution (v6.0.0)

**Status**: Released 2026-08-10 — #276/#282/#277
**Spec**: [global-setlist-album-attribution.md](specs/future/global-setlist-album-attribution.md)

1,716 of 1,912 setlist songs matched to the studio album they came from (89.7%), across three tiers. Ships `song-albums.json`, the `road-tested` and `most-witnessed-album` detectors, and album annotations on `get_concert_setlist`. Ask the Archive gained `get_album_info` on top of it (#317).

---

### ✅ Discography Trajectory (v5.4.0)

**Status**: Released 2026-08-07 — [#278](https://github.com/mmorper/concerts/pull/278), epic [#266](https://github.com/mmorper/concerts/issues/266)
**Spec**: [global-discography-trajectory.md](specs/future/global-discography-trajectory.md) (v1.3)

Joins 11,359 releases against 40 years of attendance. For every show: the record being toured, how new it was, and what was still to come. Ships `album-eras.json`, the `get_career_position` MCP tool, the `album-trajectory` detector, and an executable voice checklist.

**Supersedes** #5. **Unblocks** `discography-crossref` (#68), enabled in v5.5.

---

### ✅ Setlist Deep Linking (v5.1.0)

**Epic**: #195 · **Spec**: [setlist-deep-linking.md](specs/implemented/setlist-deep-linking.md) · **Contract**: [DEEP_LINKING.md](../DEEP_LINKING.md) v1.2

Adds the `show` URL parameter — `/?scene=artists&artist={slug}&show={YYYY-MM-DD}` — so a single
night's setlist can be shared. Purely additive: every link shared before this resolves unchanged,
and an unresolvable date degrades to the artist gatefold at every layer.

Six surfaces, all gated on setlist availability (118 of 184 concerts):

- **Gatefold** (#196) — share affordance in the setlist panel, three-stage restore, phone + desktop
- **MCP server** (#200) — `get_concert_setlist`, `surprise_me` and `on_this_day` link the night
- **Ask exhibits, facts, llm.txt** (#197)
- **SEO** (#193) — per-show sitemap URLs and `injectShowMeta` for show-specific unfurls
- **Liner notes** (#198) — `DeepLink` union widened; producers can link a specific night

`test/fixtures/deep-link-urls.json` is now the machine-readable contract every emitting surface
asserts against, replacing a comment that had already allowed one documented URL shape to drift.

### ✅ Operator Dashboard (v5.0.x)

**Epic**: #159 · Phases 0–6 — traffic, MCP/Ask usage, spend, archive health, topics & gaps.
Internal operator tool at /dashboard, fenced by Cloudflare Access. See
[DASHBOARD_OPERATIONS.md](../DASHBOARD_OPERATIONS.md).

### ✅ Test & CI Infrastructure (v5.1.0)

**Issue**: #116

- Root quality gate (`.github/workflows/ci.yml`) — typecheck, tests, build, and a clean-tree
  assertion, ~2m30s. The Workers keep their own path-filtered gates.
- Repaired three pipeline/SEO suites that had been failing silently while overwriting tracked
  files on every run (#207), and stopped the root config collecting Worker tests it cannot
  parse (#206).
- De-flaked three enrich-* suites racing over a shared temp directory.
- Consolidated four hand-rolled share implementations into one hook (#204).

### ✅ Ask the Archive (v5.0.0)

**Epic**: #138 — in-app conversational client, ⌘K spotlight, MCP connector at /about-mcp.

### ✅ Cascade Progressive Disclosure — How It Works (v4.6.0)

**Status**: Completed
**Spec**: [how-it-works.md](specs/implemented/how-it-works.md)

Interactive animated cascade showing how three raw data points become a richly enriched concert archive. Seven tiers pour top to bottom, each tier revealing a different enrichment layer — geographic, artist identity, audio, and performance data — with slot-machine counters and a post-build glow.

---

### ✅ Deep Cuts — Liner Notes in Gatefold + Mobile (v4.5.0–v4.5.1)

**Status**: Completed

Liner Notes tab in artist gatefold, year deep links (`/?scene=timeline&year=YYYY`), mobile bottom nav bar, unified toast for liner notes + changelog notifications, and mobile layout polish.

---

### ✅ Liner Notes (v4.4.0)

**Status**: Completed

Agentic AI-written weekly stories from the archive. Blog feed at /liner-notes with category chips and tag filters, individual post permalinks, /whats-playing changelog page, RSS feed, Cloudflare Worker for dynamic OG tag injection.

---

### ✅ Audio Preview Player — iTunes (v4.0.0–v4.3.2)

**Status**: Completed

30-second iTunes previews for 256 artists (100% coverage). Dropped Deezer (15-min CDN token TTL incompatible with static pipeline). Auto-enrichment on every `build-data` run. Upcoming concert badges on Timeline and Artist profiles.

---

### ✅ About Page (v4.x)

**Status**: Completed
**Spec**: [global-about-page.md](specs/implemented/global-about-page.md)

Static /about page surfacing creator identity and project backstory for SEO authority signals.

---

### ✅ SEO Tool v2 - Integrated Analytics & Backlink Support (v4.2.0)

**Status**: Completed
**Spec**: [global-seo-tool-v2.md](specs/implemented/global-seo-tool-v2.md)

Comprehensive SEO intelligence with Google Search Console integration, GA4 integration, and correlation insights engine.

---

### ✅ Artist Imagery Enrichment - Deezer Fallback (v3.9.0)

**Status**: Completed
**Spec**: [global-deezer-artist-imagery.md](specs/implemented/global-deezer-artist-imagery.md)

Enhanced enrichment pipeline with Deezer API as third fallback source, achieving 100% artist imagery coverage for headliners and openers.

---

### ✅ Artist Discography Data Pipeline (v3.5.0)

**Status**: Completed (UI integration planned — see Medium-Term)
**Spec**: [artists-discography.md](specs/future/artists-discography.md)

MusicBrainz API enrichment for 15,000+ albums across all artists. Data available in `discography.json`.

---

### ✅ Venue Cross-Scene Navigation (v3.3.0)

**Status**: Completed
**Spec**: [venues-deep-linking.md](specs/implemented/venues-deep-linking.md)

Clickable venue names in Artist gatefold and phone modal; venue+artist combined deep linking focuses both nodes in force-directed graph.

---

### ✅ Interactive Timeline Exploration & Genre Journey (v3.0.0)

**Status**: Completed

Click-to-filter year cards, animated genre treemap with timeline slider, mobile-optimized touch interactions.

---

## Short-Term Roadmap

### Social Syndication — Liner Notes & On This Day (v6.5.0)

**Status**: In Progress — Bluesky and Mastodon live since v6.1.0; Instagram live since 2026-12-06
**Spec**: [global-social-syndication.md](specs/future/global-social-syndication.md)
**Decisions**: [Phase 0 — Decisions](specs/future/mocks-social-syndication/DECISIONS.md)

Carries liner notes off the site and onto Bluesky, Mastodon, Instagram and X under a dedicated archive identity, and adds **On This Day** as a second stream — 143 of 366 calendar days have a show, so ~2.8 posts a week that are always genuine rather than a manufactured daily cadence. Opens with a creative investigation phase: the payload schema depends on what a post turns out to look like per channel, so nothing is frozen until the mocks decide it.

**Depends on**: Nothing blocking. Gives #89's video pilot a destination at media level L3.

**Shipped so far**: Bluesky and Mastodon streams (see [SYNDICATION.md](SYNDICATION.md)).
Phase 0 creative investigation is closed — eleven decisions recorded, including the
per-channel media matrix, measured text budgets, the imagery rubric and the provenance
disclosure rule. Instagram is live since 2026-12-06 with a single 4:5 card (carousels wait on #366); X is unbuilt; L3 video
is gated on #89.
### How It Works — Interactive Thumbnails (#88)

**Status**: Planned
**Issue**: [#88](https://github.com/mmorper/concerts/issues/88)

Make the T2 (venue photo), T3 (artist photo), and T4 (album art) thumbnails in the cascade interactive — clickable within the cascade rather than purely cosmetic.

---

### Genre Coverage for Opener Artists (#69)

**Status**: Planned
**Issue**: [#69](https://github.com/mmorper/concerts/issues/69)

Opener artist genre coverage is 62% vs 93% for headliners. Root cause: opener artists are present in `artists-metadata.json` but not enriched at the same level. Affects `genre-outlier` detector and any future genre-based analysis.

---

### UX Polish

**Status**: In Progress
**Related Specs**:

- [mobile-optimization.md](specs/implemented/mobile-optimization.md)
- [map-popup-z-index.md](specs/future/map-popup-z-index.md)
- [map-renamed-venue-badges.md](specs/future/map-renamed-venue-badges.md)

**Remaining Improvements**:

- Display renamed venues with ♻️ badge and new name on map popups (#8)
- Improved button states and loading indicators
- Better keyboard navigation support

---

## Medium-Term Roadmap

### Deferred Liner Notes Generators (#68)

**Status**: Planned
**Issue**: [#68](https://github.com/mmorper/concerts/issues/68)

Four pattern detectors scoped but deferred during v4.4.x: `genreOutlier` (statistical genre anomalies), `doubleHeader` (same-venue multi-artist nights), `discographyCrossref` (albums released around concert dates), `temporalPattern` (multi-decade return patterns). Some require improved genre data (#69) first.

`discographyCrossref` is **no longer blocked** — its stated dependency (structured album release dates) shipped in v3.5.0 as `discography.json`. It is scoped for delivery in [Discography Trajectory](specs/future/global-discography-trajectory.md); `genreOutlier` has since shipped.

---

### Audio Preview in Setlist Items (#22)

**Status**: Planned
**Issue**: [#22](https://github.com/mmorper/concerts/issues/22)

Clickable song previews directly in the setlist panel. Users open a concert setlist, click a song, and hear the iTunes preview inline — without switching to the artist gatefold.

---

### Artist Discography UI Panel (#5)

**Status**: Superseded — see [Discography Trajectory](specs/future/global-discography-trajectory.md)
**Spec**: [artists-discography.md](specs/future/artists-discography.md)

Visual discography panel in Artist Scene gatefold showing album covers and release timeline. Data already available in `discography.json` (15k+ albums).

**Why superseded**: a cover grid renders the catalogue, not the join — the same discography anyone can find elsewhere. The surface this data argues for is an album-era timeline (releases as a spine, concerts as marks along it), which reads at archive scale rather than per-artist. Retained here for the layout notes; revisit after Discography Trajectory ships.

**Key Features**:

- Grid layout of album covers (4-5 columns), chronological ordering (newest first)
- Album type filtering (studio, live, EP, compilations)
- Hover to show album title + year

---

### Analytics Suite (#37–#41)

**Status**: Planned
**Issues**: [#37](https://github.com/mmorper/concerts/issues/37), [#38](https://github.com/mmorper/concerts/issues/38), [#39](https://github.com/mmorper/concerts/issues/39), [#40](https://github.com/mmorper/concerts/issues/40), [#41](https://github.com/mmorper/concerts/issues/41)

GA4 Explore reports across five suites: scene navigation & engagement, artist content analysis, setlist & venue exploration, user behavior & device optimization, temporal patterns & retention.

---

### Venue Name Change Detection & CLI Management (#7)

**Status**: Planned
**Spec**: [global-venue-name-change-detection.md](specs/future/global-venue-name-change-detection.md)

Automatically detect when venue names change during enrichment; `npm run venue-review` CLI for guided review workflow.

---

### Validation Architecture Refactor (#14)

**Status**: Planned
**Issue**: [#14](https://github.com/mmorper/concerts/issues/14)

Centralize validation logic currently scattered across scripts; improve error messages and recovery paths.

---

### Spotify Integration

**Status**: Not Planned (Replaced by iTunes implementation in v4.0.0)

Original vision was blocked by Spotify API not accepting new projects. iTunes/Apple Music provides equivalent capability with no auth requirements and stable CDN URLs.

---

## Documentation & Processes

### Release Management (#13)

**Spec**: [global-versioned-release-deployment.md](specs/future/global-versioned-release-deployment.md)

CI/CD pipeline with automated versioning and deployment to Cloudflare Pages.

---

### Data Pipeline Automation

**Spec**: [data-refresh-pipeline-orchestration.md](specs/future/data-refresh-pipeline-orchestration.md)

Scheduled data refresh workflows with validation and rollback capabilities.

---

### Visual Testing (#10)

**Spec**: [global-visual-testing-suite.md](specs/future/global-visual-testing-suite.md)

Automated visual regression testing for UI components across scenes.

---

## Navigation & Cross-References

- [Changelog](../src/data/changelog.json) - Release history with highlights
- [GitHub Releases](https://github.com/mmorper/concerts/releases) - Versioned releases with notes
- [Future Specs](specs/future/) - Detailed implementation plans
- [Implemented Specs](specs/implemented/) - Completed features with retrospectives
- [Deep Linking Guide](DEEP_LINKING.md) - URL parameters and navigation patterns

---

## How to Use This Roadmap

- **Specs marked "Planned"**: Ready for implementation, detailed spec available
- **Specs marked "In Progress"**: Active development, may be partially implemented
- **Short-term items**: Target for next 1-2 releases
- **Medium-term items**: Target for next 2-4 releases

For detailed implementation plans, see individual spec files linked above.
