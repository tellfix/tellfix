import AVFoundation
import Foundation
import ImageIO

public enum Replay: Sendable {
  case off
  case rolling(seconds: Int)
}

struct ReplayBuffer: Sendable {
  struct Frame: Sendable {
    var time: Int
    let png: Data
  }
  private var frames: [Frame] = []
  private var size: CGSize = .zero
  let seconds: Int
  // Written out: before Swift 6.2 the private properties hide the implicit one.
  init(seconds: Int) { self.seconds = seconds }

  mutating func add(_ png: Data, size: CGSize, now: Int) {
    if self.size != size {
      frames = []
      self.size = size
    }
    if frames.last?.png != png { frames.append(Frame(time: now, png: png)) }
    while frames.count > 1
      && (frames[1].time <= now - seconds * 1000 || frames.count > 121
        || frames.reduce(0, { $0 + $1.png.count }) > 8 * 1024 * 1024)
    { frames.removeFirst() }
  }

  func finish(now: Int) -> [Frame] {
    guard let first = frames.first, let last = frames.last else { return [] }
    let start = max(first.time, now - seconds * 1000)
    // The clip opens on the frame that was showing when the window began. Two
    // frames at the same time would make the encoder fail.
    let opening = frames.lastIndex { $0.time <= start } ?? 0
    var result = frames[opening...].map { Frame(time: max(0, $0.time - start), png: $0.png) }
    let end = max(100, now - start)
    if last.time - start < end { result.append(Frame(time: end, png: last.png)) }
    return result
  }

  static func encode(_ frames: [Frame]) async throws -> Data {
    let file = FileManager.default.temporaryDirectory.appendingPathComponent(
      UUID().uuidString + ".mp4")
    defer { try? FileManager.default.removeItem(at: file) }
    let error = UploadError("Replay unavailable. No recording was attached.")
    func decode(_ frame: Frame) throws -> CGImage {
      guard let source = CGImageSourceCreateWithData(frame.png as CFData, nil),
        let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
      else { throw error }
      return image
    }
    guard let first = frames.first else { throw error }
    let image = try decode(first)
    let writer = try AVAssetWriter(outputURL: file, fileType: .mp4)
    let input = AVAssetWriterInput(
      mediaType: .video,
      outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: image.width,
        AVVideoHeightKey: image.height,
      ])
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(
      assetWriterInput: input,
      sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: image.width,
        kCVPixelBufferHeightKey as String: image.height,
      ])
    guard writer.canAdd(input) else { throw error }
    writer.add(input)
    guard writer.startWriting() else { throw error }
    writer.startSession(atSourceTime: .zero)
    for frame in frames {
      var waits = 0
      while !input.isReadyForMoreMediaData {
        guard writer.status == .writing, waits < 500 else { throw error }
        try await Task.sleep(nanoseconds: 10_000_000)
        waits += 1
      }
      var pixel: CVPixelBuffer?
      guard let pool = adaptor.pixelBufferPool,
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pixel) == kCVReturnSuccess, let pixel
      else { throw error }
      try autoreleasepool {
        CVPixelBufferLockBaseAddress(pixel, [])
        defer { CVPixelBufferUnlockBaseAddress(pixel, []) }
        guard
          let ctx = CGContext(
            data: CVPixelBufferGetBaseAddress(pixel), width: image.width,
            height: image.height, bitsPerComponent: 8,
            bytesPerRow: CVPixelBufferGetBytesPerRow(pixel),
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGBitmapInfo.byteOrder32Little.rawValue
              | CGImageAlphaInfo.noneSkipFirst.rawValue)
        else { throw error }
        ctx.draw(
          try decode(frame), in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
      }
      guard
        adaptor.append(
          pixel, withPresentationTime: CMTime(value: Int64(frame.time), timescale: 1000))
      else { throw error }
    }
    if let last = frames.last {
      writer.endSession(atSourceTime: CMTime(value: Int64(last.time), timescale: 1000))
    }
    input.markAsFinished()
    await writer.finishWriting()
    guard writer.status == .completed else { throw error }
    return try Data(contentsOf: file)
  }
}

#if os(iOS)
  import UIKit

  extension ReplayBuffer {
    @MainActor mutating func sample(_ window: UIWindow) {
      let size = window.bounds.size
      guard min(size.width, size.height) > 0 else { return }
      let scale = 480 / max(size.width, size.height)
      let pixels = CGSize(
        width: max(2, Int(size.width * scale) & ~1), height: max(2, Int(size.height * scale) & ~1))
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1
      format.opaque = true
      format.preferredRange = .standard
      let png = UIGraphicsImageRenderer(size: pixels, format: format).pngData { context in
        context.cgContext.scaleBy(x: scale, y: scale)
        UIColor.white.setFill()
        context.fill(window.bounds)
        // Only rasterize solid colors. Never render a label, image, web page
        // or the contents of a custom drawing layer into the replay buffer.
        @MainActor func draw(_ view: UIView) {
          guard !view.isHidden, view.alpha > 0 else { return }
          let rect = view.convert(view.bounds, to: window)
          if view.tellfixMasked || view.subviews.isEmpty || view is UITextInput || view is UILabel
            || view is UIImageView
          {
            (view.tellfixMasked ? UIColor.black : UIColor.darkGray).setFill()
            context.fill(rect)
            return
          }
          if let color = view.backgroundColor, color.cgColor.colorSpace?.model != .pattern {
            color.setFill()
            context.fill(rect)
          }
          for child in view.subviews { draw(child) }
        }
        draw(window)
        UIColor.black.setFill()
        for rect in window.masks(in: window) { context.fill(rect) }
      }
      add(png, size: size, now: Trail.now)
    }
  }
#endif
