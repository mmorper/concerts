import XCTest

/// What's on while nothing plays: three records to choose from, and the whole shelf.
@MainActor
final class RestingTests: RemoteTestCase {
    func testChoosesFromThree() {
        launch("idle")
        see("What should we play?")
        shot("10-suggestions")
        let first = focused
        XCTAssertTrue(first.contains("Seen on this day in 2023"), first)
        press(.right)
        XCTAssertTrue(focused.contains("Seeing them June 23"), focused)
        press(.left)
        XCTAssertEqual(focused, first)
        press(.select)
        see("We've seen them twice")
        shot("11-look")
        press(.menu)
        see("What should we play?")
        XCTAssertEqual(focused, first)
    }

    func testShowsThreeMore() {
        launch("idle")
        see("What should we play?")
        let first = focused
        press(.down)
        XCTAssertEqual(focused, "Show three more")
        press(.select)
        XCTAssertEqual(focused, "Show three more")
        press(.up)
        XCTAssertNotEqual(focused, first)
        shot("12-three-more")
    }

    func testBrowsesTheShelf() {
        launch("idle")
        see("What should we play?")
        press(.down)
        press(.right)
        XCTAssertEqual(focused, "Browse your records")
        press(.select)
        XCTAssertEqual(focused, "Second Story, Amber Avenue")
        shot("13-shelf-start")
        for _ in 0..<5 { press(.right) }
        XCTAssertEqual(focused, "Barometer, Bright Weather")
        shot("14-shelf")
        press(.left)
        XCTAssertEqual(focused, "Small Hours, Clara Bellweather")
        // Up is the letter he's in, and Down is the record he left.
        press(.up)
        XCTAssertEqual(focused, "B")
        press(.down)
        XCTAssertEqual(focused, "Small Hours, Clara Bellweather")
        press(.up)
        press(.right)
        XCTAssertEqual(focused, "C")
        shot("15-letters")
        press(.down)
        XCTAssertEqual(focused, "Candlepower, Cellar Door")
        press(.select)
        see("Never seen them live. Yet.")
        // Back goes one step at a time, to where he was.
        press(.menu)
        XCTAssertEqual(focused, "Candlepower, Cellar Door")
        press(.menu)
        see("What should we play?")
        XCTAssertEqual(focused, "Browse your records")
    }

    func testReachesTheLastRecordFromTheLetters() {
        launch("idle")
        see("What should we play?")
        press(.down)
        press(.right)
        press(.select)
        press(.up)
        XCTAssertEqual(focused, "A")
        // Letters with nothing under them are passed over.
        for _ in 0..<25 { press(.right) }
        XCTAssertEqual(focused, "#")
        press(.select)
        XCTAssertEqual(focused, "Landing, 99 Steps")
        press(.right)
        XCTAssertEqual(focused, "Landing, 99 Steps")
        shot("16-shelf-end")
    }
}
