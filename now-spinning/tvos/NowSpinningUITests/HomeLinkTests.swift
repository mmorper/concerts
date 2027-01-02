import XCTest

/// Choosing a picture on the Apple TV's home screen.
@MainActor
final class HomeLinkTests: RemoteTestCase {
    /// A record that isn't among the app's own suggestions, with the reason the home screen gave.
    private let link = HomeLink.record(id: 13, reason: "Seen on a boat in 1999").url

    func testOpensARecord() {
        launch("idle")
        see("What should we play?")
        app.open(link)
        see("Seen on a boat in 1999")
        shot("30-from-home-record")
        press(.menu)
        see("What should we play?")
        XCTAssertTrue(focused.contains("Seen on a boat in 1999"), focused)
    }

    func testOpensARecordOverASong() {
        launch("heard")
        see("Everything Counts")
        app.open(link)
        see("Seen on a boat in 1999")
        XCTAssertTrue(shows("Now playing: Everything Counts"))
        press(.menu)
        Thread.sleep(forTimeInterval: 1)
        XCTAssertFalse(shows("Seen on a boat in 1999"))
        XCTAssertTrue(app.staticTexts["Everything Counts"].exists)
    }

    /// A record started while he was on the home screen. What the app knew from before doesn't count.
    func testWaitsForWhatPlaysNow() {
        launch("idle", with: ["-back", "heard"])
        see("What should we play?")
        press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10) || app.state == .runningBackgroundSuspended)
        Thread.sleep(forTimeInterval: 1)
        // `app.open` would start the app afresh.
        XCUIDevice.shared.system.open(link)
        see("Seen on a boat in 1999")
        Thread.sleep(forTimeInterval: 3)
        XCTAssertTrue(shows("Seen on a boat in 1999"))
        XCTAssertTrue(shows("Now playing: Everything Counts"))
    }
}

/// What a link does, and what the home screen shows, without the screen.
final class HomeScreenTests: XCTestCase {
    private func recap(_ month: String) -> Recap {
        Recap(month: month, title: "Title \(month)", seconds: 105, video: URL(fileURLWithPath: "/"), poster: URL(string: "https://example.com/\(month).jpg"))
    }

    private func library(_ picks: [(Int, String)]) throws -> RecordLibrary.Contents {
        let records: [[String: Any]] = (1...5).map { ["id": $0, "artist": "Act \($0)", "title": "Record \($0)", "letter": "A", "hue": 0, "coverUrl": "https://example.com/\($0).jpg"] }
        let json: [String: Any] = ["records": records, "picks": picks.map { ["id": $0.0, "reason": $0.1] as [String: Any] }]
        return try JSONDecoder().decode(RecordLibrary.Contents.self, from: JSONSerialization.data(withJSONObject: json))
    }

    func testReadsItsOwnLinks() throws {
        for link in [HomeLink.recap(month: "2026-12"), .record(id: 36, reason: "We've seen them 8 times & more?"), .record(id: 36, reason: "")] {
            XCTAssertEqual(HomeLink(link.url), link)
        }
        for other in ["nowspinning://record/abc", "nowspinning://recap", "nowspinning://else/1", "https://recap/2026-12"] {
            XCTAssertNil(HomeLink(try XCTUnwrap(URL(string: other))), other)
        }
    }

    func testWaitsForWhatTheAppDoesntKnowYet() throws {
        let records = try library([]).records
        let december = HomeLink.recap(month: "2026-12")
        // Just back: whether a record plays isn't known.
        XCTAssertEqual(december.step(isIdle: nil, recaps: [recap("2026-12")], records: records), .wait)
        // The list is from before the new month.
        XCTAssertEqual(december.step(isIdle: true, recaps: [recap("2026-11")], records: records), .wait)
        XCTAssertEqual(december.step(isIdle: true, recaps: [recap("2026-12")], records: records), .play(recap("2026-12")))
        // A record always wins.
        XCTAssertEqual(december.step(isIdle: false, recaps: [recap("2026-12")], records: records), .drop)

        XCTAssertEqual(HomeLink.record(id: 9, reason: "").step(isIdle: true, recaps: [], records: records), .wait)
        for idle in [true, false] {
            XCTAssertEqual(HomeLink.record(id: 2, reason: "Why").step(isIdle: idle, recaps: [], records: records), .look(records[1], reason: "Why", overSong: !idle))
        }
    }

    func testShowsTheNewestRecapAndThreeRecords() throws {
        let sections = ContentProvider.sections(recaps: [recap("2026-12"), recap("2027-01")], library: try library([(4, "Why"), (2, ""), (1, "C"), (3, "D")]))
        XCTAssertEqual(sections.map(\.title), ["Latest recap", "What should we play?"])
        XCTAssertEqual(sections[0].items.map(\.title), ["Title 2027-01 · 1:45"])
        XCTAssertEqual(sections[0].items.first?.displayAction?.url, HomeLink.recap(month: "2027-01").url)
        XCTAssertEqual(sections[1].items.map(\.title), ["Act 4 · Why", "Act 2", "Act 1 · C"])
        XCTAssertEqual(sections[1].items.first?.displayAction?.url, HomeLink.record(id: 4, reason: "Why").url)
        // With one, tvOS shows the time left and not the title.
        XCTAssertTrue(sections[1].items.allSatisfy { $0.expirationDate == nil })
    }

    /// The app's suggestions are from before, and new ones arrive once the record is open.
    @MainActor
    func testKeepsTheChosenRecordFirst() throws {
        let app = RecordLibrary(base: URL(fileURLWithPath: "/"), token: nil)
        app.show(try library([(1, "A"), (2, "B"), (3, "C")]))
        app.browseOverSong()
        app.recordEnded()
        app.stop()
        app.lookFromHome(app.records[4], reason: "Why", overSong: false)
        app.show(try library([(1, "D"), (2, "E"), (3, "F"), (4, "G")]))
        XCTAssertEqual(app.page, .look(app.records[4], reason: "Why"))
        app.back()
        XCTAssertEqual(app.page, .suggestions)
        XCTAssertEqual(app.suggestions.map(\.reason), ["Why", "D", "E"])
        XCTAssertFalse(app.hasMore)
    }

    /// Once he has played it, or left, it's suggested only if the Worker says so.
    @MainActor
    func testForgetsTheChosenRecord() throws {
        let app = RecordLibrary(base: URL(fileURLWithPath: "/"), token: nil)
        let next = try library([(1, "D"), (2, "E"), (3, "F")])
        // The list was already here, as at a cold start.
        app.show(try library([(1, "A"), (2, "B"), (3, "C")]))
        app.lookFromHome(app.records[4], reason: "Why", overSong: false)
        XCTAssertEqual(app.suggestions.map(\.reason), ["Why", "A", "B"])
        app.close()
        app.show(next)
        XCTAssertEqual(app.suggestions.map(\.reason), ["D", "E", "F"])
        // It was still on its way when the record started, or when he left.
        let leaving: [@MainActor () -> Void] = [{ app.close() }, { app.stop(); app.close() }]
        for leave in leaving {
            app.stop()
            app.lookFromHome(app.records[4], reason: "Why", overSong: false)
            leave()
            app.show(next)
            XCTAssertEqual(app.suggestions.map(\.reason), ["D", "E", "F"])
        }
    }

    func testShowsNothingWithNothing() {
        XCTAssertTrue(ContentProvider.sections(recaps: [], library: nil).isEmpty)
    }
}
