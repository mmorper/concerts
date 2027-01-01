import XCTest

/// What's on while nothing plays: three records to choose from, the whole shelf, and the tabs above them.
@MainActor
final class RestingTests: RemoteTestCase {
    /// From the three records, by the tabs.
    private func openShelf() {
        press(.up)
        XCTAssertEqual(focused, "Pick a record")
        press(.right)
        XCTAssertEqual(focused, "All records")
        press(.down)
    }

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
        let first = focused
        openShelf()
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
        XCTAssertEqual(focused, first)
    }

    func testMovesAlongTheTabs() {
        launch("idle")
        see("What should we play?")
        press(.right)
        press(.right)
        let third = focused
        // Up is the tab he's in, from wherever he is, and Down is the record he left.
        press(.up)
        XCTAssertEqual(focused, "Pick a record")
        press(.down)
        XCTAssertEqual(focused, third)
        press(.up)
        press(.right)
        XCTAssertEqual(focused, "All records")
        shot("20-browse-tab")
        press(.select)
        XCTAssertEqual(focused, "Second Story, Amber Avenue")
        // The search is between the letters and the tabs.
        press(.up)
        press(.up)
        XCTAssertEqual(focused, "Search")
        press(.up)
        XCTAssertEqual(focused, "All records")
        press(.menu)
        see("What should we play?")
        XCTAssertEqual(focused, third)
    }

    func testBrowsesWhileARecordPlays() {
        launch("seen-cover,cover-of-this,idle")
        see("Only a Lad")
        press(.up)
        XCTAssertEqual(focused, "Second Story, Amber Avenue")
        XCTAssertTrue(shows("Now playing: Only a Lad"))
        shot("17-shelf-over-song")
        press(.right)
        let open = focused
        press(.select)
        shot("18-look-over-song")
        // Back goes one step at a time, to the song.
        press(.menu)
        XCTAssertEqual(focused, open)
        press(.menu)
        XCTAssertFalse(shows("Now playing:"))
        press(.up)
        XCTAssertEqual(focused, open)
        // The next song leaves it open, and so does the end of the record.
        XCTAssertTrue(app.staticTexts["Now playing: Let's Dance · David Bowie"].waitForExistence(timeout: 25))
        XCTAssertEqual(focused, open)
        XCTAssertTrue(app.staticTexts["Now playing: Let's Dance · David Bowie"].waitForNonExistence(timeout: 25))
        XCTAssertEqual(focused, open)
        press(.menu)
        see("What should we play?")
    }

    func testBrowsesFromThePhotosAndClosesForANewRecord() {
        launch("seen-cover,idle,heard")
        see("Only a Lad")
        press(.right)
        press(.up)
        press(.up)
        XCTAssertEqual(focused, "Second Story, Amber Avenue")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Now playing:'")).firstMatch.waitForNonExistence(timeout: 25))
        XCTAssertEqual(focused, "Second Story, Amber Avenue")
        XCTAssertTrue(app.staticTexts["Everything Counts"].waitForExistence(timeout: 25))
        Thread.sleep(forTimeInterval: 1)
        XCTAssertFalse(app.buttons["Second Story, Amber Avenue"].exists)
        // The song has the remote.
        press(.up)
        XCTAssertTrue(shows("Now playing: Everything Counts"))
    }

    func testGoesBackToTheSongWhenLeftAlone() {
        launch("seen-cover", patience: 6)
        see("Only a Lad")
        press(.up)
        Thread.sleep(forTimeInterval: 3)
        // Each press starts the wait again.
        press(.right)
        Thread.sleep(forTimeInterval: 3)
        XCTAssertTrue(shows("Now playing: Only a Lad"))
        Thread.sleep(forTimeInterval: 5)
        XCTAssertFalse(shows("Now playing:"))
        // The song has the remote.
        press(.up)
        XCTAssertTrue(shows("Now playing: Only a Lad"))
    }

    func testSearches() {
        launch("idle")
        see("What should we play?")
        openShelf()
        // Up is the letter he's in, and Up again is the search.
        press(.up)
        press(.up)
        XCTAssertEqual(focused, "Search")
        shot("19-search-button")
        press(.right)
        XCTAssertEqual(focused, "A")
        press(.left)
        press(.select)
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 1)
        shot("30-search")
        field.typeText("harbor")
        // By artist, by title and by song.
        see("Breakwater, Glass Harbor")
        XCTAssertTrue(shows("Harbor Lights, The Paper Lanterns"))
        XCTAssertTrue(shows("Night Boats, The Paper Lanterns. Has “Harbor”"))
        // Not a record that doesn't match. (The shelf underneath still counts as there, but this one is off its end.)
        XCTAssertFalse(shows("Landing, 99 Steps"))
        shot("31-search-results")
        // Down lands on the result nearest the key he was on.
        press(.down)
        if focused != "Breakwater, Glass Harbor" { press(.left) }
        XCTAssertEqual(focused, "Breakwater, Glass Harbor")
        press(.right)
        XCTAssertEqual(focused, "Low Tide, Glass Harbor")
        press(.select)
        see("Low Tide")
        XCTAssertEqual(focused, "Low Tide, Glass Harbor")
        XCTAssertFalse(app.searchFields.firstMatch.exists)
        shot("32-found")
        // Menu leaves the search where he was.
        press(.up)
        press(.up)
        press(.select)
        XCTAssertTrue(app.searchFields.firstMatch.waitForExistence(timeout: 10))
        press(.menu)
        XCTAssertTrue(app.searchFields.firstMatch.waitForNonExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 0.6)
        XCTAssertEqual(focused, "Low Tide, Glass Harbor")
    }

    func testSearchStaysOpenOverSongsAndClosesForANewRecord() {
        launch("seen-cover,cover-of-this,idle,heard")
        see("Only a Lad")
        press(.up)
        press(.up)
        press(.up)
        press(.select)
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 1)
        field.typeText("salyut")
        see("Салют, Northern Post")
        // Through the next song and the end of the record.
        Thread.sleep(forTimeInterval: 32)
        XCTAssertTrue(field.exists)
        XCTAssertTrue(shows("Салют, Northern Post"))
        XCTAssertTrue(field.waitForNonExistence(timeout: 40))
        see("Everything Counts")
    }

    func testReachesTheLastRecordFromTheLetters() {
        launch("idle")
        see("What should we play?")
        openShelf()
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
