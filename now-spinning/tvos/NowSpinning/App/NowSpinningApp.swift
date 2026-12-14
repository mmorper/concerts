import SwiftUI
import UIKit

/// Morperhaus Now Spinning: the record on the turntable, and what the archive knows about it.
///
/// The record screen only displays. The Pi listener identifies the song, the Worker looks it up
/// and writes every word, and this app lays the result out, exactly as the web page at
/// /now-spinning does. The one thing to do with the remote is the monthly recaps, on the idle
/// screen: Play/Pause plays the newest, Up raises the shelf of every month (RecapShelf). A record
/// always wins: when a song is identified, a recap stops and the song is shown.
@main
struct NowSpinningApp: App {
    @State private var display: Display
    @State private var room: Room
    @State private var library: RecapLibrary
    @Environment(\.scenePhase) private var phase

    init() {
        let display = Display()
        _display = State(initialValue: display)
        _room = State(initialValue: Room(base: Config.base, token: Config.displayToken) { state in
            display.apply(state)
        })
        _library = State(initialValue: RecapLibrary(base: Config.base, token: Config.displayToken))
    }

    var body: some Scene {
        WindowGroup {
            RootView(display: display, library: library)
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

/// The stage, and the recaps over it.
private struct RootView: View {
    let display: Display
    let library: RecapLibrary
    @State private var shelf = false
    @State private var playing: Recap?

    private var isIdle: Bool {
        if case .idle = display.screen { return true }
        return false
    }

    private var readyLine: String? {
        guard let newest = library.newest, !library.isWatched(newest) else { return nil }
        return "\(newest.title) recap is ready · press Play"
    }

    var body: some View {
        ZStack {
            // The idle stage takes the remote only when there are recaps to show, so that otherwise
            // Menu still leaves the app as before, and the record screen takes no input at all.
            StageView(display: display, recapReady: shelf ? nil : readyLine)
                .focusable(isIdle && !shelf && !library.recaps.isEmpty)
                .focusEffectDisabled()
                .onPlayPauseCommand {
                    guard isIdle, !shelf, playing == nil, let newest = library.newest else { return }
                    playing = newest
                }
                .onMoveCommand { direction in
                    guard direction == .up, isIdle, !shelf, !library.recaps.isEmpty else { return }
                    withAnimation(.easeOut(duration: 0.3)) { shelf = true }
                }
            if shelf {
                // The idle screen steps back, so the shelf reads as a page of its own.
                Theme.night.opacity(0.8)
                    .ignoresSafeArea()
                    .transition(.opacity)
                RecapShelf(library: library) { playing = $0 }
                    // The stage stops being focusable as it rises, so focus moves to its first tile.
                    .focusSection()
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .onExitCommand(perform: shelf ? { withAnimation(.easeIn(duration: 0.25)) { shelf = false } } : nil)
        .fullScreenCover(isPresented: Binding(get: { playing != nil }, set: { if !$0 { playing = nil } })) {
            RecapPlayer(library: library, recap: $playing)
                .ignoresSafeArea()
        }
        // A record always wins.
        .onChange(of: display.screen) { _, screen in
            if case .idle = screen { return }
            playing = nil
            shelf = false
        }
    }
}
