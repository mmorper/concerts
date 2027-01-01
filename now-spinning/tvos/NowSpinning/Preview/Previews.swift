import SwiftUI

// One preview per state in test/fixtures/now-spinning-states.json. Compare each with its
// screenshot in docs/specs/implemented/global-now-spinning/screens/ (the spec's Screen states section
// maps them). A name missing from the file shows the idle screen.

#Preview("heard") { StageView(display: Fixtures.display("heard")) }
#Preview("heard, mirrored") { StageView(display: Fixtures.display("heard", flipped: true)) }
#Preview("heard-medley") { StageView(display: Fixtures.display("heard-medley")) }
#Preview("seen-cover") { StageView(display: Fixtures.display("seen-cover")) }
#Preview("seen") { StageView(display: Fixtures.display("seen")) }
#Preview("seen-near") { StageView(display: Fixtures.display("seen-near")) }
#Preview("seen-maybe") { StageView(display: Fixtures.display("seen-maybe")) }
#Preview("cover-of-this") { StageView(display: Fixtures.display("cover-of-this")) }
#Preview("covers") { StageView(display: Fixtures.display("covers")) }
#Preview("none") { StageView(display: Fixtures.display("none")) }
#Preview("unknown") { StageView(display: Fixtures.display("unknown")) }
#Preview("idle") { StageView(display: Fixtures.display("idle")) }
#Preview("idle-offline") { StageView(display: Fixtures.display("idle-offline")) }
#Preview("idle-recognition") { StageView(display: Fixtures.display("idle-recognition")) }
#Preview("gap (faded)") { StageView(display: Fixtures.display("gap")) }
#Preview("unmatched") { StageView(display: Fixtures.display("unmatched")) }
#Preview("idle, recap ready") { StageView(display: Fixtures.display("idle"), recapReady: "December 2026 recap is ready · press Play") }
#Preview("new-record") {
    let display = Fixtures.display("new-record")
    StageView(display: display, newRecord: display.shelf?.nowOffer?.line)
}
#Preview("photos, choosing") {
    let browser = PhotoBrowser()
    StageView(display: Fixtures.display("seen-cover"), browser: browser)
        .task { browser.wake() }
}
#Preview("photos, one open") {
    let browser = PhotoBrowser()
    StageView(display: Fixtures.display("seen-cover"), browser: browser)
        .task { browser.wake(); browser.open() }
}
#Preview("what should we play") { RestingView(library: Fixtures.library(), recaps: Fixtures.recaps(), page: .suggestions, nowPlaying: nil, line: nil, isActive: true) { _ in } }
#Preview("browse your records") {
    let library = Fixtures.library()
    RestingView(library: library, recaps: Fixtures.recaps(), page: library.page, nowPlaying: nil, line: nil, isActive: true) { _ in }
        .onAppear { library.open(.shelf) }
}
#Preview("the recaps") {
    let library = Fixtures.library()
    RestingView(library: library, recaps: Fixtures.recaps(), page: library.page, nowPlaying: nil, line: nil, isActive: true) { _ in }
        .onAppear { library.open(.recaps) }
}
#Preview("add to the shelf") {
    let desk = ShelfDesk { _, _ in .ok(count: 101, canUndo: true) }
    AddToShelf(desk: desk, isPlaying: false)
        .onAppear { if let offer = Fixtures.all["new-record"]?.shelf?.nowOffer { desk.open(offer, fromIdle: false) } }
}
