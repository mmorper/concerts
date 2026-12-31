import SwiftUI
import UIKit

/// Morperhaus Now Spinning: the record on the turntable, and what the archive knows about it.
///
/// The record screen only displays. The Pi listener identifies the song, the Worker looks it up
/// and writes every word, and this app lays the result out, exactly as the web page at
/// /now-spinning does. The remote does four things:
/// - Choosing a record (RestingView): three to pick from while nothing plays, and the whole shelf, which
///   Up opens over a song too.
/// - The monthly recaps, from there: Play/Pause plays the newest, Up raises the shelf of every month
///   (RecapShelf).
/// - Adding a record to the owner's collection (AddToShelf): Select, when the song playing comes
///   from one that isn't in it. Once that record is over, it's asked.
/// - Looking through the photos from the nights behind the song (PhotoBrowser): left and right along
///   the thumbnails, Select for the whole photo.
/// A record always wins: when one starts, all of that closes and the song is shown. What he opens while
/// it plays stays open from song to song.
@main
struct NowSpinningApp: App {
    @State private var display: Display
    @State private var room: Room
    @State private var library: RecapLibrary
    @State private var records: RecordLibrary
    @State private var desk: ShelfDesk
    @Environment(\.scenePhase) private var phase

    init() {
        #if DEBUG
        if let demo = Demo.fromLaunch {
            _display = State(initialValue: demo.display)
            _desk = State(initialValue: demo.desk)
            _room = State(initialValue: Room(base: Config.base, token: nil) { _ in })
            _library = State(initialValue: RecapLibrary(base: Config.base, token: nil))
            _records = State(initialValue: demo.records)
            return
        }
        #endif
        let display = Display()
        let desk = ShelfDesk(send: ShelfDesk.worker(base: Config.base, token: Config.shelfToken))
        _display = State(initialValue: display)
        _desk = State(initialValue: desk)
        _room = State(initialValue: Room(base: Config.base, token: Config.displayToken) { state in
            display.apply(state)
        })
        _library = State(initialValue: RecapLibrary(base: Config.base, token: Config.displayToken))
        _records = State(initialValue: RecordLibrary(base: Config.base, token: Config.displayToken))
    }

    var body: some Scene {
        WindowGroup {
            RootView(display: display, library: library, records: records, desk: desk)
                // Playing keeps the Apple TV awake; idle hands over to its screensaver (OLED care).
                .onChange(of: display.keepsScreenAwake, initial: true) { _, awake in
                    UIApplication.shared.isIdleTimerDisabled = awake
                }
                // Reconnect whenever the app comes back to the front.
                .onChange(of: phase, initial: true) { _, phase in
                    switch phase {
                    case .active:
                        room.start()
                        library.start()
                        records.start()
                    case .background:
                        room.stop()
                        library.stop()
                        records.stop()
                    default: break
                    }
                }
        }
    }
}

/// The stage, with the owner's records, the recaps and the new-record questions over it.
private struct RootView: View {
    let display: Display
    let library: RecapLibrary
    let records: RecordLibrary
    let desk: ShelfDesk
    /// The recaps' shelf is up.
    @State private var shelf = false
    @State private var playing: Recap?
    @State private var browser = PhotoBrowser()
    /// Focus on the idle stage, handed back when the shelf closes: like the shelf opening, tvOS
    /// doesn't move it there by itself.
    @FocusState private var stageFocused: Bool

    private var isIdle: Bool {
        if case .idle = display.screen { return true }
        return false
    }

    /// The offer that goes with the song on screen.
    private var nowOffer: Offer? {
        if case .track = display.screen { return desk.nowOffer(display.shelf) }
        return nil
    }
    /// The record to ask about, once nothing plays and nothing else is open.
    private var question: Offer? {
        guard isIdle, !shelf, playing == nil, !desk.isOpen, records.page == .suggestions, !records.inUse else { return nil }
        return desk.question(display.shelf)
    }
    private var showsRecords: Bool {
        isIdle ? !records.suggestions.isEmpty || records.canGoBack : records.overSong
    }
    private var nowPlaying: String? {
        guard case .track(let track) = display.screen else { return nil }
        return "\(track.title) · \(track.artist)"
    }

    /// The stage takes the remote only when there is something for it to do, so that otherwise Menu
    /// still leaves the app as before.
    private var stageListens: Bool {
        guard !shelf, !desk.isOpen, !showsRecords, browser.mode == .resting else { return false }
        return isIdle ? !library.recaps.isEmpty : nowOffer != nil || !browser.photos.isEmpty || !records.records.isEmpty
    }

    private var readyLine: String? {
        guard let newest = library.newest, !library.isWatched(newest) else { return nil }
        return "\(newest.title) recap is ready · press Play"
    }

