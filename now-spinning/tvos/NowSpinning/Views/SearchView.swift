import SwiftUI

/// Searching his records, on Apple's own search screen: its keyboard, dictation from the remote, and an
/// iPhone's keyboard come with it. The records found stand below as he types.
struct SearchView: View {
    let library: RecordLibrary

    @FocusState private var focused: Int?

    private static let columns = Array(repeating: GridItem(.fixed(300), spacing: 60, alignment: .top), count: 5)

    var body: some View {
        NavigationStack {
            ScrollView {
                if library.hits.isEmpty {
                    if library.query.contains(where: { !$0.isWhitespace }) {
                        Text("None of your records match.")
                            .font(Theme.playfair(44, .italic))
                            .foregroundStyle(Theme.dim)
                            .frame(maxWidth: .infinity)
                            .padding(.top, 90)
                    }
                } else {
                    LazyVGrid(columns: Self.columns, spacing: 56) {
                        ForEach(library.hits) { hit in
                            Button { library.found(hit.record) } label: { Tile(hit: hit) }
                                .buttonStyle(BareButton())
                                .focused($focused, equals: hit.id)
                        }
                    }
                    .padding(.vertical, 40)
                }
            }
            .scrollClipDisabled()
            .searchable(text: Binding(get: { library.query }, set: { library.search(for: $0) }), prompt: "Artists, albums and songs")
        }
        // Looking through the results counts as using the remote.
        .onChange(of: focused) { library.pressed() }
        .background { StageBackground().ignoresSafeArea() }
    }

    private struct Tile: View {
        let hit: RecordSearch.Hit
        @Environment(\.isFocused) private var isFocused

        var body: some View {
            let r = hit.record
            VStack(alignment: .leading, spacing: 4) {
                RecordSleeve(title: r.title, artist: r.artist, hue: r.hue, cover: r.coverURL)
                    .scaled(to: 300)
                    .clipShape(RoundedRectangle(cornerRadius: 5))
                    .overlay(RoundedRectangle(cornerRadius: 5).inset(by: -3).stroke(Theme.ink, lineWidth: isFocused ? 6 : 0))
                    .scaleEffect(isFocused ? 1.06 : 1)
                    .padding(.bottom, 20)
                Text(r.title)
                    .font(Theme.sans(28, .bold))
                    .foregroundStyle(Theme.ink)
                Text(r.artist)
                    .font(Theme.sans(26))
                    .foregroundStyle(Theme.accent)
                if let song = hit.song {
                    Text("“\(song)”")
                        .font(Theme.playfair(26, .italic))
                        .foregroundStyle(Theme.dim)
                }
            }
            .lineLimit(1)
            .frame(width: 300, alignment: .leading)
            .animation(.easeOut(duration: 0.18), value: isFocused)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(r.title), \(r.artist)\(hit.song.map { ". Has “\($0)”" } ?? "")")
        }
    }
}
