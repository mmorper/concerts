import Foundation

/// Finding a record by its artist, its title or one of its songs. The end of a word can be left off, and
/// so can "The", accents, punctuation and the spaces in "AC/DC".
struct RecordSearch {
    struct Hit: Identifiable, Equatable {
        let record: ShelfRecord
        /// The song it was found by, when neither the artist nor the title was.
        let song: String?
        var id: Int { record.id }
    }

    private struct Entry {
        let record: ShelfRecord
        let artist: Text
        let title: Text
        let both: Text
        let also: [Text]
        let songs: [(name: String, text: Text)]
    }

    private let entries: [Entry]

    init(_ records: [ShelfRecord] = []) {
        entries = records.map { r in
            Entry(record: r, artist: Text(r.artist), title: Text(r.title), both: Text("\(r.artist) \(r.title)"),
                  also: r.also.map(Text.init), songs: r.songs.map { ($0, Text($0)) })
        }
    }

    /// By artist first, then by title, then by song; each in the shelf's order.
    func hits(_ query: String) -> [Hit] {
        let q = Text(query)
        guard !q.words.isEmpty else { return [] }
        var ranked: [[Hit]] = [[], [], []]
        for e in entries {
            if e.artist.has(q) || e.also.contains(where: { $0.has(q) }) {
                ranked[0].append(Hit(record: e.record, song: nil))
            } else if e.title.has(q) || e.both.has(q) {
                ranked[1].append(Hit(record: e.record, song: nil))
            } else if let song = e.songs.first(where: { $0.text.has(q) }) {
                ranked[2].append(Hit(record: e.record, song: song.name))
            }
        }
        return ranked.flatMap { $0 }
    }

    /// A name as it's compared: plain lowercase words.
    private struct Text {
        let words: [String]

        init(_ s: String) {
            let plain = (s.applyingTransform(.toLatin, reverse: false) ?? s)
                .folding(options: [.diacriticInsensitive, .caseInsensitive, .widthInsensitive], locale: Locale(identifier: "en_US"))
                .lowercased()
            // "Don't" is "dont" and "R.E.M." is "rem"; anything else that isn't a letter or a digit parts two words.
            words = plain.filter { !"'’‘ʹʼ.".contains($0) }
                .split { !$0.isLetter && !$0.isNumber }
                .map(String.init)
        }

        /// Every word of `q` starts one of these, or `q` run together starts these run together, from any word.
        func has(_ q: Text) -> Bool {
            if q.words.allSatisfy({ w in words.contains { $0.hasPrefix(w) } }) { return true }
            let joined = q.words.joined()
            return words.indices.contains { words[$0...].joined().hasPrefix(joined) }
        }
    }
}
