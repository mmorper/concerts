import Foundation

/// Where the Worker is, and the tokens for it. Shared with the Top Shelf extension, which has its own Info.plist.
enum Config {
    static let base = URL(string: "https://concerts.morperhaus.org")!

    /// From Secrets.xcconfig, through Info.plist. Hex only, as `openssl rand -hex 32` makes it.
    static var displayToken: String? { token("NowSpinningDisplayToken") }
    /// Lets the remote answer about new records. Without it, the app never asks.
    static var shelfToken: String? { token("NowSpinningShelfToken") }

    private static func token(_ key: String) -> String? {
        guard let t = Bundle.main.object(forInfoDictionaryKey: key) as? String,
              t.range(of: "^[0-9a-fA-F]{16,256}$", options: .regularExpression) != nil else { return nil }
        return t
    }
}
