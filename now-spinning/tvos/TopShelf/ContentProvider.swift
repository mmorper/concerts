import TVServices

/// What the Apple TV's home screen shows above the apps while Now Spinning has focus in the top row:
/// the newest recap, and three records to play.
///
/// It runs apart from the app, so it asks the Worker itself, with the same display token. With
/// nothing to show, tvOS falls back to the app's own Top Shelf picture.
final class ContentProvider: TVTopShelfContentProvider {
    override func loadTopShelfContent(completionHandler: @escaping ((any TVTopShelfContent)?) -> Void) {
        Task {
            async let recaps = Self.get("recaps", as: RecapList.self)
            async let library = Self.get("library", as: RecordLibrary.Contents.self)
            let sections = await [Self.recapSection(recaps?.recaps ?? []), Self.recordSection(library)].compactMap { $0 }
            completionHandler(sections.isEmpty ? nil : TVTopShelfSectionedContent(sections: sections))
        }
    }

    private typealias Section = TVTopShelfItemCollection<TVTopShelfSectionedItem>

    private static func recapSection(_ recaps: [Recap]) -> Section? {
        guard let newest = recaps.max(by: { $0.month < $1.month }), let poster = newest.poster else { return nil }
        let title = [newest.title, newest.length].compactMap { $0 }.joined(separator: " · ")
        return section("Latest recap", [item(.recap(month: newest.month), title, poster, .hdtv)])
    }

    private static func recordSection(_ library: RecordLibrary.Contents?) -> Section? {
        guard let library else { return nil }
        let byID = Dictionary(library.records.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let items = library.picks.compactMap { pick -> TVTopShelfSectionedItem? in
            guard let record = byID[pick.id], let cover = record.coverURL else { return nil }
            let item = item(.record(id: record.id), "\(record.artist) · \(pick.reason)", cover, .square)
            // The covers come from Discogs, which allows nothing older than six hours on screen.
            item.expirationDate = Date(timeIntervalSinceNow: RecordLibrary.maxAge)
            return item
        }
        return items.isEmpty ? nil : section("What should we play?", Array(items.prefix(3)))
    }

    private static func section(_ title: String, _ items: [TVTopShelfSectionedItem]) -> Section {
        let section = Section(items: items)
        section.title = title
        return section
    }

    private static func item(_ link: HomeLink, _ title: String, _ picture: URL, _ shape: TVTopShelfSectionedItem.ImageShape) -> TVTopShelfSectionedItem {
        let item = TVTopShelfSectionedItem(identifier: link.url.absoluteString)
        item.title = title
        item.imageShape = shape
        item.setImageURL(picture, for: [.screenScale1x, .screenScale2x])
        item.displayAction = TVTopShelfAction(url: link.url)
        item.playAction = TVTopShelfAction(url: link.url)
        return item
    }

    private struct RecapList: Decodable { let recaps: [Recap] }

    private static func get<T: Decodable>(_ path: String, as: T.Type) async -> T? {
        guard let token = Config.displayToken else { return nil }
        var request = URLRequest(url: Config.base.appending(path: "api/now-spinning/\(path)"), cachePolicy: .reloadIgnoringLocalCacheData)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }
}
