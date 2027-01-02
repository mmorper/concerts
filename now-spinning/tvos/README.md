# Morperhaus Now Spinning — the tvOS app

The TV's display for Now Spinning. It shows what the Worker sends, laid out exactly as the web
page at `/now-spinning` does, and writes nothing about the music itself. Spec:
`docs/specs/implemented/global-now-spinning/global-now-spinning-spec.md` §On the TV. Installing it is
issue #701.

## Build and run (on the Mac)

```bash
brew install xcodegen                      # once
cd now-spinning/tvos
cp Secrets.example.xcconfig Secrets.xcconfig   # once: the display token and your team ID
xcodegen                                   # writes NowSpinning.xcodeproj (gitignored)
open NowSpinning.xcodeproj
```

In Xcode, choose the Apple TV as the run destination and press Run. Run `xcodegen` again after
pulling changes to `project.yml` or adding files. Never edit the generated project.

Without `Secrets.xcconfig`, or with a token the Worker refuses, the app shows the idle screen and
nothing else. The token is the Worker's `NOW_SPINNING_DISPLAY_TOKEN` (`docs/SECRETS.md`). A second one,
`NOW_SPINNING_SHELF_TOKEN`, lets the remote add records to the collection; without it the app never
offers to.

## The remote: choosing a record

While nothing plays, once the Worker has sent the owner's records
(`docs/specs/implemented/global-now-spinning-recap.md`, "What should we play?"):

| Where | The remote |
|---|---|
| The tabs | Pick a record, All records and Recaps, along the top. Up from a page leads to its tab, left and right change the page, and Down goes into it |
| Pick a record: "What should we play?" | Three records, then "Show three more". Select a record for a closer look |
| All records | Left and right along the shelf; the record with focus turns to face you. Up for the letters, Down to go back to the shelf |
| Search | The magnifying glass before A, or Up from any letter; Up again is the tabs. Type or dictate an artist, an album or a song, then select a record to open the shelf at it |
| Menu | One step back |

A record starting closes all of it.

While a record plays, Up from the song opens All records, without the tabs and with the song in a line below it. It
stays open from song to song, and when the record ends, until the next record starts. Menu goes back to the song; so do two minutes
without a press.

## The remote: the night's photos

While a song with photos plays, the thumbnails along the bottom turn by themselves until he picks
them up:

| Where | The remote |
|---|---|
| The song | Up opens his records (above). Left, right or Down (or Select, with no "Add to collection" showing) picks up the photo that's showing |
| The thumbnails | Left and right along them, three at a time. Select shows one whole. Up or Menu goes back to the song, and Up again opens the records |
| One photo | Left and right for the others. Menu goes back to the thumbnails |

Without a press the thumbnails settle after 15 seconds, and a photo after two minutes. The next song
closes them, unless the photo goes with that song too.

## The remote: monthly recaps

In the Recaps tab, once the Worker lists any recaps
(`docs/specs/implemented/global-now-spinning-recap.md` §Phase 4):

| Button | Does |
|---|---|
| Play/Pause, in any tab | Plays the newest recap |
| The Recaps tab, with a dot while the newest is unwatched | The newest recap, with its Watch button, then a row per year and a tile per month. Menu goes back to Pick a record |
| In the player, swipe down | The Episodes tab, to jump to another month. Near the end, Next offers one |

With no records at all there are no tabs: the idle screen says a new recap is ready, and Up opens the recaps.

A song being identified stops a recap at once; its place is kept. How far each month was watched
is kept on the Apple TV only.

## The Apple TV's home screen

While the app has focus in the home screen's top row, the newest recap and three records to play
show above the apps (`TopShelf/`, an extension that asks the Worker itself). Selecting the recap
plays it, unless a record is playing. Selecting a record opens the app on it, and Back then leads to
"What should we play?" with that record first. The three are drawn anew for the home screen, so the
app's others differ. The covers have no expiry date, which would show as "1 hour Left". tvOS asks for
the row again every few minutes, and whenever the icon gets focus (seen in the Simulator), so only
after a long sleep could one older than Discogs' six hours show, until the new list arrives.
Only the top row shows this; elsewhere on the home screen it's just the icon.

