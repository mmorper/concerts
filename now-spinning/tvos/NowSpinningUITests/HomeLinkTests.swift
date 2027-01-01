import XCTest

/// Choosing a picture on the Apple TV's home screen.
@MainActor
final class HomeLinkTests: RemoteTestCase {
    func testOpensARecord() {
        launch("idle")
        see("What should we play?")
        app.open(HomeLink.record(id: 36).url)
        see("We've seen them twice")
        shot("30-from-home-record")
        press(.menu)
        see("What should we play?")
    }

    func testReadsItsOwnLinks() throws {
        for link in [HomeLink.recap(month: "2026-12"), .record(id: 36)] {
            XCTAssertEqual(HomeLink(link.url), link)
        }
        for other in ["nowspinning://record/abc", "nowspinning://recap", "nowspinning://else/1", "https://recap/2026-12"] {
            XCTAssertNil(HomeLink(try XCTUnwrap(URL(string: other))), other)
        }
    }
}
