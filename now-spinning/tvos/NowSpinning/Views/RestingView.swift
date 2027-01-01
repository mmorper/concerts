import SwiftUI

/// The screen while nothing plays, in three tabs: three records to pick from, the whole shelf to browse,
/// and the recaps to watch. The shelf also opens over a song, without the tabs. The screens are the approved mockups', on the stage's 1920×1080 grid.
struct RestingView: View {
    let library: RecordLibrary
    let recaps: RecapLibrary
    /// `library.page`, passed in so that the page he leaves for the song is the one that fades out.
    let page: RecordLibrary.Page
    /// The song that's playing, when this is open over it.
    let nowPlaying: String?
    /// The listener's notice, one quiet line along the bottom.
    let line: String?
    /// Nothing is over this screen, so it has the remote.
    let isActive: Bool
    let watch: (Recap) -> Void

    /// Set as each page appears: tvOS doesn't move focus into a view that has just appeared by itself.
    @FocusState private var spot: Spot?
    /// Where he left the suggestions, to come back to.
    @State private var left: Spot = .suggestion(0)
    /// The same among the recaps.
    @State private var leftRecaps: Spot = .watch

    enum Spot: Hashable {
        case tab(Tab)
        case suggestion(Int), more
        case look
        case search, letter(String), record(Int)
        /// The newest recap's button, and a month's tile.
        case watch, recap(String)

        var isTab: Bool {
            if case .tab = self { return true }
            return false
        }
    }

    enum Tab: String, CaseIterable {
        case pick = "Pick a record", all = "All records", recaps = "Recaps"

        var page: RecordLibrary.Page {
            switch self {
            case .pick: .suggestions
            case .all: .shelf
            case .recaps: .recaps
            }
        }
    }

    /// The tabs with something in them.
    private var tabs: [Tab] {
        Tab.allCases.filter {
            switch $0 {
            case .pick: !library.suggestions.isEmpty
            case .all: !library.records.isEmpty
            case .recaps: !recaps.recaps.isEmpty
            }
        }
    }
    private var showsTabs: Bool {
        if case .look = page { return false }
        return !library.overSong && tabs.count > 1
    }
    /// Up leads to the tabs from here. Not before the page has placed its own focus, or tvOS might put it on
    /// the tabs; and on the shelf only from the search, which is what Up from a letter leads to.
    private var canReachTabs: Bool {
        switch spot {
        case .tab, .suggestion, .more, .search, .watch, .recap: true
        case nil, .look, .letter, .record: false
        }
    }

    var body: some View {
        ZStack(alignment: .topLeading) {
            StageBackground()
            switch page {
            case .suggestions:
                SuggestionsPage(library: library, line: line, left: left, spot: $spot)
                    .transition(.opacity)
            case .shelf:
                ShelfPage(library: library, hasTabs: showsTabs, spot: $spot)
                    .transition(.opacity)
            case .recaps:
                RecapsPage(library: recaps, choose: watch, spot: $spot)
                    .transition(.opacity)
            case .look(let record, let reason):
                LookPage(record: record, reason: reason)
                    .focusable()
                    .focusEffectDisabled()
                    .focused($spot, equals: .look)
                    .transition(.opacity)
            }
            if showsTabs { tabBar }
            if let nowPlaying {
                Text("Now playing: \(nowPlaying)")
                    .font(Theme.sans(28, .semibold))
                    .foregroundStyle(Theme.dim)
                    .lineLimit(1)
                    .id(nowPlaying)
                    .transition(.opacity)
                    .place(x: 120, y: 986, width: 1680, height: 40, alignment: .center)
            }
        }
        .frame(width: Theme.stageSize.width, height: Theme.stageSize.height)
        .clipped()
        .background(Theme.night)
        .ignoresSafeArea()
        .disabled(!isActive)
        .animation(.easeOut(duration: 0.3), value: page)
        .animation(.easeOut(duration: 0.6), value: nowPlaying)
        .onChange(of: spot) { before, spot in
            // From nothing, it's the screen placing focus and not a press.
            if before != nil, spot != nil { library.pressed() }
            switch spot {
            case .tab(let tab): if tab.page != page { library.open(tab.page) }
            case .suggestion, .more: left = spot!
            case .watch, .recap: leftRecaps = spot!
            // Where tvOS puts focus by itself, as when the search closes, isn't where he went.
            case .letter(let l) where before != nil: library.turn(toLetter: l)
            case .record(let id) where before != nil: library.turn(to: id)
            default: break
            }
        }
        .onChange(of: page, initial: true) {
            // From the Apple TV's home screen he hasn't been on its cover, and Back should lead there.
            if case .look(let record, reason: .some) = page, let i = library.suggestions.firstIndex(where: { $0.id == record.id }) {
                left = .suggestion(i)
            }
        }
        .task(id: Arrival(page: page, isActive: isActive)) {
            guard isActive else { return }
            // He's moving along the tabs, and the page follows.
            if case .tab(let tab) = spot, tab.page == page { return }
            let presses = library.presses
            // Again once a screen over this one has gone, should tvOS have passed over the first.
            for wait in [50, 450] {
                try? await Task.sleep(for: .milliseconds(wait))
                guard !Task.isCancelled, library.presses == presses else { return }
                switch page {
                case .suggestions: spot = left == .more && !library.hasMore ? .suggestion(0) : left
                case .shelf: spot = library.current.map { .record($0.id) }
                case .recaps: spot = leftRecaps
                case .look: spot = .look
                }
            }
        }
    }

