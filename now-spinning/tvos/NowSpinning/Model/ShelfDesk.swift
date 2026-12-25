import Foundation
import Observation

/// Adding a record to the shelf, one press at a time: is this the one, what's off, which is it.
///
/// It holds where the owner is in those questions, and sends his answer. The Worker made the guess
/// and does the adding; nothing changes in Discogs until "Add it" is pressed here.
@MainActor
@Observable
final class ShelfDesk {
    enum Page: Equatable { case offer, off, others, version, done }

    enum Answer: Equatable {
        case add(choice: Int, option: Int?)
        case later, wrong, never, undo
    }

    /// What the Worker said. `count` is the shelf's size after an add.
    enum Reply: Equatable {
        case ok(count: Int?, canUndo: Bool)
        /// The offer is no longer there to answer.
        case gone
        case tooMany
        case failed
    }

    typealias Send = @MainActor (_ offer: Int, _ answer: Answer) async -> Reply

    /// The offer being answered, as it was when it was opened: a new state from the Worker must not
    /// change the record under his thumb.
    private(set) var offer: Offer?
    private(set) var page: Page = .offer
    /// Which of `offer.choices` is on screen.
    private(set) var pick = 0
    /// His answer to the question about versions.
    private(set) var option: Int?
    /// Waiting for the Worker. Presses do nothing meanwhile.
    private(set) var busy = false
    /// "Record 101".
    private(set) var count = 0
    private(set) var canUndo = false
    /// Asked once the record was over, not while it plays.
    private(set) var fromIdle = false
    /// One line along the bottom, for a few seconds.
    private(set) var note: String?
    /// Counts presses, so the screen can close itself when there are none.
    private(set) var presses = 0

    /// Answered here, before the Worker's next state says so.
    private var answered: Set<Int> = []
    /// Left without an answer. Not asked again until another record has played.
    private var passed: Set<Int> = []
    /// He backed out of a question, so none of the others is asked until another record has played.
    private var enough = false
    @ObservationIgnored private var noteTask: Task<Void, Never>?
    @ObservationIgnored private let send: Send?

    /// `send` is nil without the shelf token: then nothing is ever offered.
    init(send: Send?) {
        self.send = send
    }

    var isOpen: Bool { offer != nil }
    var choice: Offer.Choice? { offer?.choices[pick] }
    /// He has said which record or version it is, so "Not quite" has nothing left to ask.
    var settled: Bool { pick > 0 || option != nil }

    /// The offer to show with the song playing.
    func nowOffer(_ shelf: Shelf?) -> Offer? {
        guard send != nil, let o = shelf?.nowOffer, !answered.contains(o.id) else { return nil }
        return o
    }

    /// The next to ask about when nothing is playing.
    func question(_ shelf: Shelf?) -> Offer? {
        guard send != nil, !enough else { return nil }
        return shelf?.waiting.first { $0.ask && !answered.contains($0.id) && !passed.contains($0.id) }
    }

    /// The Worker has caught up with an answer once it no longer offers the record.
    func received(_ shelf: Shelf?) {
        answered = answered.filter { id in id == shelf?.now || shelf?.waiting.contains { $0.id == id && $0.ask } == true }
    }

    /// A record is playing, so once it's over he may be asked again.
    func recordStarted() {
        passed = []
        enough = false
    }

    func open(_ offer: Offer, fromIdle: Bool) {
        guard !isOpen else { return }
        self.offer = offer
        self.fromIdle = fromIdle
        reset()
        note = nil
        pressed()
    }

    func close() {
        offer = nil
        busy = false
    }

    /// The Back button: one step out.
    func back() {
        pressed()
        guard !busy else { return }
        switch page {
        case .off: page = .offer
        case .others, .version: page = .off
        case .offer where fromIdle:
            // Not now, and nor for the rest of them.
            enough = true
            leave(.later)
        case .offer:
            pass()
            close()
        case .done: close()
        }
    }

    private func pass() {
        if let id = offer?.id { passed.insert(id) }
    }

    func go(_ page: Page) {
        pressed()
        if !busy { self.page = page }
    }

    func choose(_ index: Int) {
        pressed()
        guard !busy else { return }
        pick = index
        page = .offer
    }

