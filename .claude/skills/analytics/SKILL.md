# Analytics Skill

**Purpose:** Ensure Google Analytics 4 event tracking is implemented for all user interactions and new features.

**When to use:**
- Adding new scenes or scene interactions
- Creating new UI components with user actions
- Implementing search, filters, or navigation
- Adding external links
- Building new features that involve user engagement

---

## Quick Reference

### Analytics Service Import

```typescript
import { analytics } from '@/services/analytics'
```

### Virtual Pageview Tracking (SPA)

Track scene changes and deep link navigation as virtual pageviews:

```typescript
import { buildPagePath, buildPageTitle } from '@/utils/pageTracking'

// Track scene change
const pagePath = buildPagePath(sceneNumber, { artist, venue })
const pageTitle = buildPageTitle(sceneNumber, { artist, venue })
analytics.trackPageView(pagePath, pageTitle)
```

**Automatic Tracking:**
- Scene changes via scroll → Virtual pageview with current scene
- Deep link access → Virtual pageview with scene + entity params
- Navigation clicks → Pageview when scene actually changes

**Note:** Virtual pageviews complement (not replace) scene_view events. Both are tracked for comprehensive analytics.

### Basic Event Tracking Pattern

```typescript
// In event handler
const handleClick = () => {
  // Existing functionality...

  // Add tracking call
  analytics.trackEvent('event_name', {
    param_name: value,
    another_param: anotherValue,
  })
}
```

### Event Naming Convention

- **Format:** `snake_case`
- **Pattern:** `{category}_{action}` (e.g., `venue_node_clicked`)
- **Verbs:** Past tense (clicked, viewed, changed, opened)
- **Length:** Under 40 characters

### Event Categories by Scene

| Scene | Prefix | Examples |
|-------|--------|----------|
| Global | `scene_*` | `scene_view`, `scene_nav_clicked` |
| Timeline (1) | `timeline_*` | `timeline_year_selected`, `timeline_card_clicked` |
| Venues (2) | `venue_*` | `venue_node_clicked`, `venue_expanded` |
| Map (3) | `map_*` | `map_region_changed`, `map_marker_clicked` |
| Genres (4) | `genre_*` | `genre_timeline_changed`, `genre_tile_clicked` |
| Artists (5) | `artist_*` | `artist_card_opened`, `artist_search_performed` |
| External | `external_*` | `external_link_clicked` |

---

## When to Add Tracking

### Always Track These Interactions

1. **User clicks** — Buttons, links, cards, tiles, markers, nodes
2. **State changes** — View modes, filters, sorts, tab switches
3. **Navigation** — Scene changes, deep links, cross-scene jumps
4. **Search/input** — Search queries, form submissions
5. **External actions** — Opening Spotify, Ticketmaster, setlist.fm
6. **Content views** — Modals, panels, gatefolds opening

### Don't Track These

- Hover states (too noisy)
- Scroll events within a scene (scene_view is enough)
- Typing in progress (only track final search submission)
- Automatic/passive events (e.g., timer-based animations)

---

## Implementation Patterns

### Pattern 1: Simple Click Event

```typescript
const handleButtonClick = () => {
  haptics.light() // Existing feedback
  setActiveView('newView') // Existing state update

  // Add tracking
  analytics.trackEvent('view_mode_changed', {
    new_mode: 'newView',
  })
}
```

### Pattern 2: Event with Context Parameters

```typescript
const handleArtistClick = (artist: Artist) => {
  // Existing logic...

  analytics.trackEvent('artist_card_opened', {
    artist_name: artist.name,
    device_type: window.innerWidth < 768 ? 'phone' : 'desktop',
    times_seen: artist.timesSeen,
  })
}
```

### Pattern 3: Navigation Event

```typescript
const handleSceneChange = (newScene: number) => {
  scrollToScene(newScene)

  analytics.trackEvent('scene_nav_clicked', {
    from_scene: currentScene,
    to_scene: newScene,
  })
}
```

### Pattern 4: Search/Input Event

```typescript
const handleSearchSubmit = (query: string, results: Artist[]) => {
  // Process search...

  analytics.trackEvent('artist_search_performed', {
    search_term: query,
    results_found: results.length,
    selected_artist: results[0]?.name || 'none',
  })
}
```

### Pattern 5: External Link Click

```typescript
const handleExternalLink = (url: string, linkType: string) => {
  analytics.trackEvent('external_link_clicked', {
    link_type: linkType, // 'spotify', 'ticketmaster', 'setlist'
    artist_name: currentArtist.name,
  })

  window.open(url, '_blank')
}
```