    private var tabBar: some View {
        HStack(spacing: 8) {
            ForEach(tabs, id: \.self) { tab in
                let isNew = tab == .recaps && recaps.hasNew
                let isOpen = tab.page == page
                Button { enter(tab) } label: {
                    HStack(spacing: 14) {
                        Text(tab.rawValue)
                        if isNew { Circle().fill(Theme.pink).frame(width: 14, height: 14) }
                    }
                }
                .buttonStyle(TabButton(isOpen: isOpen))
                .focused($spot, equals: .tab(tab))
                // From the page, Up can only mean the tab he's in.
                .disabled(spot?.isTab != true && !(isOpen && canReachTabs))
                .accessibilityLabel(isNew ? "\(tab.rawValue), one new" : tab.rawValue)
            }
        }
        .padding(8)
        .background(Theme.night.opacity(0.55), in: Capsule())
        .frame(width: Theme.stageSize.width)
        .focusSection()
        .place(x: 0, y: 36, width: Theme.stageSize.width, height: 80, alignment: .center)
    }

    /// Select on a tab goes into its page, as Down does.
    private func enter(_ tab: Tab) {
        switch tab {
        case .pick: spot = left == .more && !library.hasMore ? .suggestion(0) : left
        case .all: spot = library.current.map { .record($0.id) }
        case .recaps: spot = leftRecaps
        }
    }

    private struct Arrival: Equatable {
        let page: RecordLibrary.Page
        let isActive: Bool
    }
}

// MARK: - What should we play?

private struct SuggestionsPage: View {
    let library: RecordLibrary
    let line: String?
    /// Where he was before he went up to the tabs.
    let left: RestingView.Spot
    let spot: FocusState<RestingView.Spot?>.Binding

    var body: some View {
        if let line {
            Text(line)
                .font(Theme.sans(24, .semibold))
                .foregroundStyle(Theme.accent.opacity(0.85))
                .place(x: 120, y: 1034, width: 1680, height: 34, alignment: .center)
        }
        Text("What should we play?")
            .font(Theme.playfair(72, .bold))
            .foregroundStyle(Theme.ink)
            .place(x: 120, y: 138, width: 1680, height: 94, alignment: .center)
        HStack(alignment: .top, spacing: 90) {
            // By place, not by record, so that focus stays where it is when the records change.
            ForEach(Array(library.suggestions.enumerated()), id: \.offset) { i, s in
                Button { library.look(s) } label: { SuggestionTile(suggestion: s) }
                    .buttonStyle(BareButton())
                    .focused(spot, equals: .suggestion(i))
                    // From the tabs, Down can only mean the one he left.
                    .disabled(spot.wrappedValue?.isTab == true && back != i)
            }
        }
        .focusSection()
        .animation(.easeInOut(duration: 0.35), value: library.suggestions)
        .place(x: 120, y: 270, width: 1680, height: 650, alignment: .top)
        if library.hasMore {
            Button("Show three more") { library.showMore() }
                .focused(spot, equals: .more)
                .buttonStyle(ShelfButton())
                .frame(width: 1680)
                .focusSection()
                .place(x: 120, y: 930, width: 1680, height: 100, alignment: .center)
        }
    }

    private var back: Int {
        if case .suggestion(let i) = left, library.suggestions.indices.contains(i) { return i }
        return 0
    }
}

private struct SuggestionTile: View {
    let suggestion: RecordLibrary.Suggestion
    @Environment(\.isFocused) private var isFocused

