import SwiftUI

/// The recaps, like a show's page in the TV app: the newest one large, then every month below it, a row
/// per year (a season). The Recaps tab (RestingView).
struct RecapsPage: View {
    let library: RecapLibrary
    let choose: (Recap) -> Void
    let spot: FocusState<RestingView.Spot?>.Binding

    var body: some View {
        ZStack(alignment: .topLeading) {
            Theme.night
            if let still = library.still {
                Image(decorative: still, scale: 1)
                    .resizable()
                    .scaledToFill()
                    .frame(width: 1420, height: 799)
                    .clipped()
                    .place(x: 720, y: 0, width: 1420, height: 799)
                    .transition(.opacity)
            }
            // The words read over any picture.
            LinearGradient(
                stops: [
                    .init(color: Theme.night, location: 0.38),
                    .init(color: Theme.night.opacity(0.35), location: 0.50),
                    .init(color: Theme.night.opacity(0), location: 0.64),
                ],
                startPoint: .leading, endPoint: .trailing)
            LinearGradient(
                stops: [
                    .init(color: Theme.night, location: 0.27),
                    .init(color: Theme.night.opacity(0), location: 0.62),
                ],
                startPoint: .bottom, endPoint: .top)
            if let newest = library.newest {
                headline(newest)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .focusSection()
                    .place(x: 90, y: 130, width: 1740, height: 440)
            }
            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: 40) {
                    ForEach(library.seasons) { season in
                        let isFirst = season.year == library.seasons.first?.year
                        // Not lazy: at most 12 tiles a year, and one he left must exist to be given focus.
                        ScrollViewReader { scroll in
                            ScrollView(.horizontal) {
                                HStack(alignment: .top, spacing: 40) {
                                    row(season.year) {
                                        ForEach(season.recaps) { r in
                                            Button { choose(r) } label: { RecapTile(recap: r, library: library) }
                                                .buttonStyle(BareButton())
                                                .focused(spot, equals: .recap(r.month))
                                        }
                                        if let coming, coming.year == season.year { ComingTile(coming: coming) }
                                    }
                                    // January stands beside December until its own year has a recap.
                                    if let coming, isFirst, coming.year != season.year {
                                        row(coming.year) { ComingTile(coming: coming) }
                                    }
                                }
                                .padding(.horizontal, 90)
                                .id(season.year)
                            }
                            .scrollClipDisabled()
                            // The newest month and the one to come are at the end, past the edge from May on.
                            .defaultScrollAnchor(isFirst ? .trailing : .leading, for: .initialOffset)
                            // The month to come can't take focus, so focus alone wouldn't bring it into view.
                            .onChange(of: spot.wrappedValue) { _, now in
                                guard isFirst, let newest = library.newest, now == .recap(newest.month) else { return }
                                withAnimation(.easeOut(duration: 0.3)) { scroll.scrollTo(season.year, anchor: .trailing) }
                            }
                        }
                        .focusSection()
                    }
                }
                .padding(.top, 24)
                .padding(.bottom, 60)
            }
            .place(x: 0, y: 636, width: Theme.stageSize.width, height: 444)
        }
        .frame(width: Theme.stageSize.width, height: Theme.stageSize.height)
        .clipped()
        .animation(.easeOut(duration: 0.4), value: library.still != nil)
    }

    private var coming: ComingRecap? { library.newest.flatMap { ComingRecap(after: $0, today: Date()) } }

    private func headline(_ newest: Recap) -> some View {
        let watched = library.isWatched(newest)
        let verb = watched ? "Watch again" : library.resumePosition(newest) > 1 ? "Resume" : "Watch"
        return VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 14) {
                if !watched { Circle().fill(Theme.pink).frame(width: 16, height: 16) }
                Text(watched ? "Latest recap" : "New recap")
                    .font(Theme.sans(30, .bold))
                    .foregroundStyle(watched ? Theme.dim : Theme.notePink)
            }
            Text(newest.title)
                .font(Theme.playfair(104, .bold))
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            Text([newest.length, "Your month in records"].compactMap { $0 }.joined(separator: " · "))
                .font(Theme.sans(32))
            Button { choose(newest) } label: { Label(verb, systemImage: "play.fill") }
                .buttonStyle(ShelfButton())
                .focused(spot, equals: .watch)
                .accessibilityLabel("\(verb) \(newest.title)")
                .padding(.top, 22)
        }
        .foregroundStyle(Theme.ink)
    }

    private func row(_ year: String, @ViewBuilder tiles: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 18) {
            Text(year)
                .font(Theme.sans(30, .bold))
                .trackingEm(0.12, size: 30)
                .foregroundStyle(Theme.accent)
            HStack(alignment: .top, spacing: 40) { tiles() }
        }
    }
}