### Pattern 6: D3 Interaction (Force Graph, Map, Treemap)

```typescript
// Inside D3 selection chain
.on('click', (event, d) => {
  haptics.light()

  // Track before state changes
  analytics.trackEvent('venue_node_clicked', {
    venue_name: d.id.split('|')[0],
    node_type: d.type,
    concert_count: d.concerts?.length || 0,
  })

  // Apply focus/zoom...
})
```

---

## Parameter Best Practices

### Good Parameter Names

Use descriptive, consistent names:

```typescript
✅ artist_name, venue_name, scene_name
✅ concert_count, event_count, results_found
✅ device_type, view_mode, sort_order
✅ from_scene, to_scene
```

### Avoid These

```typescript
❌ name (ambiguous - name of what?)
❌ count (count of what?)
❌ type (type of what?)
❌ value (vague)
```

### Parameter Value Types

- **Strings:** Names, IDs, modes (lowercase, no spaces)
- **Numbers:** Counts, indices, years
- **Booleans:** Flags (e.g., `has_artist_filter: true`)

### Common Parameters

Reuse these standardized parameter names:

| Parameter | Type | Usage |
|-----------|------|-------|
| `artist_name` | string | Any artist reference |
| `venue_name` | string | Any venue reference |
| `scene_name` | string | timeline, venues, map, genres, artists |
| `scene_number` | number | 1-5 |
| `concert_count` | number | Number of concerts in filtered set |
| `device_type` | string | 'phone' or 'desktop' |
| `year` | number | Concert year selected |
| `search_term` | string | User's search query |
| `results_found` | number | Number of search results |

---

## New Scene Checklist

When creating a new scene or major feature:

### Step 1: Identify Trackable Interactions

List all user actions:
- [ ] What can users click?
- [ ] What modes/views can they toggle?
- [ ] What filters can they apply?
- [ ] What navigation paths exist?
- [ ] Are there external links?

### Step 2: Name Your Events

Follow naming convention:
- Prefix: `{scene_name}_*` or `{category}_*`
- Action: Past tense verb
- Example: `new_scene_filter_applied`

### Step 3: Define Parameters

For each event, what context is useful?
- Entity names (artist, venue)
- Counts (results, concerts)
- Modes/states (view, filter)
- Device context (phone vs desktop)

### Step 4: Implement Tracking Calls

Add `analytics.trackEvent()` calls in event handlers.

### Step 5: Test Locally

```bash
npm run dev
```

Open console, interact with feature, verify logs:
```
[Analytics] Service initialized { enabled: false, measurementId: 'not set' }
[Analytics] your_event_name { param_name: 'value' }
```

### Step 6: Update GA4 Configuration (Post-Deploy)

After events are live:
1. Create custom dimensions for new parameters (GA4 Admin → Custom definitions)
2. Mark key events if applicable (GA4 Admin → Events)
3. Update explorations/reports to include new events

---

## Existing Events Reference

See complete list in: `docs/specs/implemented/global-analytics-tracking.md` (lines 1456-1487)

### Global Events

- `scene_view` — User navigates to a scene
- `scene_nav_clicked` — User clicks scene dot navigation
- `deep_link_accessed` — User arrives via URL parameter
- `site_menu_opened` — The desktop rail's "more" mark (•••) opened its menu: `from_scene`
- `liner_notes_nav_clicked`, `how_it_works_nav_clicked`, `whats_playing_nav_clicked`,
  `about_nav_clicked` — A link to that page from the home page: `from_scene`, and `surface: 'menu'`
  when it came from the rail's menu (the phone bar sends no `surface`)
- `liner_note_source_clicked` — A link in the "Sources" row under a Liner Note: `slug`, `host`
- `page_nav_clicked` — A link in the secondary pages' header (`PageNav`): `destination`
  (`liner-notes`, `how-it-works`, `whats-playing`, `about`), `current`. Its Ask link sends
  `ask_archive_nav_clicked` with `surface: 'pagenav'` instead
- `page_not_found` — The catch-all route rendered (`NotFoundPage`): `page_path` (the path asked
  for) and `referrer` (`'(none)'` for a direct visit), each cut to GA4's 100-character limit.
  Most of it is crawlers trying made-up paths, so in reports, exclude sessions that contain it
  to drop that traffic. A real `referrer` on it points to a dead link worth redirecting

### Scene-Specific Events

