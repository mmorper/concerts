import SwiftUI
import UIKit

/// Morperhaus Now Spinning: the record on the turntable, and what the archive knows about it.
///
/// The record screen only displays. The Pi listener identifies the song, the Worker looks it up
/// and writes every word, and this app lays the result out, exactly as the web page at
/// /now-spinning does. The remote does two things:
/// - The monthly recaps, on the idle screen: Play/Pause plays the newest, Up raises the shelf of
///   every month (RecapShelf). A record always wins: when a song is identified, a recap stops and
///   the song is shown.
/// - Adding a record to the owner's collection (AddToShelf): Select, when the song playing comes
///   from one that isn't in it, or on the idle screen while any are waiting.
@main
struct NowSpinningApp: App {
    @State private var display: Display
    @State private var room: Room
    @State private var library: RecapLibrary
    @State private var desk: ShelfDesk
    @Environment(\.scenePhase) private var phase

    init() {
        #if DEBUG
        if let demo = Demo.fromLaunch {
            _display = State(initialValue: demo.display)
            _desk = State(initialValue: demo.desk)
            _room = State(initialValue: Room(base: Config.base, token: nil) { _ in })
            _library = State(initialValue: RecapLibrary(base: Config.base, token: nil))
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
    }

    var body: some Scene {
        WindowGroup {
            RootView(display: display, library: library, desk: desk)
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
                    case .background:
                        room.stop()
                        library.stop()
                    default: break
                    }
                }
        }
    }
}

/// The stage, with the recaps and the new-record questions over it.
private struct RootView: View {
    let display: Display
    let library: RecapLibrary
    let desk: ShelfDesk
    @State private var shelf = false
    @State private var playing: Recap?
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
    private var waiting: [Offer] { isIdle ? desk.waiting(display.shelf) : [] }

    /// The stage takes the remote only when there is something for it to do, so that otherwise Menu
    /// still leaves the app as before.
    private var stageListens: Bool {
        guard !shelf, !desk.isOpen else { return false }
        return isIdle ? !library.recaps.isEmpty || !waiting.isEmpty : nowOffer != nil
    }

    private var readyLine: String? {
        guard let newest = library.newest, !library.isWatched(newest) else { return nil }
        return "\(newest.title) recap is ready · press Play"
    }

    var body: some View {
        ZStack {
            StageView(display: display, recapReady: shelf ? nil : readyLine, newRecord: nowOffer?.line, waiting: shelf ? 0 : waiting.count)
                .focusable(stageListens)
                .focusEffectDisabled()
                .focused($stageFocused)
                .onTapGesture {
                    guard stageListens else { return }
                    if let offer = nowOffer {
                        withAnimation(.easeOut(duration: 0.3)) { desk.open(offer, fromIdle: false) }
                    } else if let offer = waiting.first {
                        withAnimation(.easeOut(duration: 0.3)) { desk.open(offer, fromIdle: true) }
                    }
                }
                .onPlayPauseCommand {
                    guard isIdle, !shelf, !desk.isOpen, playing == nil, let newest = library.newest else { return }
                    playing = newest
                }
                .onMoveCommand { direction in
                    guard direction == .up, isIdle, !shelf, !desk.isOpen, !library.recaps.isEmpty else { return }
                    withAnimation(.easeOut(duration: 0.3)) { shelf = true }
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
        .onExitCommand(perform: exit)
        .onChange(of: stageListens) { _, listens in
            guard listens else { return }
            Task {
                try? await Task.sleep(for: .milliseconds(50))
                stageFocused = true
            }
        }
        .onChange(of: display.shelf, initial: true) { _, shelf in desk.received(shelf) }
        .fullScreenCover(isPresented: Binding(get: { playing != nil }, set: { if !$0 { playing = nil } })) {
            RecapPlayer(library: library, recap: $playing)
                .ignoresSafeArea()
        }
        // A record always wins.
        .onChange(of: display.screen) { _, screen in
            if case .idle = screen { return }
            playing = nil
            shelf = false
            // Opened while a record played, it stays: the next song is part of the same record.
            if desk.fromIdle { desk.close() }
        }
    }

    /// What Menu closes. Nil when nothing is open, so that it leaves the app.
    private var exit: (() -> Void)? {
        if desk.isOpen { return { desk.back() } }
        if shelf { return { withAnimation(.easeIn(duration: 0.25)) { shelf = false } } }
        return nil
    }
}