/// One month on the page.
private struct RecapTile: View {
    static let width: CGFloat = 340
    let recap: Recap
    let library: RecapLibrary
    @Environment(\.isFocused) private var isFocused

    var body: some View {
        let isNew = !library.isWatched(recap)
        VStack(alignment: .leading, spacing: 16) {
            RecapPoster(recap: recap, library: library, width: Self.width)
                .clipShape(RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).inset(by: -3).stroke(Theme.ink, lineWidth: isFocused ? 6 : 0))
                .scaleEffect(isFocused ? 1.05 : 1)
            HStack(spacing: 12) {
                if isNew { Circle().fill(Theme.pink).frame(width: 14, height: 14) }
                Text(recap.monthName)
                    .font(Theme.sans(28, .semibold))
                    .foregroundStyle(Theme.ink)
                Spacer(minLength: 0)
                Text(recap.length ?? "")
                    .font(Theme.sans(26))
                    .foregroundStyle(Theme.dim)
            }
            .lineLimit(1)
        }
        .frame(width: Self.width)
        .animation(.easeOut(duration: 0.18), value: isFocused)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(recap.title)\(isNew ? ", new" : "")")
    }
}

/// The next month's place, which can't be chosen yet.
private struct ComingTile: View {
    let coming: ComingRecap

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(coming.arrives)
                .font(Theme.playfair(32, .italic))
                .foregroundStyle(Theme.accent)
                .frame(width: RecapTile.width, height: RecapTile.width * 9 / 16)
                .overlay(RoundedRectangle(cornerRadius: 10).inset(by: 1.5)
                    .stroke(Theme.accent.opacity(0.55), style: StrokeStyle(lineWidth: 3, dash: [9, 7])))
            Text(coming.monthName)
                .font(Theme.sans(28, .semibold))
                .foregroundStyle(Theme.ink)
        }
        .accessibilityElement(children: .combine)
    }
}

/// A month's poster, with how far he got along its bottom edge.
private struct RecapPoster: View {
    let recap: Recap
    let library: RecapLibrary
    let width: CGFloat

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            Rectangle().fill(Color(hue: 262, saturation: 0.45, lightness: 0.18))
            if let poster = recap.poster {
                FocalImage(url: poster)
            } else {
                Text(recap.monthName)
                    .font(Theme.playfair(width * 0.13, .bold))
                    .foregroundStyle(Theme.ink)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            let p = library.progress(recap)
            if p > 0 {
                ZStack(alignment: .leading) {
                    Rectangle().fill(.white.opacity(0.25))
                    Rectangle().fill(Theme.accent).frame(width: width * p)
                }
                .frame(height: 6)
            }
        }
        .frame(width: width, height: width * 9 / 16)
        .clipped()
    }
}

/// One month in the player's Episodes tab: its poster, the month, the length, a dot until watched, and
/// how far it got.
struct EpisodeTile: View {
    let recap: Recap
    let library: RecapLibrary
    let width: CGFloat
    let caption: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            RecapPoster(recap: recap, library: library, width: width)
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
