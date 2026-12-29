import Foundation
import Observation
import os

/// One month's recap video, as `GET /api/now-spinning/recaps` lists it.
struct Recap: Decodable, Identifiable, Equatable, Hashable {
    let month: String      // "2026-12"
    let title: String      // "December 2026"
    let seconds: Double?
    let video: URL
    let poster: URL?

    var id: String { month }
    var year: String { String(month.prefix(4)) }
    /// "December", for the shelf's tiles.
    var monthName: String { title.split(separator: " ").first.map(String.init) ?? title }
    /// This copy of the month. The list's video address carries the upload time (`?v=`), so a month
    /// that is rendered again is a new copy, and so not watched yet.
    var copy: String {
        let v = URLComponents(url: video, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "v" }?.value
        return v.map { "\(month).\($0)" } ?? month
    }
    /// "1:09"
    var length: String? {
        guard let seconds else { return nil }
        let s = Int(seconds.rounded())
        return "\(s / 60):\(String(format: "%02d", s % 60))"
    }
}

/// The recaps, and how far each has been watched on this Apple TV.
///
/// The list comes from the Worker (display token) when the app comes to the front and then hourly;
/// a new month appears on the 1st. How far each was watched is kept here, in UserDefaults: the
/// Worker never hears what was watched.
@MainActor
@Observable
final class RecapLibrary {
    /// Newest first.
    private(set) var recaps: [Recap] = []
    /// Bumped whenever a position changes, so the shelf redraws its progress bars.
    private(set) var progressChange = 0

    /// Past this share of a video it counts as watched, and starts again from the top.
    static let watchedShare = 0.9
    static let refreshInterval: Duration = .seconds(3600)

    private let base: URL
    private let token: String?
    private let defaults: UserDefaults
    private let session: URLSession
    private let log = Logger(subsystem: "org.morperhaus.nowspinning", category: "recaps")
    @ObservationIgnored private var refreshTask: Task<Void, Never>?

    init(base: URL, token: String?, defaults: UserDefaults = .standard) {
        self.base = base
        self.token = token
        self.defaults = defaults
        let config = URLSessionConfiguration.default
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        self.session = URLSession(configuration: config)
    }

    var newest: Recap? { recaps.first }

    struct Season: Identifiable {
        let year: String
        let recaps: [Recap]
        var id: String { year }
    }

    /// Years, newest first, each with its months oldest first, like a show's seasons.
    var seasons: [Season] {
        var order: [String] = []
        var byYear: [String: [Recap]] = [:]
        for r in recaps {
            if byYear[r.year] == nil { order.append(r.year) }
            byYear[r.year, default: []].append(r)
        }
        return order.map { Season(year: $0, recaps: byYear[$0]!.sorted { $0.month < $1.month }) }
    }

    /// The month after this one in the list, else the next older one: what "Next" offers.
    func next(after recap: Recap) -> Recap? {
        guard let i = recaps.firstIndex(of: recap) else { return nil }
        if i > 0 { return recaps[i - 1] }
        return recaps.count > 1 ? recaps[1] : nil
    }

    func start() {
        guard token != nil, refreshTask == nil else { return }
        refreshTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.load()
                try? await Task.sleep(for: Self.refreshInterval)
            }
        }
    }

    func stop() {
        refreshTask?.cancel()
        refreshTask = nil
    }

    func load() async {
        guard let token else { return }
        var req = URLRequest(url: base.appending(path: "api/now-spinning/recaps"))
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        do {
            let (data, response) = try await session.data(for: req)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { return }
            struct Body: Decodable { let recaps: [Recap] }
            recaps = try JSONDecoder().decode(Body.self, from: data).recaps.sorted { $0.month > $1.month }
        } catch {
            log.notice("Couldn't load the recap list")
        }
    }

    // MARK: Watched

    private func key(_ r: Recap) -> String { "nowSpinning.recap.\(r.copy)" }
    private func watchedKey(_ r: Recap) -> String { "nowSpinning.recap.\(r.copy).watched" }

    /// Where to start: the saved place, or the top once it was watched to the end.
    func resumePosition(_ r: Recap) -> Double {
        if defaults.bool(forKey: watchedKey(r)) { return 0 }
        let at = defaults.double(forKey: key(r))
        if let total = r.seconds, at >= total * Self.watchedShare { return 0 }
        return at
    }

    /// 0–1, for the tile's bar. A watched recap shows full.
    func progress(_ r: Recap) -> Double {
        _ = progressChange
        if isWatched(r) { return 1 }
        guard let total = r.seconds, total > 0 else { return 0 }
        return min(1, defaults.double(forKey: key(r)) / total)
    }

    func isWatched(_ r: Recap) -> Bool {
        _ = progressChange
        return defaults.bool(forKey: watchedKey(r))
    }

    func save(_ r: Recap, position: Double, duration: Double?) {
        defaults.set(position, forKey: key(r))
        if let total = duration ?? r.seconds, total > 0, position >= total * Self.watchedShare {
            defaults.set(true, forKey: watchedKey(r))
        }
        progressChange &+= 1
    }
}
