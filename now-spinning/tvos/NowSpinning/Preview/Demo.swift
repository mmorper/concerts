#if DEBUG
import Foundation

/// `-demo <state>` on launch shows one of the contract's examples, with nobody to talk to: answers
/// succeed on the spot and go nowhere. While nothing plays, the records are invented ones. For the UI tests, and for looking at a screen in the Simulator.
@MainActor
struct Demo {
    let display: Display
    let desk: ShelfDesk
    let records: RecordLibrary

    static var fromLaunch: Demo? {
        guard let name = UserDefaults.standard.string(forKey: "demo") else { return nil }
        let display = Fixtures.display(name)
        let count = display.shelf?.count ?? 0
        return Demo(display: display, desk: ShelfDesk { _, answer in
            switch answer {
            case .add: return .ok(count: count + 1, canUndo: true)
            default: return .ok(count: count, canUndo: false)
            }
        }, records: Fixtures.library())
    }
}
#endif
