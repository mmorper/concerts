import Foundation
import Observation
import os

/// One record, as `GET /api/now-spinning/library` lists it. The Worker writes every word.
struct ShelfRecord: Decodable, Identifiable, Equatable, Sendable {
    /// The act's shows.
    struct Live: Decodable, Equatable, Sendable {
        struct Night: Decodable, Equatable, Hashable, Sendable {
            let dateLabel: String
            let text: String
        }
        let headline: String
        let nights: [Night]
        let moreNights: Int
    }

    let id: Int
    let title: String
    let artist: String
    let year: String?
    /// Where it's filed: "A" to "Z", or "#".
    let letter: String
    let hue: Double
    let coverURL: URL?
    /// For the search. Empty from an older Worker.
    let songs: [String]
    let also: [String]
    let live: Live?

    private enum CodingKeys: String, CodingKey { case id, title, artist, year, letter, hue, coverUrl, songs, also, live }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id)
        title = try c.decode(String.self, forKey: .title)
        artist = (try? c.decode(String.self, forKey: .artist)) ?? ""
        year = try? c.decode(String.self, forKey: .year)
        letter = (try? c.decode(String.self, forKey: .letter)) ?? "#"
        hue = (try? c.decode(Double.self, forKey: .hue)) ?? 260
        coverURL = httpsURL(try? c.decode(String.self, forKey: .coverUrl))
        songs = (try? c.decode([String].self, forKey: .songs)) ?? []
        also = (try? c.decode([String].self, forKey: .also)) ?? []
        live = try? c.decode(Live.self, forKey: .live)
    }
}

/// The owner's records, which to play tonight, and where he is among them.
///
/// The list comes from the Worker (display token) when the app comes to the front, when a record
/// ends, and hourly: its covers come from Discogs, which allows nothing older than six hours on
/// screen, and the Worker's own copy may be over four hours old.
@MainActor
@Observable
final class RecordLibrary {
    struct Contents: Decodable, Sendable {
        struct Pick: Decodable, Equatable, Sendable {
            let id: Int
            let reason: String
        }
        let records: [ShelfRecord]
        let picks: [Pick]

