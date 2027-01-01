import AVFoundation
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

/// The month after the newest recap, and when its own arrives: the 1st of the month after that.
struct ComingRecap: Equatable {
    let year: String
    let monthName: String
    /// "Arrives February 1", or "Coming soon" once that day has passed without it.
    let arrives: String

    init?(after recap: Recap, today: Date, calendar: Calendar = .current) {
        let parts = recap.month.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 2,
              let newest = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: 1)),
              let month = calendar.date(byAdding: .month, value: 1, to: newest),
              let day = calendar.date(byAdding: .month, value: 2, to: newest) else { return nil }
        // In English like the rest of the app, whatever the Apple TV is set to.
        var english = calendar
        english.locale = Locale(identifier: "en_US")
        let names = english.standaloneMonthSymbols
        year = String(calendar.component(.year, from: month))
        monthName = names[calendar.component(.month, from: month) - 1]
        arrives = calendar.startOfDay(for: today) > day ? "Coming soon" : "Arrives \(names[calendar.component(.month, from: day) - 1]) 1"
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
    /// A frame of the newest recap, for the top of the page: the poster has its title drawn on it.
    private(set) var still: CGImage?
    /// Bumped whenever a position changes, so the shelf redraws its progress bars.
    private(set) var progressChange = 0

    /// How far into the video the frame is taken from.
    static let stillShare = 0.93
    /// Past this share of a video it counts as watched, and starts again from the top.
    static let watchedShare = 0.9
    static let refreshInterval: Duration = .seconds(3600)

    private let base: URL
    private let token: String?
    private let defaults: UserDefaults
    private let session: URLSession
    private let log = Logger(subsystem: "org.morperhaus.nowspinning", category: "recaps")
    /// The copy `still` is from.
    @ObservationIgnored private var stillCopy: String?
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
    /// The newest, until it has been watched.
    var hasNew: Bool { newest.map { !isWatched($0) } ?? false }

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
            show(try JSONDecoder().decode(Body.self, from: data).recaps)
        } catch {
            log.notice("Couldn't load the recap list")
            return
        }
        await loadStill()
    }

    func show(_ list: [Recap]) {
        recaps = list.sorted { $0.month > $1.month }
    }

    private func loadStill() async {
        guard let newest, newest.copy != stillCopy else { return }
        still = nil
        let asset = AVURLAsset(url: newest.video)
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 1920, height: 1080)
        generator.requestedTimeToleranceBefore = CMTime(seconds: 0.5, preferredTimescale: 600)
        generator.requestedTimeToleranceAfter = CMTime(seconds: 0.5, preferredTimescale: 600)
        do {
            let total = try await asset.load(.duration).seconds
            still = try await generator.image(at: CMTime(seconds: total * Self.stillShare, preferredTimescale: 600)).image
            stillCopy = newest.copy
        } catch {
            // The page does without, and the next refresh tries again.
            log.notice("Couldn't take a frame of the newest recap")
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