    func answerQuestion(_ index: Int) {
        pressed()
        guard !busy else { return }
        option = index
        page = .offer
    }

    func add() {
        run(.add(choice: pick, option: option)) { [self] reply in
            switch reply {
            case .ok(let count, let canUndo):
                self.count = count ?? 0
                self.canUndo = canUndo
                if let id = offer?.id { answered.insert(id) }
                page = .done
            case .gone:
                pass()
                close()
                say("That guess has just changed. Have another look.")
            case .tooMany:
                say("That’s a lot of records for one day. Try again tomorrow.")
            case .failed:
                say("Couldn’t reach Discogs. It’s still waiting here.")
            }
        }
    }

    func undo() {
        run(.undo) { [self] reply in
            guard case .ok = reply else {
                say(reply == .gone ? "It’s too late to undo that here." : "Couldn’t reach Discogs. Try again.")
                return
            }
            if let id = offer?.id { answered.remove(id) }
            // The Worker now offers the one he picked first, so do the same.
            if pick > 0, var o = offer {
                o.choices.insert(o.choices.remove(at: pick), at: 0)
                o.question = nil
                offer = o
            }
            reset()
        }
    }

    /// Not now, none of these, or not his: closes at once, and tells the Worker behind it.
    func leave(_ answer: Answer) {
        guard !busy, let id = offer?.id, let send else { return }
        pressed()
        answered.insert(id)
        close()
        switch answer {
        case .wrong: say("Okay. We’ll try again as more songs play.")
        case .never: say("Okay. We won’t ask about that one again.")
        default: say("Okay. We’ll ask again next time it plays.")
        }
        Task {
            if await send(id, answer) == .failed {
                answered.remove(id)
                passed.insert(id)
                say("That didn’t reach the Worker, so it may ask again.")
            }
        }
    }

    private func run(_ answer: Answer, then: @escaping @MainActor (Reply) -> Void) {
        pressed()
        guard !busy, let id = offer?.id, let send else { return }
        busy = true
        Task {
            let reply = await send(id, answer)
            guard offer?.id == id else {
                // Closed meanwhile (a new record won): it still happened, so say so.
                if case .ok = reply { say(answer == .undo ? "Taken back off the shelf." : "Added to the shelf.") }
                return
            }
            busy = false
            then(reply)
        }
    }

    private func reset() {
        page = .offer
        pick = 0
        option = nil
        busy = false
    }

    private func pressed() { presses &+= 1 }

    private func say(_ text: String) {
        note = text
        noteTask?.cancel()
        noteTask = Task {
            try? await Task.sleep(for: .seconds(5))
            if !Task.isCancelled { note = nil }
        }
    }
}

extension ShelfDesk {
    /// Answers go to `POST /api/now-spinning/shelf/answer`, with the shelf token.
    static func worker(base: URL, token: String?) -> Send? {
        guard let token else { return nil }
        let config = URLSessionConfiguration.ephemeral
        // The Worker waits up to 10 s for each of Discogs' answers, four at most.
        config.timeoutIntervalForRequest = 45
        let session = URLSession(configuration: config)
        return { offer, answer in
            var body: [String: Any] = ["id": offer]
            switch answer {
            case .add(let choice, let option):
                body["answer"] = "add"
                body["choice"] = choice
                if let option { body["option"] = option }
            case .later: body["answer"] = "later"
            case .wrong: body["answer"] = "wrong"
            case .never: body["answer"] = "never"
            case .undo: body["answer"] = "undo"
            }
            var request = URLRequest(url: base.appending(path: "api/now-spinning/shelf/answer"))
            request.httpMethod = "POST"
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONSerialization.data(withJSONObject: body)
            guard let (data, response) = try? await session.data(for: request),
                  let status = (response as? HTTPURLResponse)?.statusCode else { return .failed }
            struct Body: Decodable { let count: Int?; let undo: Bool? }
            switch status {
            case 200:
                let b = try? JSONDecoder().decode(Body.self, from: data)
                return .ok(count: b?.count, canUndo: b?.undo ?? false)
            case 409: return .gone
            case 429: return .tooMany
            default: return .failed
            }
        }
    }
}
