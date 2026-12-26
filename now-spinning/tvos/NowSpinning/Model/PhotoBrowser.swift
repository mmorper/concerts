import Foundation
import Observation

/// Where he is among the photos of the nights behind the song that's playing: the thumbnails turn by
/// themselves, he is moving along them, or one is on the whole screen.
@MainActor
@Observable
final class PhotoBrowser {
    enum Mode { case resting, choosing, open }

    /// Without a press, a photo gives the record's screen back after this long (OLED care), and the
    /// thumbnails settle.
    static let openPatience: Duration = .seconds(120)
    static let choosingPatience: Duration = .seconds(15)

    private(set) var photos: [Track.Photo] = []
    private(set) var at = 0
    private(set) var mode: Mode = .resting
    /// Counts his presses, so that the patience starts again with each.
    private(set) var presses = 0

    var photo: Track.Photo? { photos.indices.contains(at) ? photos[at] : nil }
    /// "2 of 4"
    var place: String { "\(at + 1) of \(photos.count)" }

    /// Another song's photos. He keeps the one he's looking at when it goes with this song too, as it
    /// often does along a record; otherwise the song gets its screen.
    func show(_ new: [Track.Photo]) {
        let kept = mode == .resting ? nil : new.firstIndex { $0.id == photo?.id }
        photos = new
        at = kept ?? 0
        if kept == nil { mode = .resting }
    }

    /// The next photo, untouched.
    func turn() {
        guard mode == .resting, photos.count > 1 else { return }
        at = (at + 1) % photos.count
    }

    /// The first press picks up the photo that's showing.
    func wake() {
        guard mode == .resting, !photos.isEmpty else { return }
        presses += 1
        mode = .choosing
    }

    func choose(_ id: Track.Photo.ID) {
        guard mode == .choosing, id != photo?.id, let i = photos.firstIndex(where: { $0.id == id }) else { return }
        presses += 1
        at = i
    }

    func open() {
        guard mode == .choosing else { return }
        presses += 1
        mode = .open
    }

    /// Stops at the ends.
    func step(_ by: Int) {
        guard mode == .open else { return }
        presses += 1
        at = min(max(at + by, 0), photos.count - 1)
    }

    /// One step back: from the photo to the thumbnails, on the photo he got to.
    func back() {
        presses += 1
        mode = mode == .open ? .choosing : .resting
    }

    func rest() { mode = .resting }
}