    private static let side: CGFloat = 460

    var body: some View {
        let r = suggestion.record
        VStack(alignment: .leading, spacing: 0) {
            RecordSleeve(title: r.title, artist: r.artist, hue: r.hue, cover: r.coverURL)
                .scaled(to: Self.side)
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).inset(by: -3).stroke(Theme.ink, lineWidth: isFocused ? 6 : 0))
                .id(r.id)
                .transition(.opacity)
                .scaleEffect(isFocused ? 1.07 : 1)
                .shadow(color: .black.opacity(0.5), radius: isFocused ? 40 : 24, y: 24)
            Text(r.artist)
                .font(Theme.sans(40, .bold))
                .foregroundStyle(Theme.ink)
                .lineLimit(1)
                .padding(.top, 38)
            if !suggestion.reason.isEmpty {
                Text(suggestion.reason)
                    .font(Theme.playfair(34, .italic))
                    .foregroundStyle(Theme.accent)
                    .lineLimit(2)
                    .padding(.top, 8)
            }
        }
        .multilineTextAlignment(.leading)
        .frame(width: Self.side, alignment: .leading)
        .animation(.easeOut(duration: 0.18), value: isFocused)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(r.title), \(r.artist). \(suggestion.reason)")
    }
}

// MARK: - A closer look

private struct LookPage: View {
    let record: ShelfRecord
    let reason: String?

