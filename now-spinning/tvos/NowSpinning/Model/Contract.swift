import Foundation

/// The Now Spinning state contract, version 1.
///
/// The source of truth is `workers/now-spinning/src/types.ts`; one example of every state is in
/// `test/fixtures/now-spinning-states.json`. The Worker writes every word and formats every date,
/// so this app only lays out what it is sent.
///
/// Decoding is forgiving on purpose. The Worker is updated far more often than this app:
/// - an unknown `kind` renders as idle
/// - an unknown `screen` renders as `unknown` (the song only)
/// - unknown fields are ignored, and a missing list is an empty one
struct NowSpinningState: Decodable, Equatable, Sendable {
    enum Kind: String, Sendable { case idle, unmatched, track, gap }

    let v: Int
    let kindName: String
    let at: Date?
    let now: Date?
    let notice: String?
    let track: Track?
    /// The owner's shelf. Nil when adding to it isn't set up on the Worker.
    let shelf: Shelf?

    var kind: Kind { Kind(rawValue: kindName) ?? .idle }

    /// How long this state had lasted when the Worker sent it, by the Worker's clock (`now − at`).
    /// Timers start from this, never from this device's clock, so a reconnect doesn't restart them.
    var elapsed: TimeInterval {
        guard let at, let now else { return 0 }
        return max(0, now.timeIntervalSince(at))
    }

    static let idle = NowSpinningState(v: 1, kindName: "idle", at: nil, now: nil, notice: nil, track: nil, shelf: nil)

    init(v: Int, kindName: String, at: Date?, now: Date?, notice: String?, track: Track?, shelf: Shelf?) {
        self.v = v
        self.kindName = kindName
        self.at = at
        self.now = now
        self.notice = notice
        self.track = track
        self.shelf = shelf
    }

    private enum CodingKeys: String, CodingKey { case v, kind, at, now, notice, track, shelf }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        v = (try? c.decode(Int.self, forKey: .v)) ?? 0
        kindName = (try? c.decode(String.self, forKey: .kind)) ?? "idle"
        at = Self.date((try? c.decode(String.self, forKey: .at)) ?? "")
        now = Self.date((try? c.decode(String.self, forKey: .now)) ?? "")
        notice = (try? c.decode(String.self, forKey: .notice)).flatMap { $0.isEmpty ? nil : $0 }
        track = try? c.decode(Track.self, forKey: .track)
        shelf = try? c.decode(Shelf.self, forKey: .shelf)
    }

    /// The Worker's timestamps: `2026-11-21T20:00:00.000Z`.
    static func date(_ s: String) -> Date? {
        if let d = try? Date(s, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) { return d }
        return try? Date(s, strategy: Date.ISO8601FormatStyle())
    }
}

struct Track: Decodable, Equatable, Sendable {
    enum Screen: String, Sendable {
        case heard
        case seenCover = "seen-cover"
        case seen
        case coverOfThis = "cover-of-this"
        case covers
        case none
        case unknown
    }

    struct Album: Equatable, Sendable {
        let title: String
        let year: String?
        let coverURL: URL?
    }

    /// The big numeral. `times` → draw the "×".
    struct Count: Decodable, Equatable, Sendable {
        let n: Int
        let times: Bool
    }

    struct Night: Decodable, Equatable, Sendable, Identifiable {
        let date: String
        let dateLabel: String
        let text: String
        let hasPhotos: Bool
        var id: String { date + "|" + text }
    }

    struct Photo: Equatable, Sendable, Identifiable {
        let url: URL
        let caption: String
        /// The focal point, 0–1 across and down: the centre of the crop Mike chose. Places the
        /// blurred backdrop.
        let fx: Double
        let fy: Double
        /// The thumbnail's 4:5 box, in fractions of the image: Mike's crop. Nil from an older
        /// Worker; the thumbnail then crops around the focal point.
        var thumb: CGRect? = nil
        /// For the photo on its own: who is in it, where, and where the song playing came in that
        /// night's set ("Song 2 of 21 that night"). Nil from an older Worker.
        var artist: String? = nil
        var city: String? = nil
        var song: String? = nil
        var id: URL { url }

