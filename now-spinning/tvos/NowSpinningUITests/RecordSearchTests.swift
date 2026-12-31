import XCTest

/// What a search finds, without the screen.
final class RecordSearchTests: XCTestCase {
    private func record(_ id: Int, _ artist: String, _ title: String, songs: [String] = [], also: [String] = []) throws -> ShelfRecord {
        let json: [String: Any] = ["id": id, "artist": artist, "title": title, "letter": "A", "hue": 0, "songs": songs, "also": also]
        return try JSONDecoder().decode(ShelfRecord.self, from: JSONSerialization.data(withJSONObject: json))
    }

    private func finds(_ query: String, _ artist: String, _ title: String = "Untitled", songs: [String] = [], also: [String] = []) throws -> Bool {
        try !RecordSearch([record(1, artist, title, songs: songs, also: also)]).hits(query).isEmpty
    }

    func testFindsAnActByAnyOfItsNames() throws {
        for q in ["beat", "the beat", "The Beat", "english beat", "The English Beat", "the engl"] {
            XCTAssertTrue(try finds(q, "The Beat", also: ["englishbeat"]), q)
        }
        XCTAssertTrue(try finds("yazoo", "Yaz", also: ["yazoo"]))
        XCTAssertTrue(try finds("Orchestral Manoeuvres in the Dark", "OMD", also: ["orchestralmanoeuvresindark"]))
        XCTAssertTrue(try finds("the talking heads", "Talking Heads"))
        XCTAssertTrue(try finds("the the", "The The"))
    }

    func testForgivesSpelling() throws {
        XCTAssertTrue(try finds("echo and the bunnymen", "Echo & The Bunnymen"))
        XCTAssertTrue(try finds("acdc", "AC/DC"))
        XCTAssertTrue(try finds("ac dc", "AC/DC"))
        XCTAssertTrue(try finds("rem", "R.E.M."))
        XCTAssertTrue(try finds("aha", "a-ha"))
        XCTAssertTrue(try finds("husker du", "Hüsker Dü"))
        XCTAssertTrue(try finds("mo", "Mø"))
        XCTAssertTrue(try finds("dont stop", "Someone", songs: ["Don’t Stop"]))
        XCTAssertTrue(try finds("beat one", "The Beat", "One"))
    }

    func testFindsNothingForNothing() throws {
        for q in ["", "  ", "&", "eat"] { XCTAssertFalse(try finds(q, "The Beat"), q) }
    }

    func testPutsActsBeforeTitlesBeforeSongs() throws {
        let hits = RecordSearch([
            try record(1, "Someone", "One", songs: ["Harbor", "Harbor Road"]),
            try record(2, "Someone", "Harbor Lights", songs: ["Harbor"]),
            try record(3, "Glass Harbor", "Two"),
        ]).hits("harbor")
        XCTAssertEqual(hits.map(\.id), [3, 2, 1])
        XCTAssertEqual(hits.map(\.song), [nil, nil, "Harbor"])
    }
}