    var body: some View {
        ZStack(alignment: .topLeading) {
            // Focus needs something to hold; the whole page is it.
            Color.clear.contentShape(Rectangle())
            RecordSleeve(title: record.title, artist: record.artist, hue: record.hue, cover: record.coverURL)
                .scaled(to: 700)
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .shadow(color: .black.opacity(0.6), radius: 50, y: 40)
                .place(x: 150, y: 190, width: 700, height: 700)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
                Text(record.title)
                    .font(Theme.playfair(record.title.count > 24 ? 76 : 96, .bold))
                    .lineLimit(3)
                    .minimumScaleFactor(0.6)
                Text(record.artist)
                    .font(Theme.sans(44, .bold))
                    .lineLimit(2)
                    .padding(.top, 14)
                // The shows below say it already when that was the reason.
                if let reason, !reason.isEmpty, reason != record.live?.headline {
                    Text(reason)
                        .font(Theme.playfair(40, .italic))
                        .foregroundStyle(Theme.accent)
                        .padding(.top, 34)
                }
                if let live = record.live {
                    Text(live.headline)
                        .font(Theme.sans(34, .bold))
                        .padding(.top, 48)
                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(live.nights, id: \.self) { night in
                            HStack(alignment: .firstTextBaseline, spacing: 36) {
                                Text(night.dateLabel)
                                    .foregroundStyle(Theme.accent)
                                    .frame(width: 210, alignment: .leading)
                                Text(night.text)
                                    .lineLimit(2)
                            }
                        }
                        if live.moreNights > 0 {
                            Text(verbatim: "+ \(live.moreNights) more")
                                .foregroundStyle(Theme.dim)
                        }
                    }
                    .font(Theme.sans(34))
                    .padding(.top, 18)
                }
            }
            .foregroundStyle(Theme.ink)
            .fixedSize(horizontal: false, vertical: true)
            .place(x: 960, y: 140, width: 840, height: 800, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: - All records

/// Every record as a spine. The one with focus turns to face him, and those beside it stand part way open.
private struct ShelfPage: View {
    let library: RecordLibrary
    /// The tabs are above, and the letters make room.
    let hasTabs: Bool
    let spot: FocusState<RestingView.Spot?>.Binding

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// Records drawn either side of the open one: enough to reach past the screen's edges.
    private static let reach = 17
    private static let alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".map(String.init)

    private var onLetters: Bool {
        switch spot.wrappedValue {
        case .letter, .search: true
        default: false
        }
    }

    private var onTabs: Bool { spot.wrappedValue?.isTab == true }

    var body: some View {
        let at = library.at
        let letter = library.current?.letter ?? ""
        letters(letter)
        ZStack(alignment: .topLeading) {
            ForEach(shown) { s in
                let r = s.record
                let pose = Pose(distance: s.index - at)
                Button { library.lookAtCurrent() } label: {
                    Jacket(record: r, pose: pose, isLit: r.letter == letter)
                }
                .buttonStyle(BareButton())
                .focused(spot, equals: .record(r.id))
                // From the letters or the tabs, Down can only mean the open record, wherever it is on the screen.
                .disabled((onLetters || onTabs) && s.index != at)
                .accessibilityLabel("\(r.title), \(r.artist)")
                .frame(width: pose.width, height: Jacket.side)
                .position(x: 960 + pose.left + pose.width / 2, y: Jacket.side / 2)
                .zIndex(-Double(abs(s.index - at)))
            }
        }
        .frame(width: Theme.stageSize.width, height: Jacket.side)
        .animation(reduceMotion ? nil : .timingCurve(0.2, 0.8, 0.2, 1, duration: 0.4), value: at)
        .focusSection()
        .place(x: 0, y: 250, width: Theme.stageSize.width, height: Jacket.side)
        Rectangle()
            .fill(.white.opacity(0.22))
            .place(x: 0, y: 712, width: Theme.stageSize.width, height: 3)
        if let record = library.current {
            VStack(spacing: 10) {
                Text(record.title)
                    .font(Theme.playfair(76, .bold))
                    .foregroundStyle(Theme.ink)
                    .minimumScaleFactor(0.6)
                Text(record.artist)
                    .font(Theme.sans(42, .semibold))
                    .foregroundStyle(Theme.accent)
            }
            .lineLimit(1)
            .place(x: 120, y: 780, width: 1680, height: 180, alignment: .top)
        }
    }

    private struct Shown: Identifiable {
        let index: Int
        let record: ShelfRecord
        var id: Int { record.id }
    }

    private var shown: [Shown] {
        let records = library.records
        guard !records.isEmpty else { return [] }
        let range = max(0, library.at - Self.reach)...min(records.count - 1, library.at + Self.reach)
        return range.map { Shown(index: $0, record: records[$0]) }
    }

    private func letters(_ current: String) -> some View {
        let have = library.letters
        return HStack(spacing: 0) {
            Button { library.openSearch() } label: { Image(systemName: "magnifyingglass") }
                .buttonStyle(LetterButton(isCurrent: false, isEmpty: false))
                .focused(spot, equals: .search)
                .disabled(!onLetters)
                .accessibilityLabel("Search")
                .frame(maxWidth: .infinity)
            ForEach(Self.alphabet + (have.contains("#") ? ["#"] : []), id: \.self) { l in
                Button(l) { spot.wrappedValue = library.current.map { .record($0.id) } }
                    .buttonStyle(LetterButton(isCurrent: l == current, isEmpty: !have.contains(l)))
                    .focused(spot, equals: .letter(l))
                    // From the shelf, Up goes to the letter he's in, and Up again to the search.
                    .onMoveCommand { if $0 == .up { spot.wrappedValue = .search } }
                    .disabled(!have.contains(l) || onTabs || (!onLetters && l != current))
                    .frame(maxWidth: .infinity)
            }
        }
        .focusSection()
        .place(x: 90, y: hasTabs ? 146 : 64, width: 1740, height: 64)
    }
}

/// How a record stands on the shelf, by how far it is from the open one.
private struct Pose {
    /// 0 faces him, 90 shows only the spine.
    let turn: Double
    /// The edge the cover and spine share, from the middle of the screen.
    let hinge: CGFloat
    /// What it takes up on the shelf, for focus: no two overlap.
    let left: CGFloat
    let width: CGFloat
    let distance: Int

    init(distance d: Int) {
        distance = d
        let n = abs(d)
        turn = n == 0 ? 0 : n == 1 ? 62 : n == 2 ? 76 : 90
        let step = CGFloat(n - 3) * 52
        switch d {
        case 0: hinge = -Jacket.side / 2
        case 1: hinge = 312
        case 2: hinge = 590
        case -1: hinge = -482
        case -2: hinge = -660
        default: hinge = d > 0 ? 770 + step : -724 - step
        }
        let spine = d == 0 ? 0 : Jacket.spine * CGFloat(sin(turn * .pi / 180))
        left = hinge - spine
        width = spine + Jacket.side * CGFloat(cos(turn * .pi / 180))
    }
}

/// One record: a cover and a spine, hinged where they meet.
private struct Jacket: View {
    static let side: CGFloat = 460
    static let spine: CGFloat = 46
    /// Covers are kept ready this far either side, so that they're there as they turn.
    private static let ready = 8
    /// CSS `perspective(2400px)`, for a view this size.
    private static let perspective = side / 2400

    let record: ShelfRecord
    let pose: Pose
    /// Filed under the same letter as the open one.
    let isLit: Bool
    @Environment(\.isFocused) private var isFocused

    var body: some View {
        let isOpen = pose.distance == 0
        ZStack(alignment: .topLeading) {
            if abs(pose.distance) <= Self.ready {
                RecordSleeve(title: record.title, artist: record.artist, hue: record.hue, cover: record.coverURL)
                    .scaled(to: Self.side)
                    .overlay(Color.black.opacity(isOpen ? 0 : isLit ? 0.1 : 0.55))
                    .clipShape(RoundedRectangle(cornerRadius: 4))
                    .overlay(RoundedRectangle(cornerRadius: 4).inset(by: -3).stroke(Theme.ink, lineWidth: isOpen && isFocused ? 6 : 0))
                    .shadow(color: .black.opacity(isOpen ? 0.45 : 0), radius: 30, y: 20)
                    // Never quite edge on, which can't be drawn.
                    .rotation3DEffect(.degrees(min(pose.turn, 89.5)), axis: (x: 0, y: 1, z: 0), anchor: .leading, perspective: Self.perspective)
                    .opacity(pose.turn < 90 ? 1 : 0)
                    .offset(x: pose.hinge - pose.left)
            }
            Spine(record: record)
                .overlay(Color.black.opacity(isLit ? 0 : 0.5))
                .clipShape(RoundedRectangle(cornerRadius: 2))
                .rotation3DEffect(.degrees(max(pose.turn, 0.5) - 90), axis: (x: 0, y: 1, z: 0), anchor: .trailing, perspective: Self.perspective)
                .opacity(isOpen ? 0 : 1)
                .offset(x: pose.hinge - pose.left - Self.spine)
        }
        .frame(width: pose.width, height: Self.side, alignment: .topLeading)
        .scaleEffect(isOpen ? 1.025 : 1)
    }
}

private struct Spine: View {
    let record: ShelfRecord

    var body: some View {
        ZStack {
            LinearGradient(
                stops: [
                    .init(color: Color(hue: record.hue, saturation: 0.5, lightness: 0.24), location: 0),
                    .init(color: Color(hue: record.hue, saturation: 0.55, lightness: 0.40), location: 0.45),
                    .init(color: Color(hue: record.hue, saturation: 0.5, lightness: 0.26), location: 1),
                ],
                startPoint: .leading, endPoint: .trailing)
            Text("\(record.artist)  ·  \(record.title)")
                .font(Theme.sans(21, .semibold))
                .foregroundStyle(Theme.ink)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(width: Jacket.side - 30, height: Jacket.spine)
                .rotationEffect(.degrees(90))
        }
        .frame(width: Jacket.spine, height: Jacket.side)
    }
}

// MARK: - Buttons

/// Only what's inside it: the label shows its own focus.
struct BareButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label }
}

