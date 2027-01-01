import XCTest

/// The recaps' tab: the newest one large, and every month below it.
@MainActor
final class RecapsTests: RemoteTestCase {
    private func openRecaps() {
        see("What should we play?")
        press(.up)
        press(.right)
        press(.right)
        XCTAssertEqual(focused, "Recaps, one new")
        see("Your month in records")
    }

    func testFindsEveryMonth() {
        launch("idle")
        see("What should we play?")
        let first = focused
        openRecaps()
        see("March")
        shot("21-recaps-tab")
        press(.down)
        XCTAssertEqual(focused, "Watch February 2027")
        shot("22-recaps")
        press(.down)
        XCTAssertEqual(focused, "January 2027, new")
        press(.right)
        XCTAssertEqual(focused, "February 2027, new")
        // The month to come can't be chosen.
        press(.right)
        XCTAssertEqual(focused, "February 2027, new")
        shot("23-recaps-months")
        press(.down)
        XCTAssertEqual(focused, "December 2026, new")
        shot("24-recaps-last-year")
        press(.up)
        press(.up)
        XCTAssertEqual(focused, "Watch February 2027")
        press(.up)
        XCTAssertEqual(focused, "Recaps, one new")
        press(.menu)
        see("What should we play?")
        XCTAssertEqual(focused, first)
    }

    /// What's on screen of the month to come.
    private func frame(of month: String) -> CGRect {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ AND NOT label CONTAINS '2027'", month)).firstMatch.frame
    }

    func testKeepsTheMonthToComeInView() {
        launch("idle", with: ["-recaps", "2027-06"])
        openRecaps()
        see("July")
        XCTAssertLessThanOrEqual(frame(of: "July").maxX, 1920)
        press(.down)
        press(.down)
        // Back along the year, and to its end again.
        while focused != "January 2027, new" {
            let before = focused
            press(.left)
            guard focused != before else { return XCTFail("stuck at \(before)") }
        }
        for _ in 0..<5 { press(.right) }
        XCTAssertEqual(focused, "June 2027, new")
        XCTAssertLessThanOrEqual(frame(of: "July").maxX, 1920)
        shot("25-recaps-june")
    }

    /// The first recap of all: next year's first month stands beside it.
    func testStartsNextYearBesideDecember() {
        launch("idle", with: ["-recaps", "2026-12"])
        see("What should we play?")
        press(.up)
        press(.right)
        press(.right)
        see("January")
        XCTAssertTrue(app.staticTexts["2027"].exists)
        shot("26-recaps-december")
    }

    func testDropsTheDotOnceWatched() {
        launch("idle", with: ["-watched", "YES"])
        see("What should we play?")
        press(.up)
        press(.right)
        press(.right)
        XCTAssertEqual(focused, "Recaps")
        press(.down)
        XCTAssertEqual(focused, "Watch again February 2027")
    }

    func testHasNoTabWithoutRecaps() {
        launch("idle", with: ["-recaps", "none"])
        see("What should we play?")
        press(.up)
        XCTAssertEqual(focused, "Pick a record")
        XCTAssertFalse(app.buttons["Recaps"].exists)
        XCTAssertFalse(app.buttons["Recaps, one new"].exists)
    }

    /// With no records to suggest there are no tabs, and Up opens the recaps.
    func testOpensWithUpWithoutRecords() {
        launch("idle", with: ["-records", "none"])
        see("recap is ready")
        press(.up)
        see("Your month in records")
        XCTAssertEqual(focused, "Watch February 2027")
        XCTAssertFalse(app.buttons["Pick a record"].exists)
        press(.menu)
        see("recap is ready")
    }

    func testClosesForARecord() {
        launch("idle,heard")
        openRecaps()
        press(.down)
        XCTAssertTrue(app.staticTexts["Everything Counts"].waitForExistence(timeout: 30))
        Thread.sleep(forTimeInterval: 1)
        XCTAssertFalse(shows("Your month in records"))
        XCTAssertFalse(app.buttons["Pick a record"].exists)
        // Up is his records, and there are no tabs over a song.
        press(.up)
        XCTAssertEqual(focused, "Second Story, Amber Avenue")
        XCTAssertFalse(app.buttons["All records"].exists)
    }
}

/// What the page says of the month to come, without the screen.
final class ComingRecapTests: XCTestCase {
    private func coming(after month: String, on today: DateComponents) throws -> ComingRecap {
        let calendar = Calendar(identifier: .gregorian)
        let recap = Recap(month: month, title: "", seconds: nil, video: URL(fileURLWithPath: "/"), poster: nil)
        return try XCTUnwrap(ComingRecap(after: recap, today: XCTUnwrap(calendar.date(from: today)), calendar: calendar))
    }

    func testArrivesOnTheFirstOfTheMonthAfter() throws {
        let january = try coming(after: "2026-12", on: DateComponents(year: 2027, month: 1, day: 1))
        XCTAssertEqual(january.year, "2027")
        XCTAssertEqual(january.monthName, "January")
        XCTAssertEqual(january.arrives, "Arrives February 1")
        let december = try coming(after: "2027-11", on: DateComponents(year: 2027, month: 12, day: 5))
        XCTAssertEqual(december.year, "2027")
        XCTAssertEqual(december.arrives, "Arrives January 1")
    }

    func testIsSoonWhenLate() throws {
        XCTAssertEqual(try coming(after: "2026-12", on: DateComponents(year: 2027, month: 2, day: 1, hour: 23)).arrives, "Arrives February 1")
        XCTAssertEqual(try coming(after: "2026-12", on: DateComponents(year: 2027, month: 2, day: 2)).arrives, "Coming soon")
    }
}
