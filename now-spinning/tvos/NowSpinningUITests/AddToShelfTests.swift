import XCTest

/// The new-record questions.
@MainActor
final class AddToShelfTests: RemoteTestCase {
    func testAddsTheGuessAndUndoesIt() {
        launch("new-record")
        see("Looks like Night Boats")
        see("Add to collection")
        XCTAssertFalse(shows("Press Select"))
        shot("1-now-playing")
        press(.select)
        see("Is this the one?")
        shot("2-offer")
        press(.select)
        see("Record 101")
        Thread.sleep(forTimeInterval: 1)
        shot("3-done")
        press(.right)
        press(.select)
        see("Is this the one?")
        press(.menu)
        see("Looks like Night Boats")
    }

    func testAsksWhichVersion() {
        launch("new-record")
        see("Looks like Night Boats")
        press(.select)
        see("Is this the one?")
        press(.right)
        press(.select)
        see("What’s off?")
        shot("4-off")
        press(.down)
        press(.select)
        see("How old is your copy?")
        shot("5-version")
        press(.down)
        press(.select)
        see("Got it: a later reissue.")
        shot("6-settled")
        press(.select)
        see("Record 101")
    }

    func testPicksAnotherRecord() {
        launch("new-record")
        see("Looks like Night Boats")
        press(.select)
        see("Is this the one?")
        press(.right)
        press(.select)
        see("What’s off?")
        press(.select)
        see("Which record is it?")
        shot("7-others")
        // Back goes one step at a time.
        press(.menu)
        see("What’s off?")
        press(.select)
        see("Which record is it?")
        press(.right)
        press(.select)
        see("This one, then?")
        see("Weathervane")
    }

    func testNotNowReturnsToTheSong() {
        launch("new-record")
        see("Looks like Night Boats")
        press(.select)
        see("Is this the one?")
        press(.right)
        press(.right)
        press(.select)
        see("We’ll ask again next time it plays")
        shot("8-not-now")
        see("Harbor")
    }

    func testAsksOnceTheRecordIsOver() {
        launch("idle-waiting")
        see("Add this to your collection?")
        see("Night Boats")
        shot("9-question")
        // Not now: it moves on to the next one. Back leaves that one too.
        press(.right)
        press(.select)
        see("Салют")
        press(.menu)
        see("What should we play?")
        // And it isn't asked again.
        press(.select)
        press(.menu)
        see("What should we play?")
        XCTAssertFalse(shows("Add this to your collection?"))
    }

    func testBackLeavesAllTheQuestions() {
        launch("idle-waiting")
        see("Add this to your collection?")
        press(.menu)
        see("What should we play?")
        Thread.sleep(forTimeInterval: 2)
        XCTAssertFalse(shows("Add this to your collection?"))
    }
}
