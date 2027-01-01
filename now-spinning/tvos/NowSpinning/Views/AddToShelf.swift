import SwiftUI

/// "Add to the shelf": a record that was played and isn't in the collection yet, answered with the
/// remote. Over the whole stage, on the same 1920×1080 grid; the screens are the approved mockup's.
struct AddToShelf: View {
    let desk: ShelfDesk
    /// A record is playing: with no press for two minutes, its screen comes back.
    let isPlaying: Bool

    static let patience: Duration = .seconds(120)

    /// The choice with focus. Set as each page appears: tvOS doesn't move focus into a view that has
    /// just appeared (RestingView).
    @FocusState private var focused: Int?

    var body: some View {
        ZStack(alignment: .topLeading) {
            StageBackground()
            if let offer = desk.offer, let choice = desk.choice {
                switch desk.page {
                case .offer: OfferPage(desk: desk, offer: offer, choice: choice, focused: $focused)
                case .off: OffPage(desk: desk, offer: offer, choice: choice, focused: $focused)
                case .others: OthersPage(desk: desk, offer: offer, focused: $focused)
                case .version: VersionPage(desk: desk, offer: offer, choice: choice, focused: $focused)
                case .done: DonePage(desk: desk, offer: offer, choice: choice, focused: $focused)
                }
            }
        }
        .frame(width: Theme.stageSize.width, height: Theme.stageSize.height)
        .clipped()
        .background(Theme.night)
        .ignoresSafeArea()
        .task(id: desk.page) {
            try? await Task.sleep(for: .milliseconds(50))
            focused = 0
        }
        .task(id: [desk.presses, isPlaying ? 1 : 0]) {
            guard isPlaying else { return }
            try? await Task.sleep(for: Self.patience)
            if !Task.isCancelled, !desk.busy { desk.close() }
        }
    }
}

// MARK: - The pages

/// Is this the one?
private struct OfferPage: View {
    let desk: ShelfDesk
    let offer: Offer
    let choice: Offer.Choice
    let focused: FocusState<Int?>.Binding

    private var asking: String {
        if let i = desk.option, let q = offer.question { return "Got it: \(q.options[i].result)." }
        if desk.pick > 0 { return "This one, then?" }
        return desk.fromIdle ? "It isn’t in your Discogs collection." : "Is this the one?"
    }

    var body: some View {
        RecordDeck(offer: offer, choice: choice)
        VStack(alignment: .leading, spacing: 0) {
            if desk.fromIdle {
                Text("Add this to your collection?")
                    .font(Theme.sans(40, .semibold))
                    .foregroundStyle(Theme.accent)
            } else {
                Kicker(text: "Add to the shelf")
            }
            Heading(text: choice.title)
            Text(offer.artist)
                .font(Theme.sans(40, .semibold))
                .foregroundStyle(Theme.ink)
                .lineLimit(2)
                .padding(.top, 20)
            if let year = choice.year {
                Text(verbatim: year)
                    .font(Theme.playfair(28, .italic))
                    .foregroundStyle(Theme.dim)
                    .padding(.top, 10)
            }
            Text(asking)
                .font(Theme.playfair(42, .italic))
                .foregroundStyle(Theme.accent)
                .padding(.top, 44)
            Text(desk.settled ? "Thanks, that settles it." : offer.evidence)
                .font(Theme.sans(28))
                .foregroundStyle(Theme.dim)
                .padding(.top, 14)
            HStack(spacing: 26) {
                Button(desk.busy ? "Adding…" : "Add it") { desk.add() }
                    .focused(focused, equals: 0)
                if desk.fromIdle { notNow }
                if !desk.settled {
                    Button("Not quite") { desk.go(.off) }
                        .focused(focused, equals: 1)
                }
                if !desk.fromIdle { notNow }
            }
            .buttonStyle(ShelfButton())
            .padding(.top, 50)
        }
        .infoColumn()
    }

