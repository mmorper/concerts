import XCTest

/// The new-record questions, driven with the remote as he'd drive them, on the contract's examples
/// (`-demo`, see Demo.swift). Compiling proves little here: focus is what breaks on tvOS.
@MainActor
final class AddToShelfTests: XCTestCase {
    private var app: XCUIApplication!
    private let remote = XCUIRemote.shared

    override func setUp() async throws {
        continueAfterFailure = false
    }

    private func launch(_ demo: String) {
        app = XCUIApplication()
        app.launchArguments = ["-demo", demo]
        app.launch()
    }

    private func see(_ text: String, line: UInt = #line) {
        let found = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(found.waitForExistence(timeout: 10), "“\(text)” isn't on screen", line: line)
        // Focus moves 50 ms after a page appears.
        Thread.sleep(forTimeInterval: 0.6)
    }

    private func press(_ button: XCUIRemote.Button) {
        remote.press(button)
        Thread.sleep(forTimeInterval: 0.6)
    }

    /// Kept with the test results, and in SHOTS_DIR when it's set.
    private func shot(_ name: String) {
        let image = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["SHOTS_DIR"] {
            try? image.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
    }

    func testAddsTheGuessAndUndoesIt() {
        launch("new-record")
        see("Looks like Night Boats")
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
        see("It’ll wait on the idle screen")
        shot("8-not-now")
        see("Harbor")
    }

    func testOpensTheListFromIdle() {
        launch("idle-waiting")
        see("2 records to add to your shelf")
        shot("9-idle")
        press(.select)
        see("Is this the one?")
        press(.menu)
        see("Put a record on.")
        // And Select still works after coming back.
        press(.select)
        see("Is this the one?")
    }
}
