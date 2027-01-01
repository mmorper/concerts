import Foundation

/// What a picture on the Apple TV's home screen opens (TopShelf/ContentProvider.swift).
enum HomeLink: Equatable {
    case recap(month: String)
    case record(id: Int)

    static let scheme = "nowspinning"

    init?(_ url: URL) {
        guard url.scheme == Self.scheme else { return nil }
        let name = url.lastPathComponent
        switch url.host() {
        case "recap" where !name.isEmpty: self = .recap(month: name)
        case "record": if let id = Int(name) { self = .record(id: id) } else { return nil }
        default: return nil
        }
    }

    var url: URL {
        switch self {
        case .recap(let month): URL(string: "\(Self.scheme)://recap/\(month)")!
        case .record(let id): URL(string: "\(Self.scheme)://record/\(id)")!
        }
    }
}