    private var notNow: some View {
        Button("Not now") { desk.leave(.later) }
            .focused(focused, equals: 2)
    }
}

/// What's off?
private struct OffPage: View {
    let desk: ShelfDesk
    let offer: Offer
    let choice: Offer.Choice
    let focused: FocusState<Int?>.Binding

    var body: some View {
        RecordDeck(offer: offer, choice: choice)
        VStack(alignment: .leading, spacing: 0) {
            Kicker(text: "Add to the shelf")
            Heading(text: "What’s off?")
            VStack(alignment: .leading, spacing: 22) {
                Button { desk.go(.others) } label: {
                    TwoLines("It’s a different record", offer.choices.count > 1 ? "Show me the other likely ones" : "Try again as more songs play")
                }
                .focused(focused, equals: 0)
                // Only when something tells the versions apart.
                if offer.question != nil {
                    Button { desk.go(.version) } label: { TwoLines("Right record, different version", "Ask me one quick question") }
                        .focused(focused, equals: 1)
                }
                Button { desk.leave(.never) } label: { TwoLines("It isn’t mine", "Don’t ask about it again") }
                    .focused(focused, equals: 2)
            }
            .buttonStyle(ShelfButton(fills: true))
            .frame(width: 760)
            .padding(.top, 44)
        }
        .infoColumn()
    }
}

/// Which record is it? Covers are the fastest way to tell from the couch.
private struct OthersPage: View {
    let desk: ShelfDesk
    let offer: Offer
    let focused: FocusState<Int?>.Binding

    private static let size: CGFloat = 385

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Kicker(text: "Add to the shelf")
            Heading(text: "Which record is it?")
            Text(offer.choices.count > 1 ? "Others by \(offer.artist)." : "There’s no other likely one yet.")
                .font(Theme.sans(28))
                .foregroundStyle(Theme.dim)
                .padding(.top, 14)
        }
        .place(x: 120, y: 130, width: 1600, height: 260)
        HStack(alignment: .top, spacing: 46) {
            ForEach(Array(offer.choices.enumerated().dropFirst()), id: \.offset) { i, c in
                Button { desk.choose(i) } label: {
                    CoverTile(title: c.title, note: c.note) {
                        RecordSleeve(title: c.title, artist: offer.artist, hue: c.hue, cover: c.coverURL)
                            .frame(width: RecordSleeve.size, height: RecordSleeve.size)
                            .scaleEffect(Self.size / RecordSleeve.size)
                            .frame(width: Self.size, height: Self.size)
                    }
                }
                .focused(focused, equals: i - 1)
            }
            Button { desk.leave(.wrong) } label: {
                CoverTile(title: "Leave it for now", note: "More songs will narrow it down") {
                    ZStack {
                        Theme.dim.opacity(0.15)
                        Text("None of these")
                            .font(Theme.playfair(44))
                            .foregroundStyle(Theme.ink)
                            .multilineTextAlignment(.center)
                            .padding(40)
                    }
                    .frame(width: Self.size, height: Self.size)
                }
            }
            .focused(focused, equals: offer.choices.count - 1)
        }
        .buttonStyle(CoverButton())
        .place(x: 120, y: 400, width: 1680, height: 540)
    }
}

/// One question about the version.
private struct VersionPage: View {
    let desk: ShelfDesk
    let offer: Offer
    let choice: Offer.Choice
    let focused: FocusState<Int?>.Binding

    var body: some View {
        RecordDeck(offer: offer, choice: choice)
        VStack(alignment: .leading, spacing: 0) {
            Kicker(text: "Add to the shelf")
            Heading(text: offer.question?.text ?? "")
            VStack(alignment: .leading, spacing: 22) {
                ForEach(Array((offer.question?.options ?? []).enumerated()), id: \.offset) { i, o in
                    Button { desk.answerQuestion(i) } label: { TwoLines(o.label, o.note) }
                        .focused(focused, equals: i)
                }
            }
            .buttonStyle(ShelfButton(fills: true))
            .frame(width: 760)
            .padding(.top, 44)
        }
        .infoColumn()
    }
}