    var body: some View {
        ZStack {
            StageView(display: display, recapReady: shelf ? nil : readyLine, newRecord: nowOffer?.line, browser: browser)
            // The stage's focus, beside it and not around it: the thumbnails in it take focus themselves,
            // and it is gone while they have it.
            if stageListens {
                Color.clear
                    .contentShape(Rectangle())
                    .ignoresSafeArea()
                    .focusable()
                    .focusEffectDisabled()
                    .focused($stageFocused)
                    .onTapGesture {
                        guard let offer = nowOffer else { return browser.wake() }
                        withAnimation(.easeOut(duration: 0.3)) { desk.open(offer, fromIdle: false) }
                    }
                    .onPlayPauseCommand(perform: playNewest)
                    .onMoveCommand { direction in
                        if isIdle {
                            if direction == .up { raiseRecaps() }
                        } else if direction == .up {
                            records.browseOverSong()
                        } else {
                            browser.wake()
                        }
                    }
            }
            if showsRecords {
                RestingView(library: records, page: records.page, nowPlaying: nowPlaying, line: restingLine, isActive: !shelf && !desk.isOpen && playing == nil && !records.isSearching, openRecaps: raiseRecaps)
                    .onPlayPauseCommand(perform: playNewest)
                    .transition(.opacity)
            }
            if shelf {
                // The idle screen steps back, so the shelf reads as a page of its own.
                Theme.night.opacity(0.8)
                    .ignoresSafeArea()
                    .transition(.opacity)
                    .zIndex(1)
                RecapShelf(library: library) { playing = $0 }
                    // The shelf gives its newest tile focus as it opens (RecapShelf).
                    .focusSection()
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .zIndex(2)
            }
            if desk.isOpen {
                AddToShelf(desk: desk, isPlaying: !isIdle)
                    .focusSection()
                    .transition(.opacity)
                    .zIndex(3)
            }
            if let note = desk.note {
                Text(note)
                    .font(Theme.sans(28))
                    .foregroundStyle(Theme.ink)
                    .padding(.horizontal, 36)
                    .padding(.vertical, 20)
                    .background(Theme.night.opacity(0.9), in: Capsule())
                    .frame(maxHeight: .infinity, alignment: .bottom)
                    .padding(.bottom, 90)
                    .transition(.opacity)
                    .zIndex(4)
            }
        }
        .animation(.easeOut(duration: 0.3), value: desk.isOpen)
        .animation(.easeOut(duration: 0.3), value: desk.note)
        .animation(.easeOut(duration: 0.6), value: showsRecords)
        .onExitCommand(perform: exit)
        .onChange(of: stageListens) { _, listens in
            guard listens else { return }
            Task {
                try? await Task.sleep(for: .milliseconds(50))
                stageFocused = true
            }
        }
        .task(id: browser.presses) {
            guard browser.mode != .resting else { return }
            try? await Task.sleep(for: browser.mode == .open ? PhotoBrowser.openPatience : PhotoBrowser.choosingPatience)
            if !Task.isCancelled { withAnimation(.easeOut(duration: 0.35)) { browser.rest() } }
        }
        .task(id: records.presses) {
            guard records.overSong else { return }
            try? await Task.sleep(for: RecordLibrary.overSongPatience)
            // Not once the record is over: the shelf is then where he left it, as after any browsing.
            if !Task.isCancelled, records.overSong { records.close() }
        }
        .onChange(of: display.shelf, initial: true) { _, shelf in desk.received(shelf) }
        // A record added here belongs on the shelf he browses.
        .onChange(of: display.shelf?.count) { records.refresh() }
        .onChange(of: question?.id, initial: true) { _, _ in
            if let question { desk.open(question, fromIdle: true) }
        }
        .fullScreenCover(isPresented: Binding(get: { playing != nil }, set: { if !$0 { playing = nil } })) {
            RecapPlayer(library: library, recap: $playing)
                .ignoresSafeArea()
        }
        // A screen of its own, so that tvOS gives its keyboard focus. Menu closes it.
        .fullScreenCover(isPresented: Binding(get: { records.isSearching }, set: { if !$0 { records.closeSearch() } })) {
            SearchView(library: records)
        }
        // A record always wins.
        .onChange(of: display.screen) { _, screen in
            if case .idle = screen {
                browser.show([])
                records.recordEnded()
                records.refresh()
                return
            }
            // Opened while a record played, the shelf stays, as the desk does below.
            if !records.overSong { records.close() }
            desk.recordStarted()
            playing = nil
            shelf = false
            // Opened while a record played, it stays: the next song is part of the same record.
            if desk.fromIdle { desk.close() }
        }
    }

    /// The listener's trouble before a new recap: it's the one that needs him.
    private var restingLine: String? {
        if case .idle(let notice?) = display.screen { return notice }
        return readyLine
    }

    private func playNewest() {
        guard isIdle, !shelf, !desk.isOpen, playing == nil, let newest = library.newest else { return }
        playing = newest
    }

    private func raiseRecaps() {
        guard isIdle, !shelf, !desk.isOpen, !library.recaps.isEmpty else { return }
        withAnimation(.easeOut(duration: 0.3)) { shelf = true }
    }

    /// What Menu closes. Nil when nothing is open, so that it leaves the app.
    private var exit: (() -> Void)? {
        if desk.isOpen { return { desk.back() } }
        if browser.mode != .resting { return { browser.back() } }
        if shelf { return { withAnimation(.easeIn(duration: 0.25)) { shelf = false } } }
        if showsRecords, records.canGoBack { return { records.back() } }
        return nil
    }
}
