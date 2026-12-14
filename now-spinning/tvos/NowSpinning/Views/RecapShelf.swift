import SwiftUI

/// The recaps, like a show's page in the TV app: a row per year (a season), a tile per month (an
/// episode). Raised from the bottom of the idle screen with Up; Menu lowers it.
struct RecapShelf: View {
    let library: RecapLibrary
    let choose: (Recap) -> Void
    /// The tile with focus, by month. Set to the newest as the shelf opens: tvOS doesn't move focus
    /// into a view that appears on its own, so without this nothing can be selected (seen on the TV).
    @FocusState private var focused: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Spacer(minLength: 0)
            VStack(alignment: .leading, spacing: 34) {
                Text("Now Spinning recaps")
                    .font(Theme.playfair(44))
                    .foregroundStyle(Theme.ink)
                    .padding(.horizontal, 90)
                ScrollView(.vertical) {
                    VStack(alignment: .leading, spacing: 40) {
                        ForEach(library.seasons) { season in
                            VStack(alignment: .leading, spacing: 18) {
                                Text(season.year)
                                    .font(Theme.sans(26, .semibold))
                                    .trackingEm(0.2, size: 26)
                                    .foregroundStyle(Theme.dim)
                                    .padding(.horizontal, 90)
                                // Not lazy: at most 12 tiles a year, and the newest (the last) must exist
                                // to be given focus.
                                ScrollView(.horizontal) {
                                    HStack(spacing: 44) {
                                        ForEach(season.recaps) { r in
                                            Button { choose(r) } label: {
                                                EpisodeTile(recap: r, library: library, width: 440, caption: nil)
                                            }
                                            .buttonStyle(.card)
                                            .focused($focused, equals: r.month)
                                        }
                                    }
                                    .padding(.horizontal, 90)
                                    .padding(.vertical, 24)
                                }
                                .scrollClipDisabled()
                            }
                        }
                    }
                }
                .scrollClipDisabled()
                .frame(maxHeight: 520)
            }
            .padding(.top, 50)
            .padding(.bottom, 60)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                LinearGradient(colors: [Theme.night.opacity(0), Theme.night.opacity(0.92), Theme.night], startPoint: .top, endPoint: .init(x: 0.5, y: 0.35))
            )
        }
        .ignoresSafeArea()
        .task {
            // After the shelf is in the view tree; an assignment in the same pass is ignored.
            try? await Task.sleep(for: .milliseconds(50))
            focused = library.newest?.month
        }
    }
}

/// One month: its poster, the month, the length, a dot until watched, and how far it got.
struct EpisodeTile: View {
    let recap: Recap
    let library: RecapLibrary
    let width: CGFloat
    let caption: String?

    var body: some View {
        let height = width * 9 / 16
        VStack(alignment: .leading, spacing: 0) {
            ZStack(alignment: .bottomLeading) {
                Rectangle().fill(Color(hue: 262, saturation: 0.45, lightness: 0.18))
                if let poster = recap.poster {
                    FocalImage(url: poster)
                }
                let p = library.progress(recap)
                if p > 0 {
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Rectangle().fill(.white.opacity(0.25))
                            Rectangle().fill(Theme.accent).frame(width: geo.size.width * p)
                        }
                    }
                    .frame(height: 6)
                }
            }
            .frame(width: width, height: height)
            .clipped()
            HStack(spacing: 10) {
                if !library.isWatched(recap) {
                    Circle().fill(Theme.pink).frame(width: 12, height: 12)
                }
                Text(recap.monthName)
                    .font(Theme.sans(26, .semibold))
                    .foregroundStyle(Theme.ink)
                Spacer(minLength: 0)
                Text(caption ?? recap.length ?? "")
                    .font(Theme.sans(22))
                    .foregroundStyle(Theme.dim)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 14)
            .frame(width: width)
            .background(Theme.night.opacity(0.9))
        }
    }
}