/// "Record 101", and the whole shelf with the new one dropping into place.
private struct DonePage: View {
    let desk: ShelfDesk
    let offer: Offer
    let choice: Offer.Choice
    let focused: FocusState<Int?>.Binding

    var body: some View {
        HStack(spacing: 60) {
            RecordSleeve(title: choice.title, artist: offer.artist, hue: choice.hue, cover: choice.coverURL)
                .frame(width: RecordSleeve.size, height: RecordSleeve.size)
                .clipShape(RoundedRectangle(cornerRadius: 10))
                .scaleEffect(330 / RecordSleeve.size)
                .frame(width: 330, height: 330)
            VStack(alignment: .leading, spacing: 0) {
                Kicker(text: "On the shelf")
                Heading(text: "Record \(desk.count)")
                Text("\(choice.title), \(offer.artist)")
                    .font(Theme.sans(40, .semibold))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
                    .padding(.top, 20)
                HStack(spacing: 26) {
                    Button("Done") { desk.close() }
                        .focused(focused, equals: 0)
                    // Nothing to undo when it was already in Discogs.
                    if desk.canUndo {
                        Button(desk.busy ? "Undoing…" : "Undo") { desk.undo() }
                            .focused(focused, equals: 1)
                    }
                }
                .buttonStyle(ShelfButton())
                .padding(.top, 40)
            }
        }
        .place(x: 120, y: 110, width: 1680, height: 400, alignment: .leading)
        Spines(count: desk.count)
            .place(x: 120, y: 530, width: 1680, height: 380)
    }
}

// MARK: - Parts

private struct Kicker: View {
    let text: String

    var body: some View {
        Text(text.uppercased())
            .font(Theme.sans(24, .bold))
            .trackingEm(0.2, size: 24)
            .foregroundStyle(Theme.accent)
    }
}

private struct Heading: View {
    let text: String

    var body: some View {
        Text(text)
            .font(Theme.playfair(text.count > 14 ? 78 : 96, .bold))
            .foregroundStyle(Theme.ink)
            .lineLimit(2)
            .minimumScaleFactor(0.6)
            .padding(.top, 22)
    }
}

/// The sleeve, with the record just showing.
private struct RecordDeck: View {
    let offer: Offer
    let choice: Offer.Choice

    var body: some View {
        ZStack(alignment: .topLeading) {
            Vinyl(label: Color(hue: choice.hue + 180, saturation: 0.7, lightness: 0.55), spinning: false)
                .frame(width: 580, height: 580)
                .offset(x: 100, y: 20)
            RecordSleeve(title: choice.title, artist: offer.artist, hue: choice.hue, cover: choice.coverURL)
                .colorMultiply(Color(white: Theme.sleeveBrightness))
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .shadow(color: .black.opacity(0.65), radius: 45, y: 40)
                .frame(width: RecordSleeve.size, height: RecordSleeve.size)
        }
        .place(x: 120, y: 150, width: RecordSleeve.size, height: RecordSleeve.size)
        .accessibilityHidden(true)
    }
}

private struct TwoLines: View {
    let title: String
    let note: String

    init(_ title: String, _ note: String) {
        self.title = title
        self.note = note
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
            if !note.isEmpty {
                Text(note)
                    .font(Theme.sans(25))
                    .opacity(0.8)
            }
        }
    }
}

private struct CoverTile<Sleeve: View>: View {
    let title: String
    let note: String
    @ViewBuilder let sleeve: () -> Sleeve
    @Environment(\.isFocused) private var isFocused

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            sleeve()
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(.white, lineWidth: isFocused ? 7 : 0))
            Text(title)
                .font(Theme.sans(30, .semibold))
                .foregroundStyle(Theme.ink)
                .lineLimit(2)
                .padding(.top, 22)
            Text(note)
                .font(Theme.sans(25))
                .foregroundStyle(Theme.dim)
        }
        .frame(width: 385, alignment: .leading)
    }
}

