import XCTest

/// The photos from the nights behind the song.
@MainActor
final class PhotosTests: RemoteTestCase {
    /// Among the thumbnails.
    private var isChoosing: Bool {
        app.buttons.matching(NSPredicate(format: "hasFocus == true AND label BEGINSWITH 'Photo '")).firstMatch.exists
    }

    func testLooksThroughThePhotos() {
        launch("seen-cover")
        see("Only a Lad")
        shot("20-photos-resting")
        press(.right)
        // The photos turn by themselves, so the first press may land on any of them.
        XCTAssertTrue(focused.hasSuffix(" of 7"), focused)
        for _ in 1..<7 { press(.left) }
        XCTAssertEqual(focused, "Photo 1 of 7")
        press(.right)
        XCTAssertEqual(focused, "Photo 2 of 7")
        press(.right)
        XCTAssertEqual(focused, "Photo 3 of 7")
        shot("21-photos-choosing")
        press(.select)
        see("Song 19 of 21 that night")
        XCTAssertTrue(shows("Silver Spring"))
        XCTAssertTrue(app.staticTexts["3 of 7"].exists)
        Thread.sleep(forTimeInterval: 2)
        shot("22-photo-open")
        press(.right)
        XCTAssertTrue(app.staticTexts["4 of 7"].exists)
        // It stops at the end.
        for _ in 1..<6 { press(.right) }
        XCTAssertTrue(app.staticTexts["7 of 7"].exists)
        // An earlier night, with its own details.
        XCTAssertTrue(shows("Song 20 of 30 that night"))
        Thread.sleep(forTimeInterval: 2)
        shot("23-photo-last")
        // Back, to the thumbnail of the photo he got to, then to the song.
        press(.menu)
        XCTAssertEqual(focused, "Photo 7 of 7")
        shot("24-photos-end-of-row")
        press(.menu)
        XCTAssertFalse(isChoosing)
        // And from there Back still leaves the app.
        press(.menu)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10) || app.state == .runningBackgroundSuspended)
    }

    func testBesideAddToCollection() {
        launch("new-record-photos")
        see("Add to collection")
        press(.down)
        XCTAssertTrue(isChoosing)
        shot("25-photos-beside-the-offer")
        press(.up)
        XCTAssertFalse(isChoosing)
        press(.select)
        see("Is this the one?")
        press(.menu)
        see("Add to collection")
        press(.left)
        XCTAssertTrue(isChoosing)
    }

    func testStaysOnThePhotoWhenTheNextSongHasItToo() {
        launch("heard,seen,idle")
        see("Everything Counts")
        press(.right)
        press(.select)
        see("Song 7 of 23 that night")
        // The same night's photo, with a song that wasn't played.
        XCTAssertTrue(app.staticTexts["Playing now"].waitForExistence(timeout: 25))
        XCTAssertTrue(app.staticTexts["1 of 1"].exists)
        shot("26-photo-next-song")
        // The record is over.
        XCTAssertTrue(app.staticTexts["What should we play?"].waitForExistence(timeout: 25))
    }

    func testClosesWhenTheNextSongHasOtherPhotos() {
        launch("seen-cover,cover-of-this")
        see("Only a Lad")
        press(.right)
        press(.select)
        see("that night")
        XCTAssertTrue(app.staticTexts["Let's Dance"].waitForExistence(timeout: 25))
        Thread.sleep(forTimeInterval: 1)
        XCTAssertFalse(shows("that night"))
        XCTAssertFalse(isChoosing)
        // The song has the remote again.
        press(.right)
        XCTAssertTrue(isChoosing)
    }

    func testLetsGoWhenLeftAlone() {
        launch("seen-cover")
        see("Only a Lad")
        press(.left)
        XCTAssertTrue(isChoosing)
        Thread.sleep(forTimeInterval: 17)
        XCTAssertFalse(isChoosing)
    }
}
