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
