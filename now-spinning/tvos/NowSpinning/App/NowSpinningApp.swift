import SwiftUI
import TVServices
import UIKit

/// Morperhaus Now Spinning: the record on the turntable, and what the archive knows about it.
///
/// The record screen only displays. The Pi listener identifies the song, the Worker looks it up
/// and writes every word, and this app lays the result out, exactly as the web page at
/// /now-spinning does. The remote does four things:
/// - Choosing a record (RestingView), while nothing plays: three to pick from, and the whole shelf in the
///   next tab. Up opens the shelf over a song too.
/// - The monthly recaps, in the third tab (RecapsPage). Play/Pause plays the newest.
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
            _library = State(initialValue: demo.recaps)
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
                        display.wentAway()
                        // He may be on his way to the home screen, which shows the recap and the records.
                        TVTopShelfContentProvider.topShelfContentDidChange()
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
    @State private var playing: Recap?
    /// What he chose on the Apple TV's home screen, until its list is here.
    @State private var link: HomeLink?
    /// The Worker hasn't said what plays, and he has waited long enough.
    @State private var linkIsLate = false
    @State private var browser = PhotoBrowser()
    /// Focus on the stage, handed back when what was over it closes: tvOS doesn't move it there by itself.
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
        guard isIdle, playing == nil, !desk.isOpen, records.page == .suggestions, !records.inUse else { return nil }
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
        guard !desk.isOpen, !showsRecords, browser.mode == .resting else { return false }
        return isIdle ? !library.recaps.isEmpty : nowOffer != nil || !browser.photos.isEmpty || !records.records.isEmpty
    }

    private var readyLine: String? {
        guard let newest = library.newest, !library.isWatched(newest) else { return nil }
        return "\(newest.title) recap is ready · press Play"
    }

    var body: some View {
        ZStack {
            StageView(display: display, recapReady: readyLine, newRecord: nowOffer?.line, browser: browser)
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
                            if direction == .up, !library.recaps.isEmpty { records.open(.recaps) }
                        } else if direction == .up {
                            records.browseOverSong()
                        } else {
                            browser.wake()
                        }
                    }
            }
            if showsRecords {
                RestingView(library: records, recaps: library, page: records.page, nowPlaying: nowPlaying, line: notice, isActive: !desk.isOpen && playing == nil && !records.isSearching) { playing = $0 }
                    .onPlayPauseCommand(perform: playNewest)
                    .transition(.opacity)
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
        .onOpenURL { url in
            linkIsLate = false
            link = HomeLink(url)
        }
        // The pause lets a song that has just arrived close what it closes first (below).
        .task(id: Waiting(link: link, isCurrent: display.isCurrent, isLate: linkIsLate, recaps: library.recaps, records: records.records)) {
            guard link != nil else { return }
            try? await Task.sleep(for: .milliseconds(50))
            if !Task.isCancelled { follow() }
        }
        .task(id: link) {
            guard link != nil else { return }
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled else { return }
            linkIsLate = true
            // By then he's doing something else.
            try? await Task.sleep(for: .seconds(16))
            if !Task.isCancelled { link = nil }
        }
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
            // Opened while a record played, it stays: the next song is part of the same record.
            if desk.fromIdle { desk.close() }
        }
    }

    /// The listener's trouble. A new recap has its dot on the tabs.
    private var notice: String? {
        if case .idle(let notice) = display.screen { return notice }
        return nil
    }

    private struct Waiting: Equatable {
        let link: HomeLink?
        let isCurrent: Bool
        let isLate: Bool
        let recaps: [Recap]
        let records: [ShelfRecord]
    }

    /// Opens what he chose on the home screen, once it can.
    private func follow() {
        guard let link else { return }
        let knows = display.isCurrent || linkIsLate
        switch link.step(isIdle: knows ? isIdle : nil, recaps: library.recaps, records: records.records) {
        case .wait: return
        case .drop: break
        case .play(let recap):
            desk.close()
            records.closeSearch()
            playing = recap
        case .look(let record, let reason, let overSong):
            desk.close()
            browser.rest()
            playing = nil
            records.lookFromHome(record, reason: reason, overSong: overSong)
        }
        self.link = nil
    }

    private func playNewest() {
        guard isIdle, !desk.isOpen, playing == nil, let newest = library.newest else { return }
        playing = newest
    }

    /// What Menu closes. Nil when nothing is open, so that it leaves the app.
    private var exit: (() -> Void)? {
        if desk.isOpen { return { desk.back() } }
        if browser.mode != .resting { return { browser.back() } }
        if showsRecords, records.canGoBack { return { records.back() } }
        return nil
    }
}
