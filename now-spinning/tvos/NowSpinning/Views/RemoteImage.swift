import ImageIO
import SwiftUI
import UIKit

/// Images from the site and from Shazam, kept for the life of the app.
actor ImageCache {
    static let shared = ImageCache()

    enum Detail {
        /// As it was sent.
        case whole
        /// At most 1200 pixels a side: a thumbnail or a blurred backdrop. A night can have twenty
        /// photos, and a whole one is about 12 MB decoded.
        case small
    }
    private struct Key: Hashable {
        let url: URL
        let detail: Detail
    }

    private var images: [Key: UIImage] = [:]
    private var loading: [Key: Task<UIImage?, Never>] = [:]
    /// Least recently used first.
    private var order: [Key] = []
    /// Decoded. Enough for a night's thumbnails, or the covers either side of the shelf's open record
    /// (about 1.4 MB each), with the last few whole photos.
    private let limit = 240_000_000
    private var bytes = 0

    func image(for url: URL, detail: Detail = .whole) async -> UIImage? {
        let key = Key(url: url, detail: detail)
        if let hit = images[key] {
            order.removeAll { $0 == key }
            order.append(key)
            return hit
        }
        if let task = loading[key] { return await task.value }
        let task = Task<UIImage?, Never>.detached(priority: .userInitiated) {
            guard let (data, response) = try? await URLSession.shared.data(from: url),
                  (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
            if detail == .small { return Self.small(data) }
            guard let image = UIImage(data: data) else { return nil }
            // Decoded here, so that scrolling past a cover doesn't wait for it.
            return await image.byPreparingForDisplay() ?? image
        }
        loading[key] = task
        let image = await task.value
        loading[key] = nil
        guard let image else { return nil }
        images[key] = image
        order.append(key)
        bytes += Self.size(of: image)
        while bytes > limit, order.count > 1, let old = images.removeValue(forKey: order.removeFirst()) {
            bytes -= Self.size(of: old)
        }
        return image
    }

    private static func size(of image: UIImage) -> Int {
        guard let cg = image.cgImage else { return 0 }
        return cg.bytesPerRow * cg.height
    }

    private static func small(_ data: Data) -> UIImage? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: 1200,
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: image)
    }
}

/// An image filling its frame, cropped around a focal point (`fx`, `fy`, 0–1), like the page's
/// `background-position`. Draws nothing until it loads; a failed load stays empty.
struct FocalImage: View {
    let url: URL
    var fx: Double = 0.5
    var fy: Double = 0.5
    var detail: ImageCache.Detail = .whole
    @State private var image: UIImage?

    var body: some View {
        GeometryReader { geo in
            if let image {
                let size = image.size
                let scale = max(geo.size.width / max(size.width, 1), geo.size.height / max(size.height, 1))
                let w = size.width * scale, h = size.height * scale
                // Put the focal point at the centre, without showing past an edge.
                let x = min(0, max(geo.size.width - w, geo.size.width / 2 - fx * w))
                let y = min(0, max(geo.size.height - h, geo.size.height / 2 - fy * h))
                Image(uiImage: image)
                    .resizable()
                    .frame(width: w, height: h)
                    .offset(x: x, y: y)
            }
        }
        .clipped()
        .task(id: url) { image = await ImageCache.shared.image(for: url, detail: detail) }
    }
}

/// An image showing exactly `box` (fractions of the image) in its frame: the thumbnail's 4:5 box
/// in a 4:5 frame, like the page's `background-size` and `background-position` for it.
///
/// The Worker can't see the image's size. A box that doesn't match the frame's shape on the real
/// image would stretch it, so that falls back to filling the frame around the box's centre.
struct BoxImage: View {
    let url: URL
    let box: CGRect
    var detail: ImageCache.Detail = .whole
    @State private var image: UIImage?

    var body: some View {
        GeometryReader { geo in
            if let image {
                let size = image.size
                let boxShape = (box.width * size.width) / max(box.height * size.height, 1)
                let frameShape = geo.size.width / max(geo.size.height, 1)
                if abs(boxShape / frameShape - 1) <= 0.025 {
                    let w = geo.size.width / box.width, h = geo.size.height / box.height
                    Image(uiImage: image)
                        .resizable()
                        .frame(width: w, height: h)
                        .offset(x: -box.minX * w, y: -box.minY * h)
                } else {
                    FocalImage(url: url, fx: box.midX, fy: box.midY, detail: detail)
                }
            }
        }
        .clipped()
        .task(id: url) { image = await ImageCache.shared.image(for: url, detail: detail) }
    }
}

/// An image as large as fits in its frame, uncropped. The small one stands in until the whole one is
/// here.
struct WholeImage: View {
    let url: URL
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                    .shadow(color: .black.opacity(0.55), radius: 45, y: 40)
            }
        }
        .task(id: url) {
            image = await ImageCache.shared.image(for: url, detail: .small)
            if let whole = await ImageCache.shared.image(for: url) { image = whole }
        }
    }
}
