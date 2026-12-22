import CoreGraphics
import CoreText
import Foundation

enum Tool: String, CaseIterable {
  case box = "Box"
  case arrow = "Arrow"
  case pen = "Pen"
  case text = "Text"
}

struct Mark {
  var tool: Tool
  var points: [CGPoint]
  var text = ""

  private var line: CTLine {
    let attributes: [NSAttributedString.Key: Any] = [
      NSAttributedString.Key(kCTFontAttributeName as String): CTFontCreateWithName(
        "Helvetica-Bold" as CFString, 18, nil),
      NSAttributedString.Key(kCTForegroundColorFromContextAttributeName as String): true,
    ]
    return CTLineCreateWithAttributedString(
      NSAttributedString(string: text, attributes: attributes))
  }

  private var path: CGPath {
    let path = CGMutablePath()
    guard let start = points.first, let end = points.last else { return path }
    switch tool {
    case .box:
      path.addRect(
        CGRect(x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y).standardized
      )
    case .pen:
      path.addLines(between: points)
    case .arrow:
      path.addLines(between: [start, end])
      let direction = atan2(end.y - start.y, end.x - start.x)
      for offset: CGFloat in [-0.5, 0.5] {
        path.move(to: end)
        path.addLine(
          to: CGPoint(
            x: end.x - 14 * cos(direction + offset), y: end.y - 14 * sin(direction + offset)))
      }
    case .text:
      let width = CTLineGetTypographicBounds(line, nil, nil, nil)
      path.addRect(CGRect(origin: start, size: CGSize(width: width + 10, height: 28)))
    }
    return path
  }

  func draw(in context: CGContext) {
    context.saveGState()
    defer { context.restoreGState() }
    let red = CGColor(red: 0.88, green: 0.1, blue: 0.16, alpha: 1)
    context.addPath(path)
    if tool == .text, let start = points.first {
      context.setFillColor(red)
      context.fillPath()
      context.setFillColor(CGColor(gray: 1, alpha: 1))
      context.translateBy(x: start.x + 5, y: start.y + 20)
      context.scaleBy(x: 1, y: -1)
      context.textMatrix = .identity
      context.textPosition = .zero
      CTLineDraw(line, context)
    } else {
      context.setStrokeColor(red)
      context.setLineWidth(3)
      context.setLineJoin(.round)
      context.setLineCap(.round)
      context.strokePath()
    }
  }

  static func bounds(_ marks: [Mark], in size: CGSize) -> CGRect? {
    let rect = marks.reduce(CGRect.null) { $0.union($1.path.boundingBoxOfPath) }
      .intersection(CGRect(origin: .zero, size: size))
    guard !rect.isNull else { return nil }
    // Vertical and horizontal strokes still need a nonempty crop.
    return CGRect(
      x: min(rect.minX, size.width - 1), y: min(rect.minY, size.height - 1),
      width: max(1, rect.width), height: max(1, rect.height))
  }
}