        private enum CodingKeys: String, CodingKey { case records, picks }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            records = try c.decode([Lenient<ShelfRecord>].self, forKey: .records).compactMap(\.value)
            picks = ((try? c.decode([Lenient<Pick>].self, forKey: .picks)) ?? []).compactMap(\.value)
        }
    }

    /// One of the three covers: a record, and why tonight.
    struct Suggestion: Identifiable, Equatable {
        let record: ShelfRecord
        let reason: String
        var id: Int { record.id }
    }

    enum Page: Equatable {
        case suggestions
        case shelf
        /// The monthly recaps (RecapLibrary).
        case recaps
        /// A closer look at one record. `reason` is nil from the shelf.
        case look(ShelfRecord, reason: String?)
    }

    static let refreshInterval: Duration = .seconds(3600)
    static let retryInterval: Duration = .seconds(60)
    /// Older than this, the list comes down rather than show a cover past its time: the Worker sends
    /// none older than four and a quarter hours (COVER_SEND_MS).
    nonisolated static let maxAge: TimeInterval = 90 * 60
    /// New suggestions don't replace the ones he's choosing from.
    static let quiet: TimeInterval = 10 * 60
    /// How long after his last press he's still taken to be using the remote.
    static let handsOn: Duration = .seconds(20)
    /// Over a song, the record's screen comes back this long after his last press (OLED care).
    static var overSongPatience: Duration {
        #if DEBUG
        // `-patience <seconds>`, for the UI tests.
        let seconds = UserDefaults.standard.integer(forKey: "patience")
        if seconds > 0 { return .seconds(seconds) }
        #endif
        return .seconds(120)
    }

    /// In the order they're filed.
    private(set) var records: [ShelfRecord] = []
    private(set) var page: Page = .suggestions
    /// The shelf's open record: a position in `records`.
    private(set) var at = 0
    /// He's using the remote now, so nothing should open under his thumb.
    private(set) var inUse = false
    /// The shelf is up over a song that's playing.
    private(set) var overSong = false
    /// The search is up, over the shelf.
    private(set) var isSearching = false
    private(set) var query = ""
    private(set) var hits: [RecordSearch.Hit] = []
    /// Counts his presses, so that the patience starts again with each.
    private(set) var presses = 0
    private var picks: [Suggestion] = []
    private var round = 0
    /// What he chose on the home screen while the list asked for as the app came back is still on its way:
    /// the new suggestions in it don't push this one out.
    @ObservationIgnored private var fromHome: Suggestion?
    /// The list has come since the app came to the front.
    @ObservationIgnored private var isFresh = false

    @ObservationIgnored private var index = RecordSearch()
    @ObservationIgnored private var pressedAt = Date.distantPast
    @ObservationIgnored private var loadedAt = Date.distantPast
    /// When `picks` were made: "on this day" is for that day only.
    @ObservationIgnored private var pickedAt = Date.distantPast
    @ObservationIgnored private var inUseTask: Task<Void, Never>?
    @ObservationIgnored private var refreshTask: Task<Void, Never>?
    @ObservationIgnored private let log = Logger(subsystem: "org.morperhaus.nowspinning", category: "library")
    private let base: URL
    private let token: String?
    private let session: URLSession

    init(base: URL, token: String?) {
        self.base = base
        self.token = token
        let config = URLSessionConfiguration.default
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        session = URLSession(configuration: config)
    }

    // MARK: What's on screen

    /// Up to three, and none when there is nothing to suggest.
    var suggestions: [Suggestion] { Array(picks.dropFirst(round * 3).prefix(3)) }
    var hasMore: Bool { picks.count > 3 }
    var current: ShelfRecord? { records.indices.contains(at) ? records[at] : nil }
    /// The letters that have records.
    var letters: Set<String> { Set(records.map(\.letter)) }

    func showMore() {
        pressed()
        round = (round + 1) * 3 < picks.count ? round + 1 : 0
    }

    func look(_ s: Suggestion) {
        pressed()
        page = .look(s.record, reason: s.reason)
    }

    /// The record he chose on the Apple TV's home screen, now the first of the suggestions, which Back
    /// leads to. Over a song, it opens over the song, and Back leads to that.
    func lookFromHome(_ record: ShelfRecord, reason: String, overSong: Bool) {
        isSearching = false
        self.overSong = overSong
        let chosen = Suggestion(record: record, reason: reason)
        fromHome = isFresh ? nil : chosen
        putFirst(chosen)
        look(chosen)
    }

    private func putFirst(_ s: Suggestion) {
        picks.removeAll { $0.id == s.id }
        picks.insert(s, at: 0)
        // They show three at a time.
        if picks.count > 3 { picks.removeLast(picks.count % 3) }
        round = 0
    }

    /// The page of a tab he moved to.
    func open(_ tab: Page) {
        pressed()
        page = tab
    }

    /// The shelf, while a record plays. The next song leaves it up.
    func browseOverSong() {
        guard !records.isEmpty else { return }
        overSong = true
        open(.shelf)
    }

    /// The record is over. He stays where he is, and Back now leads to the suggestions, made again
    /// without what was just played.
    func recordEnded() {
        guard overSong else { return }
        overSong = false
        pickedAt = .distantPast
    }

    func lookAtCurrent() {
        pressed()
        if let current { page = .look(current, reason: nil) }
    }

    func turn(to id: Int) {
        pressed()
        if let i = records.firstIndex(where: { $0.id == id }) { at = i }
    }

    /// Moving along the letters opens the first record filed there. The letter he came from keeps his place.
    func turn(toLetter letter: String) {
        pressed()
        guard current?.letter != letter, let i = records.firstIndex(where: { $0.letter == letter }) else { return }
        at = i
    }

    // MARK: Searching

    func openSearch() {
        pressed()
        query = ""
        hits = []
        isSearching = true
    }

    func search(for text: String) {
        guard text != query else { return }
        pressed()
        query = text
        hits = index.hits(text)
    }

    /// The shelf, open at the record he picked.
    func found(_ record: ShelfRecord) {
        turn(to: record.id)
        isSearching = false
    }

    func closeSearch() {
        guard isSearching else { return }
        pressed()
        isSearching = false
    }

    var canGoBack: Bool { page != .suggestions }

    /// The remote's Back button: one step out.
    func back() {
        pressed()
        if case .look(_, reason: nil) = page {
            page = .shelf
        } else if overSong {
            // Back to the song. He wasn't choosing among the suggestions, so they can change.
            close()
        } else {
            page = .suggestions
        }
    }

    /// A record is playing: next time, start from the top.
    func close() {
        page = .suggestions
        overSong = false
        isSearching = false
        fromHome = nil
        pressedAt = .distantPast
        inUseTask?.cancel()
        inUse = false
    }

    /// Every press counts, moving between the covers included.
    func pressed() {
        pressedAt = Date()
        presses += 1
        if !inUse { inUse = true }
        inUseTask?.cancel()
        inUseTask = Task {
            try? await Task.sleep(for: Self.handsOn)
            if !Task.isCancelled { inUse = false }
        }
    }

    // MARK: The list

    func start() {
        guard token != nil, refreshTask == nil else { return }
        refreshTask = Task { [weak self] in
            while !Task.isCancelled {
                let ok = await self?.load() ?? false
                try? await Task.sleep(for: ok ? Self.refreshInterval : Self.retryInterval)
            }
        }
    }

    func stop() {
        refreshTask?.cancel()
        refreshTask = nil
        fromHome = nil
        isFresh = false
    }

    /// Ask again now, if it's running at all: what was just played shouldn't be suggested.
    func refresh() {
        guard refreshTask != nil else { return }
        let chosen = fromHome
        stop()
        start()
        fromHome = chosen
    }

    private func load() async -> Bool {
        guard let token else { return false }
        var request = URLRequest(url: base.appending(path: "api/now-spinning/library"))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await session.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let contents = try? JSONDecoder().decode(Contents.self, from: data) else {
            guard !Task.isCancelled else { return false }
            log.notice("Couldn't load the library")
            if Date().timeIntervalSince(loadedAt) > Self.maxAge, !records.isEmpty { show(nil) }
            return false
        }
        guard !Task.isCancelled else { return false }
        loadedAt = Date()
        show(contents)
        return true
    }

    /// Take a new list, keeping his place in it.
    func show(_ contents: Contents?) {
        let open = current?.id
        records = contents?.records ?? []
        index = RecordSearch(records)
        at = records.firstIndex { $0.id == open } ?? 0
        let byID = Dictionary(records.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        if records.isEmpty {
            if page != .recaps { page = .suggestions }
            overSong = false
            isSearching = false
        }
        if isSearching { hits = index.hits(query) }
        if case .look(let record, let reason) = page {
            if let now = byID[record.id] {
                if now != record { page = .look(now, reason: reason) }
            } else {
                page = reason == nil ? .shelf : .suggestions
            }
        }
        let choosing = page != .suggestions || Date().timeIntervalSince(pressedAt) < Self.quiet
        // The same suggestions, with their covers as they are now.
        let kept = picks.compactMap { p in byID[p.id].map { Suggestion(record: $0, reason: p.reason) } }
        if choosing, !kept.isEmpty, Calendar.current.isDateInToday(pickedAt) {
            picks = kept
            if round * 3 >= picks.count { round = 0 }
        } else {
            pickedAt = Date()
            picks = (contents?.picks ?? []).compactMap { p in byID[p.id].map { Suggestion(record: $0, reason: p.reason) } }
            round = 0
            if let s = fromHome, let now = byID[s.id] { putFirst(Suggestion(record: now, reason: s.reason)) }
        }
        fromHome = nil
        isFresh = contents != nil
    }
}