private struct TabButton: ButtonStyle {
    let isOpen: Bool

    func makeBody(configuration: Configuration) -> some View {
        Face(label: configuration.label, isOpen: isOpen)
    }

    private struct Face<Label: View>: View {
        let label: Label
        let isOpen: Bool
        @Environment(\.isFocused) private var isFocused

        var body: some View {
            label
                .font(Theme.sans(30, .semibold))
                .foregroundStyle(isFocused ? ShelfButton.focusedInk : Theme.ink)
                .padding(.horizontal, 36)
                .frame(height: 64)
                .background(isFocused ? Color.white : isOpen ? Theme.ink.opacity(0.2) : .clear, in: Capsule())
                .animation(.easeOut(duration: 0.16), value: isFocused)
        }
    }
}

private struct LetterButton: ButtonStyle {
    let isCurrent: Bool
    /// Nothing is filed there.
    let isEmpty: Bool

    func makeBody(configuration: Configuration) -> some View {
        Face(label: configuration.label, isCurrent: isCurrent, isEmpty: isEmpty)
    }

    private struct Face<Label: View>: View {
        let label: Label
        let isCurrent: Bool
        let isEmpty: Bool
        @Environment(\.isFocused) private var isFocused

        var body: some View {
            label
                .font(Theme.sans(34, .bold))
                .foregroundStyle(isFocused ? Color(red: 0x1e / 255, green: 0x1b / 255, blue: 0x4b / 255) : isEmpty ? Theme.ink.opacity(0.25) : Theme.ink)
                .frame(width: 60, height: 60)
                .background(isFocused ? Theme.ink : isCurrent ? Theme.accent.opacity(0.3) : .clear, in: Circle())
                .scaleEffect(isFocused ? 1.14 : 1)
                .animation(.easeOut(duration: 0.16), value: isFocused)
        }
    }
}
