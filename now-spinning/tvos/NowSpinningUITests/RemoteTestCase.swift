import XCTest

/// Drives the app with the remote as he'd drive it, on the contract's examples (`-demo`, see
/// Demo.swift). Compiling proves little here: focus is what breaks on tvOS.
@MainActor
class RemoteTestCase: XCTestCase {
    private(set) var app: XCUIApplication!
    let remote = XCUIRemote.shared

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func launch(_ demo: String, patience: Int? = nil, with more: [String] = []) {
        app = XCUIApplication()
        app.launchArguments = ["-demo", demo] + (patience.map { ["-patience", String($0)] } ?? []) + more
        app.launch()
    }

    func see(_ text: String, line: UInt = #line) {
        let found = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(found.waitForExistence(timeout: 10), "“\(text)” isn't on screen", line: line)
        // Focus moves 50 ms after a page appears.
        Thread.sleep(forTimeInterval: 0.6)
    }

    /// The button with focus.
    var focused: String {
        app.buttons.matching(NSPredicate(format: "hasFocus == true")).firstMatch.label
    }

    func shows(_ text: String) -> Bool {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch.exists
    }

    func press(_ button: XCUIRemote.Button) {
        remote.press(button)
        Thread.sleep(forTimeInterval: 0.6)
    }

    /// Kept with the test results, and in SHOTS_DIR when it's set.
    func shot(_ name: String) {
        let image = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["SHOTS_DIR"] {
            try? image.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
    }
}
