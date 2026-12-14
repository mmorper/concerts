import AVKit
import SwiftUI

/// A recap, in Apple's own player, so it behaves like any show: click for the transport bar,
/// left and right to scrub, Menu to leave. Swiping down opens an Episodes tab to jump to another
/// month, and near the end a Next button offers the next one.
struct RecapPlayer: UIViewControllerRepresentable {
    let library: RecapLibrary
    @Binding var recap: Recap?

    func makeCoordinator() -> Coordinator { Coordinator(library: library) }

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let vc = AVPlayerViewController()
        context.coordinator.controller = vc
        context.coordinator.onChoose = { recap = $0 }
        context.coordinator.onFinish = { recap = nil }
        if let recap { context.coordinator.play(recap) }
        return vc
    }

    func updateUIViewController(_ vc: AVPlayerViewController, context: Context) {
        // Cleared (a record started, or it ended): silence it now, not after the cover animates away.
        guard let recap else { return context.coordinator.stop() }
        if recap != context.coordinator.current { context.coordinator.play(recap) }
    }

    static func dismantleUIViewController(_ vc: AVPlayerViewController, coordinator: Coordinator) {
        coordinator.stop()
    }

    @MainActor
    final class Coordinator {
        let library: RecapLibrary
        weak var controller: AVPlayerViewController?
        var onChoose: (Recap) -> Void = { _ in }
        var onFinish: () -> Void = {}
        private(set) var current: Recap?
        private let player = AVPlayer()
        private var timeObserver: Any?
        private var endObserver: NSObjectProtocol?
        /// Seconds before the end at which Next appears.
        private let nextLead = 12.0

        init(library: RecapLibrary) {
            self.library = library
        }

        func play(_ recap: Recap) {
            saveCurrent()
            current = recap
            guard let vc = controller else { return }
            let item = AVPlayerItem(url: recap.video)
            let meta = AVMutableMetadataItem()
            meta.identifier = .commonIdentifierTitle
            meta.value = "Now Spinning · \(recap.title)" as NSString
            item.externalMetadata = [meta]
            player.replaceCurrentItem(with: item)
            vc.player = player
            vc.contextualActions = []
            vc.customInfoViewControllers = [episodesTab(playing: recap)]
            let start = library.resumePosition(recap)
            // Until the seek lands, the clock reads 0: don't save that over the resume point.
            lastSaved = start
            seeking = start > 1
            observe(item)
            if seeking {
                player.seek(to: CMTime(seconds: start, preferredTimescale: 600)) { [weak self] _ in
                    MainActor.assumeIsolated { self?.seeking = false }
                }
            }
            player.play()
        }

        func stop() {
            guard current != nil else { return }
            saveCurrent()
            current = nil
            player.pause()
            if let timeObserver { player.removeTimeObserver(timeObserver) }
            timeObserver = nil
            if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
            endObserver = nil
        }

        private func saveCurrent() {
            guard let current, player.currentItem != nil, !seeking else { return }
            let at = player.currentTime().seconds
            let total = player.currentItem?.duration.seconds
            library.save(current, position: at.isFinite ? at : 0, duration: total?.isFinite == true ? total : nil)
        }

        private func observe(_ item: AVPlayerItem) {
            if let timeObserver { player.removeTimeObserver(timeObserver) }
            timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 1, preferredTimescale: 600), queue: .main) { [weak self] time in
                MainActor.assumeIsolated { self?.tick(time.seconds) }
            }
            if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
            endObserver = NotificationCenter.default.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self, let current = self.current else { return }
                    self.library.save(current, position: current.seconds ?? 0, duration: current.seconds)
                    self.onFinish()
                }
            }
        }

        private var lastSaved = 0.0
        private var seeking = false

        private func tick(_ at: Double) {
            guard let current, let vc = controller, at.isFinite else { return }
            if abs(at - lastSaved) >= 5 {
                lastSaved = at
                saveCurrent()
            }
            let total = player.currentItem?.duration.seconds ?? current.seconds ?? 0
            let showNext = total.isFinite && total > 0 && at >= total - nextLead
            if showNext, vc.contextualActions.isEmpty, let next = library.next(after: current) {
                vc.contextualActions = [UIAction(title: "Next: \(next.title)", image: UIImage(systemName: "forward.end.fill")) { [weak self] _ in
                    self?.onChoose(next)
                }]
            } else if !showNext, !vc.contextualActions.isEmpty {
                vc.contextualActions = []
            }
        }

        private func episodesTab(playing: Recap) -> UIViewController {
            let host = UIHostingController(rootView: EpisodeStrip(library: library, playing: playing) { [weak self] r in
                self?.onChoose(r)
            })
            host.title = "Episodes"
            host.preferredContentSize = CGSize(width: 1920, height: 360)
            return host
        }
    }
}

/// The player's Episodes tab: every month in one row, newest last, the one playing marked.
private struct EpisodeStrip: View {
    let library: RecapLibrary
    let playing: Recap
    let choose: (Recap) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            LazyHStack(spacing: 40) {
                ForEach(library.recaps.reversed()) { r in
                    Button { choose(r) } label: {
                        EpisodeTile(recap: r, library: library, width: 400, caption: r == playing ? "Playing" : nil)
                    }
                    .buttonStyle(.card)
                }
            }
            .padding(.horizontal, 80)
            .padding(.vertical, 30)
        }
        .scrollClipDisabled()
    }
}
