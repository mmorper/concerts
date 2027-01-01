#if DEBUG
import Foundation

/// `-demo <state>,<state>` moves on to the next one every 20 seconds.
///
/// `-demo <state>` on launch shows one of the contract's examples, with nobody to talk to: answers
/// succeed on the spot and go nowhere. While nothing plays, the records are invented ones. For the UI tests, and for looking at a screen in the Simulator.
@MainActor
struct Demo {
    let display: Display
    let desk: ShelfDesk
    let records: RecordLibrary
    let recaps: RecapLibrary

    static var fromLaunch: Demo? {
        guard let name = UserDefaults.standard.string(forKey: "demo") else { return nil }
        let states = name.components(separatedBy: ",")
        let display = Fixtures.display(states[0])
        Task {
            for next in states.dropFirst() {
                try? await Task.sleep(for: .seconds(20))
                display.apply(Fixtures.all[next] ?? .idle)
            }
        }
        let count = display.shelf?.count ?? 0
        return Demo(display: display, desk: ShelfDesk { _, answer in
            switch answer {
            case .add: return .ok(count: count + 1, canUndo: true)
            default: return .ok(count: count, canUndo: false)
            }
        }, records: Fixtures.library(), recaps: Fixtures.recaps())
    }

    /// `-back <state>`: what plays when the app returns to the front, known 2 seconds later as from the Worker.
    static func cameBack(_ display: Display) {
        guard !display.isCurrent, UserDefaults.standard.string(forKey: "demo") != nil else { return }
        let state = UserDefaults.standard.string(forKey: "back").flatMap { Fixtures.all[$0] } ?? display.lastState
        Task {
            try? await Task.sleep(for: .seconds(2))
            display.apply(state)
        }
    }
}
#endif