        /// The caption is "Nov 20, 2025 · Dolby Theatre".
        var date: String { caption.components(separatedBy: " · ").first ?? "" }
        var venue: String { caption.components(separatedBy: " · ").dropFirst().joined(separator: " · ") }
    }

    let title: String
    let artist: String
    let album: Album?
    let screenName: String
    let count: Count?
    let headline: String
    let lines: [String]
    let nights: [Night]
    let moreNights: Int
    let photos: [Photo]
    let accentHue: Double

    /// nil when this app doesn't know the screen: it renders as `unknown`, the song only.
    var screen: Screen? { Screen(rawValue: screenName) }

    private enum CodingKeys: String, CodingKey {
        case title, artist, album, screen, count, headline, lines, nights, moreNights, photos, accentHue
    }
    private enum AlbumKeys: String, CodingKey { case title, year, coverUrl }
    private enum PhotoKeys: String, CodingKey { case url, caption, fx, fy, thumb, artist, city, song }
    private enum BoxKeys: String, CodingKey { case x, y, w, h }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        title = try c.decode(String.self, forKey: .title)
        artist = try c.decode(String.self, forKey: .artist)
        screenName = (try? c.decode(String.self, forKey: .screen)) ?? "unknown"
        count = try? c.decode(Count.self, forKey: .count)
        headline = (try? c.decode(String.self, forKey: .headline)) ?? ""
        lines = (try? c.decode([String].self, forKey: .lines)) ?? []
        // One night at a time, so a single malformed night doesn't drop the rest.
        nights = ((try? c.decode([Lenient<Night>].self, forKey: .nights)) ?? []).compactMap(\.value)
        moreNights = (try? c.decode(Int.self, forKey: .moreNights)) ?? 0
        accentHue = (try? c.decode(Double.self, forKey: .accentHue)) ?? 260

        if let a = try? c.nestedContainer(keyedBy: AlbumKeys.self, forKey: .album),
           let albumTitle = try? a.decode(String.self, forKey: .title) {
            album = Album(
                title: albumTitle,
                year: try? a.decode(String.self, forKey: .year),
                coverURL: httpsURL(try? a.decode(String.self, forKey: .coverUrl))
            )
        } else {
            album = nil
        }

        var list: [Photo] = []
        if var items = try? c.nestedUnkeyedContainer(forKey: .photos) {
            while !items.isAtEnd {
                guard let p = try? items.nestedContainer(keyedBy: PhotoKeys.self) else { break }
                if let url = httpsURL(try? p.decode(String.self, forKey: .url)) {
                    list.append(Photo(
                        url: url,
                        caption: (try? p.decode(String.self, forKey: .caption)) ?? "",
                        fx: Self.unit(try? p.decode(Double.self, forKey: .fx)),
                        fy: Self.unit(try? p.decode(Double.self, forKey: .fy)),
                        thumb: Self.box(try? p.nestedContainer(keyedBy: BoxKeys.self, forKey: .thumb)),
                        artist: try? p.decode(String.self, forKey: .artist),
                        city: try? p.decode(String.self, forKey: .city),
                        song: try? p.decode(String.self, forKey: .song)
                    ))
                }
            }
        }
        photos = list
    }

    /// A box inside the image, or nil: anything else would draw the wrong part of the photo.
    private static func box(_ b: KeyedDecodingContainer<BoxKeys>?) -> CGRect? {
        guard let b,
              let x = try? b.decode(Double.self, forKey: .x), let y = try? b.decode(Double.self, forKey: .y),
              let w = try? b.decode(Double.self, forKey: .w), let h = try? b.decode(Double.self, forKey: .h),
              [x, y, w, h].allSatisfy(\.isFinite),
              x >= 0, y >= 0, w > 0, h > 0, x + w <= 1.001, y + h <= 1.001 else { return nil }
        return CGRect(x: x, y: y, width: w, height: h)
    }

    private static func unit(_ x: Double?) -> Double {
        guard let x, x.isFinite else { return 0.5 }
        return min(1, max(0, x))
    }
}