**Media (Photos panel, Scene 5, and Ask's media viewer):**
- `photos_button_clicked` — The Photos button on a concert row
- `media_viewed` — Every frame shown, however it was reached: `photo`, `media_kind` (photo, video),
  `view_source` (button, deep_link, paging), `surface` (`gatefold`, `ask`). In Ask, `artist_name`
  is the act in the frame (the headliner for the room), since Ask shows the whole night
- `clip_played` — First play of a clip per view. A pause and a resume are one play. Has `surface`
- `clip_completed` — A clip reached its end. Has `surface`
- `artist_photo_opened` — A still opened in the full-size viewer
- `photo_link_shared` — A frame's link was copied or shared. Ask's viewer adds `surface: ask`

The four `surface` events come from one hook, `src/hooks/useMediaReel.ts`, so the gatefold and Ask
count a view the same way. `surface` needs registering as a GA4 custom dimension (#617).

GA's enhanced measurement only sees YouTube embeds, so a hosted `<video>` reports nothing unless it
fires these itself.

**Ask the Archive (Scene 6):**
- `ask_search_match_clicked` — A match in the type-ahead list: `result_kind` (band, venue, year,
  clip, song), `position`, `search_term`. A match costs no model call, so `ask_question_sent` never
  sees it. A band, venue, year or song match opens its card in Ask, which fires `ask_exhibit_shown`
  (`kind`: artist, venue, list, song). A clip match opens Ask's media viewer
- `ask_deeplink_clicked` with `kind: media_viewer` — "The whole night" in Ask's media viewer, which
  leaves for the gatefold. Opening a photo or clip from a card no longer leaves Ask: it fires
  `ask_photo_opened` or `ask_deeplink_clicked` as before, then `media_viewed` with `surface: ask`
- `ask_opened` — `surface` (`kbd`, `scene`, `prompt`, `shared`, `return`, `rail`, `how_it_works`). `how_it_works`
  is an "Ask it for real" button in "Facts you can ask about", which opens Ask with that question. `return` is "Back to
  Ask", or the browser's Back to the page Ask was left from. `rail` is the magnifying glass at the top
  of the desktop scene rail
- `ask_closed` — `reason` (`dismiss`, `promote`, `leave`), `turn_count`. `leave` means a link in an
  answer took the visitor elsewhere and the conversation was kept for "Back to Ask"
- `ask_suggested_prompt_clicked` — An idea or a follow-up that asks for the visitor: `prompt`,
  `position`, `source` (`crate`, `chip`). A crate idea adds `idea_kind` and `surface` (`scene`, or
  `overlay` for the ⌘K empty state), and a follow-up chip adds `exhibit_kind`, the card it sat
  under. The question then fires `ask_question_sent` as usual. `source: banner` is historical: the
  ⌘K overlay showed one banner before it showed the crate
- `ask_crate_paged` — An arrow on the crate: `direction` (`next`, `previous`), `surface`
- `ask_answer_shared` — The Share button under an answer: `exhibit_kind`, `link_kind` (`answer`,
  `song`), and from `useShareLink` `method` (`share_sheet`, `clipboard`) and `succeeded`. `method:
  none, succeeded: false` means the Worker wouldn't store the answer
- `ask_shared_answer_opened` — A shared link opened its answer: `exhibit_kind`, `link_kind`
- `ask_shared_answer_missing` — A shared link that couldn't open: `link_kind`. The overlay says so
  instead of showing a blank card

**How It Works (`/how-it-works` and its chapters):**
- `how_it_works_chapter_clicked` — A chapter card or "All chapters": `chapter` (a chapter id from
  `src/components/how-it-works/chapters.ts`, `index`, or `about-mcp`), `surface` (`index`, `about`
  for the About page's cards, or `footer:<chapter>` for the "More from How It Works" footer)
- `how_it_works_hood_opened` — An "Under the hood" panel opened: `chapter`, `section`
- `how_it_works_diagram_played` — A diagram's play button: `chapter`, `diagram` (`round-trip`,
  `fingerprint`, `memory`, `heartbeat`, `journey`); the two journey diagrams (`round-trip`, `journey`)
  and the heartbeat add `mode`
- `how_it_works_diagram_mode_changed` — The Simple / Under the hood toggle: `chapter`, `diagram`, `mode`
- `how_it_works_diagram_step` — A Fingerprint step chosen by hand: `chapter`, `diagram`, `step` (1–4)
- `how_it_works_example_selected` — An example picked in a chapter: `chapter`, `example`, `surface`.
  Surfaces: `chip` (the Honesty Ladder's records, or the concerts in "A row in a spreadsheet"), `hint`
  (the ladder's "Now try …" line), `map`, `sound`, `setlist` (those steps' pickers), `lands` (a
  concert chosen in "Where it all lands") and `ask` (an "Ask it for real" button; `example` is the
  question's id: `opener`, `times-seen`, `most-seen`)
- `how_it_works_film_played`, `how_it_works_film_completed` — The film at the top of a chapter: first play,
  and each time it reaches the end. `chapter`
- `how_it_works_film_text_opened` — "Read what happens in the video" opened: `chapter`
- `how_it_works_preview_played` — A song preview played in "The sound": `chapter`, `artist`, `track`
- `how_it_works_deep_link_clicked` — An "Open →" link in "Where it all lands": `chapter`, `panel`

`chapter`, `section`, `diagram`, `mode`, `step`, `example`, `artist`, `track`, `panel`,
`destination` and `current` need registering as GA4 custom dimensions after deploy (Step 6).

**Timeline (Scene 1):**
- `timeline_year_selected`
- `timeline_card_clicked`
- `timeline_artist_navigate`

**Venues (Scene 2):**
- `venue_view_mode_changed`
- `venue_node_clicked`
- `venue_expanded`

**Map (Scene 3):**
- `map_region_changed`
- `map_marker_clicked`
- `map_activated`
- `map_explore_venue_clicked`

**Genres (Scene 4):**
- `genre_timeline_changed`
- `genre_view_toggled`
- `genre_tile_clicked`

**Artists (Scene 5):**
- `artist_sort_changed`
- `artist_search_performed`
- `artist_card_opened`
- `artist_tab_viewed`
- `venue_clicked_from_artist`
- `tour_date_viewed`
- `external_link_clicked`

---

## Development vs Production

### Development Mode

- `analytics.enabled` is `false`
- All events logged to console with `[Analytics]` prefix
- No data sent to GA4
- Use this to verify tracking is working

### Production Mode

- `analytics.enabled` is `true` (when `VITE_GA_MEASUREMENT_ID` is set)
- Events sent to GA4 silently
- Console logs disabled
- Errors caught and logged

---

## Common Mistakes to Avoid

### ❌ Don't: Track in useEffect without dependencies

```typescript
// BAD: Fires on every render
useEffect(() => {
  analytics.trackEvent('modal_opened', { artist_name })
})
```

### ✅ Do: Track in event handlers or useEffect with proper deps

```typescript
// GOOD: Fires once when modal opens
useEffect(() => {
  if (isOpen) {
    analytics.trackEvent('modal_opened', { artist_name })
  }
}, [isOpen, artist_name])

// BETTER: Track in the handler that opens the modal
const handleOpenModal = () => {
  setIsOpen(true)
  analytics.trackEvent('modal_opened', { artist_name })
}
```

### ❌ Don't: Use generic event names

```typescript
// BAD: What was clicked?
analytics.trackEvent('button_clicked')
```

### ✅ Do: Use descriptive, namespaced names

```typescript
// GOOD: Clear what happened
analytics.trackEvent('venue_filter_applied', { region: 'northeast' })
```

### ❌ Don't: Send PII or sensitive data

```typescript
// BAD: Never track email, IP, or personal info
analytics.trackEvent('user_login', { email: user.email })
```

### ✅ Do: Track anonymous behavioral data only

```typescript
// GOOD: No personal information
analytics.trackEvent('user_login', { auth_method: 'google' })
```

---

## Testing Checklist

Before marking tracking implementation complete:

- [ ] All trackEvent calls use snake_case event names
- [ ] Event names follow `{category}_{action}` pattern
- [ ] All parameters have descriptive names
- [ ] No PII or sensitive data in parameters
- [ ] Events fire in correct handlers (not in useEffect without deps)
- [ ] Console logs show events in dev mode (`npm run dev`)
- [ ] Events appear in GA4 Realtime after deployment
- [ ] Custom dimensions created in GA4 for new parameters
- [ ] Key events marked in GA4 (if applicable)

---

## Related Documentation

- **Full Implementation Spec:** `docs/specs/implemented/global-analytics-tracking.md`
- **Analytics Service:** `src/services/analytics.ts`
- **Page Tracking Utilities:** `src/utils/pageTracking.ts`
- **GA4 Setup Guide:** Follow prompts in GA4 Admin after events are live
- **Deep Linking:** `docs/DEEP_LINKING.md`

---

**Last Updated:** 2026-02-05
**Version:** v4.2.0+ (Virtual pageview tracking implemented)
