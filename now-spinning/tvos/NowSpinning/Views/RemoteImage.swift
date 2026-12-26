import SwiftUI
import UIKit

/// Images from the site and from Shazam, kept for the life of the app.
actor ImageCache {
    static let shared = ImageCache()
    private var images: [URL: UIImage] = [:]
    private var loading: [URL: Task<UIImage?, Never>] = [:]
    /// Least recently used first.
    private var order: [URL] = []
    /// Enough for the covers either side of the shelf's open record. A cover is about 1.4 MB decoded.
    private let limit = 48

    func image(for url: URL) async -> UIImage? {
        if let hit = images[url] {
            order.removeAll { $0 == url }
            order.append(url)
            return hit
        }
        if let task = loading[url] { return await task.value }
        let task = Task<UIImage?, Never> {
            guard let (data, response) = try? await URLSession.shared.data(from: url),
                  (response as? HTTPURLResponse)?.statusCode == 200,
                  let image = UIImage(data: data) else { return nil }
            // Decoded here, so that scrolling past a cover doesn't wait for it.
            return await image.byPreparingForDisplay() ?? image
        }
        loading[url] = task
        let image = await task.value
        loading[url] = nil
        guard let image else { return nil }
        images[url] = image
        order.append(url)
        if order.count > limit { images[order.removeFirst()] = nil }
        return image
    }
}

/// An image filling its frame, cropped around a focal point (`fx`, `fy`, 0–1), like the page's
/// `background-position`. Draws nothing until it loads; a failed load stays empty.
struct FocalImage: View {
    let url: URL
    var fx: Double = 0.5
    var fy: Double = 0.5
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
        .task(id: url) { image = await ImageCache.shared.image(for: url) }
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
                    FocalImage(url: url, fx: box.midX, fy: box.midY)
                }
            }
        }
        .clipped()
        .task(id: url) { image = await ImageCache.shared.image(for: url) }
    }
}
