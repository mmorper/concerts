import Foundation

/// The state contract's examples, `test/fixtures/now-spinning-states.json`, bundled for previews.
/// The same file the Worker's tests write and the web page's `?fixture=` reads, so each preview
/// can be checked against its screenshot in `docs/specs/implemented/global-now-spinning/screens/`.
enum Fixtures {
    static let all: [String: NowSpinningState] = {
        guard let url = Bundle.main.url(forResource: "now-spinning-states", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
        var out: [String: NowSpinningState] = [:]
        for (name, value) in object where !name.hasPrefix("_") {
            guard let json = try? JSONSerialization.data(withJSONObject: value),
                  let state = try? JSONDecoder().decode(NowSpinningState.self, from: json) else { continue }
            out[name] = state
        }
        return out
    }()

    /// An example of the owner's library, on invented records.
    @MainActor
    static func library() -> RecordLibrary {
        let library = RecordLibrary(base: Config.base, token: nil)
        // `-records none`, for the UI tests.
        if UserDefaults.standard.string(forKey: "records") != "none", let url = Bundle.main.url(forResource: "now-spinning-records", withExtension: "json"),
           let data = try? Data(contentsOf: url) {
            library.show(try? JSONDecoder().decode(RecordLibrary.Contents.self, from: data))
        }
        return library
    }

    /// Every month from December 2026 to February 2027, or to `-recaps <month>` ("none" for an empty list).
    /// There is no video behind them. `-watched YES` has the newest watched.
    @MainActor
    static func recaps() -> RecapLibrary {
        let defaults = UserDefaults(suiteName: "fixtures.recaps") ?? .standard
        defaults.removePersistentDomain(forName: "fixtures.recaps")
        let library = RecapLibrary(base: Config.base, token: nil, defaults: defaults)
        let last = UserDefaults.standard.string(forKey: "recaps") ?? "2027-02"
        let names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
        let months = [("2026-12", "December 2026")] + names.enumerated().map { (String(format: "2027-%02d", $0.offset + 1), "\($0.element) 2027") }
        library.show(last == "none" ? [] : months.filter { $0.0 <= last }.map { month, title in
            Recap(month: month, title: title, seconds: 98, video: URL(fileURLWithPath: "/no-video/\(month).mp4"), poster: nil)
        })
        if UserDefaults.standard.bool(forKey: "watched"), let newest = library.newest {
            library.save(newest, position: 98, duration: 98)
        }
        return library
    }

    /// A display showing one fixture, as it would after receiving it.
    @MainActor
    static func display(_ name: String, flipped: Bool = false) -> Display {
        let defaults = UserDefaults(suiteName: "preview.\(name)") ?? .standard
        defaults.set(flipped, forKey: Display.flipKey)
        let display = Display(defaults: defaults)
        display.apply(all[name] ?? .idle)
        return display
    }
}