/// Records on the shelf, and those played that aren't on it yet.
struct Shelf: Decodable, Equatable, Sendable {
    let count: Int
    /// Unanswered, the next one to ask about first.
    let waiting: [Offer]
    /// The offer to show while its record plays.
    let now: Int?

    var nowOffer: Offer? { waiting.first { $0.id == now } }

    private enum CodingKeys: String, CodingKey { case count, waiting, now }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        count = try c.decode(Int.self, forKey: .count)
        waiting = ((try? c.decode([Lenient<Offer>].self, forKey: .waiting)) ?? []).compactMap(\.value)
        now = try? c.decode(Int.self, forKey: .now)
    }
}

/// A record that was played and isn't on the shelf, with the Worker's guess at what it is.
struct Offer: Decodable, Equatable, Sendable, Identifiable {
    /// One record it might be.
    struct Choice: Equatable, Sendable {
        let title: String
        let year: String?
        /// "Compilation, 1995"
        let note: String
        let coverURL: URL?
        let hue: Double
    }

    struct Option: Decodable, Equatable, Sendable {
        let label: String
        let note: String
        /// Reads after "Got it: ".
        let result: String
    }

    struct Question: Decodable, Equatable, Sendable {
        let text: String
        let options: [Option]
    }

    let id: Int
    let artist: String
    /// "New record? Looks like …"
    let line: String
    let evidence: String
    /// To ask about once its record is over.
    let ask: Bool
    /// The guess, then at most two others. The Worker is answered by position in this list.
    var choices: [Choice]
    /// Tells the guess's versions apart.
    var question: Question?

    private enum CodingKeys: String, CodingKey { case id, title, artist, year, coverUrl, hue, line, evidence, ask, others, question, note }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id)
        artist = (try? c.decode(String.self, forKey: .artist)) ?? ""
        line = (try? c.decode(String.self, forKey: .line)) ?? ""
        evidence = (try? c.decode(String.self, forKey: .evidence)) ?? ""
        ask = (try? c.decode(Bool.self, forKey: .ask)) ?? false
        question = try? c.decode(Question.self, forKey: .question)
        choices = [try Self.choice(c)]
        // All or none: dropping one would shift the positions of the rest.
        if var list = try? c.nestedUnkeyedContainer(forKey: .others) {
            var others: [Choice] = []
            while !list.isAtEnd {
                guard let o = try? list.nestedContainer(keyedBy: CodingKeys.self), let choice = try? Self.choice(o) else {
                    others = []
                    break
                }
                others.append(choice)
            }
            choices += others.prefix(2)
        }
    }

    private static func choice(_ c: KeyedDecodingContainer<CodingKeys>) throws -> Choice {
        Choice(
            title: try c.decode(String.self, forKey: .title),
            year: try? c.decode(String.self, forKey: .year),
            note: (try? c.decode(String.self, forKey: .note)) ?? "",
            coverURL: httpsURL(try? c.decode(String.self, forKey: .coverUrl)),
            hue: (try? c.decode(Double.self, forKey: .hue)) ?? 260
        )
    }
}

/// Decodes an element if it can, or nil, without failing the list it's in.
struct Lenient<T: Decodable>: Decodable {
    let value: T?
    init(from decoder: Decoder) throws { value = try? T(from: decoder) }
}

/// Only https images go on screen.
func httpsURL(_ s: String?) -> URL? {
    guard let s, let url = URL(string: s), url.scheme == "https" else { return nil }
    return url
}