/// Every record as a spine, the newest lit and dropping in.
private struct Spines: View {
    let count: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var landed = false

    var body: some View {
        GeometryReader { geo in
            // Two rows at most, however big the shelf gets.
            let perRow = max(113, Int((Double(count) / 2).rounded(.up)))
            let step = geo.size.width / CGFloat(perRow)
            let rows = count > perRow ? 2 : 1
            let rowHeight: CGFloat = 172, gap: CGFloat = 30
            let top = geo.size.height - CGFloat(rows) * rowHeight - CGFloat(rows - 1) * gap
            let spine = { (i: Int) -> CGRect in
                let h = CGFloat(150 + (i * 13) % 22)
                let bottom = top + CGFloat(i / perRow) * (rowHeight + gap) + rowHeight
                return CGRect(x: CGFloat(i % perRow) * step, y: bottom - h, width: max(2, step - 4), height: h)
            }
            Canvas { ctx, _ in
                for i in 0..<max(0, count - 1) {
                    ctx.fill(Path(roundedRect: spine(i), cornerRadius: 2), with: .color(Theme.ink.opacity(0.2)))
                }
            }
            if count > 0 {
                let new = spine(count - 1)
                RoundedRectangle(cornerRadius: 2)
                    .fill(.white)
                    .frame(width: new.width, height: new.height)
                    .shadow(color: Theme.accent.opacity(0.8), radius: 20)
                    .offset(x: new.minX, y: new.minY + (landed || reduceMotion ? 0 : -160))
                    .opacity(landed || reduceMotion ? 1 : 0)
            }
        }
        .onAppear { withAnimation(.easeOut(duration: 0.8)) { landed = true } }
        .accessibilityHidden(true)
    }
}

struct ShelfButton: ButtonStyle {
    /// As wide as the column, for a list of answers.
    var fills = false

    static let focusedInk = Color(red: 0x1e / 255, green: 0x1b / 255, blue: 0x4b / 255)

    func makeBody(configuration: Configuration) -> some View {
        Face(label: configuration.label, pressed: configuration.isPressed, fills: fills)
    }

    /// A view of its own, because only a view inside the button hears that it has focus.
    private struct Face<Label: View>: View {
        let label: Label
        let pressed: Bool
        let fills: Bool
        @Environment(\.isFocused) private var isFocused

        var body: some View {
            label
                .font(Theme.sans(32, .semibold))
                .foregroundStyle(isFocused ? ShelfButton.focusedInk : Theme.ink)
                .padding(.horizontal, 38)
                .padding(.vertical, 24)
                .frame(maxWidth: fills ? .infinity : nil, alignment: .leading)
                .background(isFocused ? Color.white : Theme.ink.opacity(0.13), in: RoundedRectangle(cornerRadius: fills ? 16 : 44))
                .scaleEffect(isFocused && !pressed ? 1.05 : 1)
                .animation(.easeOut(duration: 0.16), value: isFocused)
        }
    }
}

private struct CoverButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        Face(label: configuration.label, pressed: configuration.isPressed)
    }

    private struct Face<Label: View>: View {
        let label: Label
        let pressed: Bool
        @Environment(\.isFocused) private var isFocused

        var body: some View {
            label
                .scaleEffect(isFocused && !pressed ? 1.06 : 1)
                .animation(.easeOut(duration: 0.16), value: isFocused)
        }
    }
}

private extension View {
    /// The words' column, where the now-playing screen has it.
    func infoColumn() -> some View {
        frame(maxWidth: .infinity, alignment: .leading)
            .place(x: 930, y: 150, width: 880, height: 820)
    }
}
