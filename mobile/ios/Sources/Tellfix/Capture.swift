#if os(iOS)
  import UIKit
  import SwiftUI

  private final class MaskMarker: UIView {}
  private struct Mask: UIViewRepresentable {
    func makeUIView(context: Context) -> UIView {
      let marker = MaskMarker()
      marker.isUserInteractionEnabled = false
      return marker
    }
    func updateUIView(_ uiView: UIView, context: Context) {}
  }

  extension View {
    public func tellfixMasked() -> some View { background(Mask()) }
  }

  @MainActor private var maskKey: UInt8 = 0
  extension UIView {
    public var tellfixMasked: Bool {
      get { objc_getAssociatedObject(self, &maskKey) as? Bool == true }
      set { objc_setAssociatedObject(self, &maskKey, newValue, .OBJC_ASSOCIATION_RETAIN_NONATOMIC) }
    }

    func masks(in space: UICoordinateSpace) -> [CGRect] {
      // Mid-animation the screen shows the presentation layer, on its way to
      // what the view already says. Cover both.
      let shown = layer.presentation()
      guard !isHidden, alpha > 0 || (shown?.opacity ?? 0) > 0 else { return [] }
      if self is MaskMarker || tellfixMasked
        || (self as? UITextInputTraits)?.isSecureTextEntry == true
      {
        var rects = [convert(bounds, to: space).integral]
        if let shown, let window, let root = window.layer.presentation() {
          let moving = window.convert(shown.convert(shown.bounds, to: root), to: space).integral
          if moving != rects[0] { rects.append(moving) }
        }
        return rects
      }
      return subviews.flatMap { $0.masks(in: space) }
    }
  }

  @MainActor
  struct Capture {
    let image: UIImage

    init(windows: [UIWindow], space: UICoordinateSpace, scale: CGFloat, supplied: UIImage?) {
      let visible = windows.filter { !$0.isHidden && $0.alpha > 0 && !($0 is FeedbackWindow) }
        .sorted { $0.windowLevel < $1.windowLevel }
      let masks = visible.flatMap { $0.masks(in: space) }
      let format = UIGraphicsImageRendererFormat()
      format.scale = min(2, scale)
      format.opaque = true
      // Without it a wide-color screen gives a 16-bit PNG, over twice the size.
      format.preferredRange = .standard
      // Drawn straight into the image, a clear window (the keyboard's stays
      // around once used) wipes what is under it. So each is drawn on its own.
      let layer = UIGraphicsImageRendererFormat()
      layer.scale = format.scale
      layer.opaque = false
      layer.preferredRange = .standard
      image = UIGraphicsImageRenderer(size: space.bounds.size, format: format).image { renderer in
        if let supplied {
          supplied.draw(in: space.bounds)
        } else {
          for window in visible {
            UIGraphicsImageRenderer(size: window.bounds.size, format: layer).image { _ in
              window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
            }.draw(in: window.convert(window.bounds, to: space))
          }
        }
        UIColor.black.setFill()
        for rect in masks { renderer.fill(rect) }
      }
    }

    func bake(_ marks: [Mark]) throws -> (Data, CGFloat) {
      for scale in [image.scale, 1] {
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.opaque = true
        format.preferredRange = .standard
        let data = UIGraphicsImageRenderer(size: image.size, format: format).pngData { renderer in
          image.draw(at: .zero)
          for mark in marks { mark.draw(in: renderer.cgContext) }
        }
        if data.count <= 5 * 1024 * 1024 { return (data, scale) }
        if scale == 1 { break }
      }
      throw UploadError("Screenshot exceeds 5 MB even at 1×.")
    }

    static func selector(at point: CGPoint, scene: UIWindowScene) -> String? {
      for window in scene.windows.sorted(by: { $0.windowLevel > $1.windowLevel })
      where !(window is FeedbackWindow) && !window.isHidden {
        var view = window.hitTest(window.convert(point, from: scene.coordinateSpace), with: nil)
        guard view != nil else { continue }
        var ids: [String] = []
        while let current = view {
          if current.tellfixMasked || (current as? UITextInputTraits)?.isSecureTextEntry == true {
            return nil
          }
          if let id = current.accessibilityIdentifier, !id.isEmpty { ids.append(id) }
          view = current.superview
        }
        return ids.isEmpty ? nil : ids.reversed().joined(separator: " > ")
      }
      return nil
    }
  }
#endif