## The remote: adding a record

When the songs come from a record that isn't in the owner's Discogs collection, the Worker guesses
which it is, and the record screen shows one button, "Add to collection", beside "New record? Looks like …"
(`docs/specs/implemented/global-now-spinning-recap.md`, "Add to the shelf").

| Button | Does |
|---|---|
| Select, with that button showing | Opens the guess: Add it, Not quite (other records, or one question about the version), Not now |
| Menu | One step back |

Once the record is over, the app asks by itself, once: Add it, Not now (until it plays again), Not quite.

While a record plays, two minutes without a press brings its screen back.

`NowSpinningUITests` drives these screens with the remote in the Simulator. To look at one yourself,
launch with `-demo new-record`, `-demo seen-cover` (photos), `-demo new-record-photos`, `-demo idle-waiting` or `-demo idle` (Debug builds only; `-back <state>` is what plays when the app returns to the front); nothing is sent anywhere.
`-recaps 2027-06` has the months up to then (or `none`), `-watched YES` has the newest watched, and `-records none` leaves out the records.

## Previews

`NowSpinning/Preview/Previews.swift` has one preview per state in
`test/fixtures/now-spinning-states.json`. Open it with the canvas showing (⌥⌘↩) and compare each
with its screenshot in `docs/specs/implemented/global-now-spinning/screens/`. Photos and album art
load from the site, so the Mac needs a network connection.

## What's where

| Path | What |
|---|---|
| `project.yml` | The project, for XcodeGen |
| `Config.xcconfig` | Build settings; includes `Secrets.xcconfig` when it exists |
| `NowSpinning/Model/Contract.swift` | The state contract, decoded forgivingly: an unknown `kind` is idle, an unknown `screen` is the song only |
| `NowSpinning/Model/Display.swift` | What's on screen: mirroring each new record, the gap fade, keeping the Apple TV awake |
| `NowSpinning/Model/Recaps.swift` | The recap list (hourly, display token) and how far each was watched |
| `NowSpinning/Model/ShelfDesk.swift`, `Views/AddToShelf.swift` | Adding a record: where he is in the questions and what is sent, and the screens |
| `NowSpinning/Model/PhotoBrowser.swift`, `Views/PhotoViews.swift` | The night's photos: where he is among them, and the thumbnails and the whole photo |
| `NowSpinning/Model/RecordLibrary.swift`, `Views/RestingView.swift` | The owner's records (hourly, display token) and where he is among them, the tabs, and the screens while nothing plays. The shelf opens over a song too |
| `NowSpinning/Model/RecordSearch.swift`, `Views/SearchView.swift` | Finding a record by artist, title or song, and Apple's search screen for it |
| `NowSpinning/Views/RecapsPage.swift`, `RecapPlayer.swift` | The recaps' page, whose picture is a frame from 93% of the way through the newest recap, and Apple's player with its Episodes tab and Next action |
| `TopShelf/ContentProvider.swift`, `NowSpinning/Model/HomeLink.swift` | What the home screen shows, and the links its pictures open |
| `NowSpinning/Model/Room.swift` | The WebSocket with its heartbeat (ping every 30 s), polling every 10 s while it's down |
| `NowSpinning/Model/Config.swift` | The Worker's address and the tokens |
| `NowSpinning/Views/` | The 1920×1080 stage, ported from the web page's CSS |
| `NowSpinning/Views/GlowMask.swift` | The glows' shape as a dithered image. A plain gradient that faint, over the dark stage, shows rings on the TV |
| `NowSpinning/Resources/Fonts/` | Playfair Display and Source Sans 3, with their Open Font License files |
| `NowSpinning/Resources/Assets.xcassets` | The app icon. Generated: `npm run generate:brand -- --tvos` |

CI builds the app and runs its UI tests on the tvOS Simulator on every change (`.github/workflows/now-spinning-tvos-ci.yml`).
