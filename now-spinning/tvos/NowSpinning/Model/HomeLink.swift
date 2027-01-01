import Foundation

/// What a picture on the Apple TV's home screen opens (TopShelf/ContentProvider.swift).
enum HomeLink: Equatable {
    case recap(month: String)
    /// `reason` is why it was suggested there. The app has suggestions of its own.
    case record(id: Int, reason: String)

    static let scheme = "nowspinning"

    init?(_ url: URL) {
        guard url.scheme == Self.scheme else { return nil }
        let name = url.lastPathComponent
        switch url.host() {
        case "recap" where !name.isEmpty:
            self = .recap(month: name)
        case "record":
            guard let id = Int(name) else { return nil }
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
            self = .record(id: id, reason: items?.first { $0.name == "reason" }?.value ?? "")
        default: return nil
        }
    }

    var url: URL {
        var parts = URLComponents()
        parts.scheme = Self.scheme
        switch self {
        case .recap(let month):
            parts.host = "recap"
            parts.path = "/\(month)"
        case .record(let id, let reason):
            parts.host = "record"
            parts.path = "/\(id)"
            parts.queryItems = [URLQueryItem(name: "reason", value: reason)]
        }
        return parts.url!
    }

    enum Step: Equatable {
        /// The app has just opened or come back, and what it knows may be old.
        case wait
        /// A recap never plays over a record.
        case drop
        case play(Recap)
        case look(ShelfRecord, reason: String, overSong: Bool)
    }

    /// What to do now. `isIdle` is nil until the Worker has said whether a record plays. What isn't in a list
    /// may be in the next one, so it's waited for.
    func step(isIdle: Bool?, recaps: [Recap], records: [ShelfRecord]) -> Step {
        guard let isIdle else { return .wait }
        switch self {
        case .recap(let month):
            guard isIdle else { return .drop }
            return recaps.first { $0.month == month }.map { .play($0) } ?? .wait
        case .record(let id, let reason):
            return records.first { $0.id == id }.map { .look($0, reason: reason, overSong: !isIdle) } ?? .wait
        }
    }
}
