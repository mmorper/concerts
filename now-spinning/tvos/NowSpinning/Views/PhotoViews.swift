import SwiftUI

/// What has the remote among the photos.
enum PhotoSpot: Hashable {
    case thumb(Track.Photo.ID)
    /// The photo on the whole screen.
    case photo
}

/// The thumbnails along the bottom, three at most at a time. Left alone they are small and turn by
/// themselves; with the remote they grow, and the row follows the one with focus, keeping it in the middle.
struct ThumbRow: View {
    let browser: PhotoBrowser
    let spot: FocusState<PhotoSpot?>.Binding
    /// One of the thumbnails has focus. Until then only the selected one can take it: tvOS would pick
    /// its own. Passed in, because this view isn't drawn again when only the binding's value changes.
    let hasFocus: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let fits = 3

    private var awake: Bool { browser.mode != .resting }
    private var size: CGSize { awake ? CGSize(width: 132, height: 165) : CGSize(width: 104, height: 130) }
    private var step: CGFloat { size.width + (awake ? 28 : 14) }
    private var shown: Int { min(Self.fits, browser.photos.count) }
    private var first: Int { min(max(browser.at - 1, 0), browser.photos.count - shown) }
    private var width: CGFloat { CGFloat(shown) * step - (step - size.width) }

    var body: some View {
        ZStack {
            ForEach(Array(browser.photos.enumerated()), id: \.element.id) { i, photo in
                let on = i == browser.at
                Button { browser.open() } label: {
                    Thumb(photo: photo, size: size, on: on, awake: awake)
                }
                .buttonStyle(BareButton())
                .focused(spot, equals: .thumb(photo.id))
                .disabled(browser.mode != .choosing || !(on || hasFocus))
                .onMoveCommand { if $0 == .up { browser.rest() } }
                .accessibilityLabel("Photo \(i + 1) of \(browser.photos.count)")
                .opacity(i >= first && i < first + shown ? 1 : 0)
                .position(x: CGFloat(i - first) * step + size.width / 2, y: size.height / 2)
                .zIndex(on ? 1 : 0)
            }
        }
        .frame(width: width, height: size.height)
        .animation(reduceMotion ? nil : .easeOut(duration: awake ? 0.25 : 0.6), value: browser.at)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: awake)
    }
}

private struct Thumb: View {
    let photo: Track.Photo
    let size: CGSize
    let on: Bool
    let awake: Bool

    var body: some View {
        let lit = on && awake
        image
            // Accessibility counts what's cropped off too: a landscape photo's button had focus, and
            // didn't say so.
            .accessibilityHidden(true)
            .frame(width: size.width, height: size.height)
            .clipShape(RoundedRectangle(cornerRadius: 6))
            .overlay {
                RoundedRectangle(cornerRadius: 6)
                    .inset(by: lit ? -2.5 : 0)
                    .stroke(.white.opacity(lit ? 1 : on ? 0.8 : 0), lineWidth: lit ? 5 : 2)
            }
            .shadow(color: .black.opacity(lit ? 0.6 : 0.5), radius: lit ? 25 : 15, y: lit ? 24 : 10)
            .opacity(on ? 1 : awake ? 0.75 : 0.55)
            .scaleEffect(lit ? 1.14 : 1)
            .offset(y: on && !awake ? -6 : 0)
    }

    /// Mike's 4:5 crop, exactly; around the focal point if the Worker sent no box.
    @ViewBuilder private var image: some View {
        if let box = photo.thumb {
            BoxImage(url: photo.url, box: box, detail: .small)
        } else {
            FocalImage(url: photo.url, fx: photo.fx, fy: photo.fy, detail: .small)
        }
    }
}

/// One photo, whole, with its night beside it.
struct PhotoScreen: View {
    let browser: PhotoBrowser
    /// The song that's playing.
    let title: String
    let isOpen: Bool
    let spot: FocusState<PhotoSpot?>.Binding

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack(alignment: .topLeading) {
            ZStack {
                if isOpen {
                    page
                        .transition(reduceMotion ? .opacity : .scale(scale: 0.94).combined(with: .opacity))
                }
            }
            .animation(.easeOut(duration: 0.35), value: isOpen)
            // What holds the focus is apart from the page, and goes at once when the photo closes: while
            // the page fades it would keep the focus, and if it stayed it would cover the thumbnails.
            ZStack {
                if isOpen { remote }
            }
            .transaction { $0.animation = nil }
        }
        .frame(width: Theme.stageSize.width, height: Theme.stageSize.height)
    }

    private var remote: some View {
        Color.clear
            .contentShape(Rectangle())
            .focusable()
            .focusEffectDisabled()
            .focused(spot, equals: .photo)
            .onMoveCommand { direction in
                switch direction {
                case .left: browser.step(-1)
                case .right: browser.step(1)
                default: break
                }
            }
    }

    private var page: some View {
        ZStack(alignment: .topLeading) {
            LinearGradient(
                stops: [
                    .init(color: Theme.night.opacity(0.1), location: 0.45),
                    .init(color: Theme.night.opacity(0.66), location: 0.78),
                ],
                startPoint: .leading, endPoint: .trailing)
            // The next one either side is ready before he gets to it.
            ForEach(Array(browser.photos.enumerated()).filter { abs($0.offset - browser.at) <= 1 }, id: \.element.id) { i, photo in
                WholeImage(url: photo.url)
                    .place(x: 90, y: 60, width: 1250, height: 960, alignment: .center)
                    .offset(x: reduceMotion || i == browser.at ? 0 : i < browser.at ? -60 : 60)
                    .opacity(i == browser.at ? 1 : 0)
            }
            if let photo = browser.photo {
                words(photo)
                    .place(x: 1420, y: 60, width: 410, height: 960, alignment: .leading)
            }
        }
        .frame(width: Theme.stageSize.width, height: Theme.stageSize.height)
        .animation(.easeOut(duration: 0.35), value: browser.at)
    }

    private func words(_ photo: Track.Photo) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("FROM THE NIGHT")
                .font(Theme.sans(22, .bold))
                .trackingEm(0.2, size: 22)
                .foregroundStyle(Theme.accent)
            if let artist = photo.artist {
                Text(artist)
                    .font(Theme.playfair(60, .bold))
                    .lineLimit(3)
                    .minimumScaleFactor(0.7)
                    .padding(.top, 22)
            }
            Text(photo.date)
                .font(Theme.sans(36, .semibold))
                .padding(.top, 26)
            Group {
                Text(photo.venue).padding(.top, 6)
                if let city = photo.city { Text(city) }
            }
            .font(Theme.sans(30))
            .foregroundStyle(Theme.ink.opacity(0.8))
            Rectangle()
                .fill(.white.opacity(0.2))
                .frame(height: 1)
                .padding(.top, 38)
            HStack(spacing: 18) {
                Circle()
                    .fill(Theme.pink)
                    .frame(width: 12, height: 12)
                    .background(Circle().fill(Theme.pink.opacity(0.25)).frame(width: 26, height: 26))
                    .padding(.leading, 7)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(Theme.sans(28, .semibold))
                        .lineLimit(2)
                    // Without its place in the set, it wasn't played that night, or nobody knows.
                    Text(photo.song ?? "Playing now")
                        .font(Theme.sans(24))
                        .foregroundStyle(Theme.ink.opacity(0.8))
                }
            }
            .padding(.top, 32)
            Text(browser.place)
                .font(Theme.sans(24))
                .foregroundStyle(Theme.ink.opacity(0.8))
                .padding(.top, 38)
        }
        .foregroundStyle(Theme.ink)
    }
}
