#if os(iOS)
  import UIKit
  import Testing
  @testable import Tellfix

  @MainActor
  struct NativeTests {
    @Test func maskAndBake() throws {
      let root = UIView(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
      let field = UITextField(frame: CGRect(x: 5, y: 10, width: 70, height: 20))
      field.isSecureTextEntry = true
      let view = UIView(frame: CGRect(x: 10, y: 40, width: 40, height: 30))
      view.tellfixMasked = true
      root.addSubview(field)
      root.addSubview(view)
      #expect(root.masks(in: root) == [field.frame, view.frame])
      view.isHidden = true
      #expect(root.masks(in: root) == [field.frame])

      let image = UIGraphicsImageRenderer(size: root.bounds.size).image { ctx in
        UIColor.white.setFill()
        ctx.fill(root.bounds)
      }
      let capture = Capture(windows: [], space: root, scale: 3, supplied: image)
      let (blank, scale) = try capture.bake([])
      let (marked, _) = try capture.bake([Mark(tool: .box, points: [.zero, CGPoint(x: 50, y: 50)])])
      #expect(scale == 2)
      #expect(UIImage(data: marked)?.cgImage?.width == 200)
      #expect(marked != blank)
    }

    @Test func stopEndsTheClient() {
      Tellfix.start(projectKey: "pk_stop", options: .init(trigger: .manual))
      #expect(Tellfix.isEnabled)
      Tellfix.stop()
      #expect(!Tellfix.isEnabled)
      Tellfix.stop()
    }

    @Test func metadataAndDrop() async throws {
      let client = Client(
        projectKey: "pk_native",
        options: .init(trigger: .manual, endpoint: URL(string: "http://127.0.0.1:1")!))
      client.identity = Identity(id: "user")
      client.fields = [ReportField(label: "Plan", value: "Pro")]
      client.logs = ["error"]
      let meta = client.metadata(
        size: CGSize(width: 393, height: 852), scale: 2, screen: "Checkout", network: "wifi")
      #expect(meta.title == "Checkout")
      #expect(meta.device.orientation == "portrait")
      #expect(meta.device.network == "wifi")
      #expect(meta.sdk.name == "tellfix-ios")
      #expect(meta.userAgent.contains(meta.app.id))
      #expect(meta.identity?.id == "user")
      #expect(meta.fields.first?.value == "Pro")
      #expect(meta.consoleErrors == ["error"])
      client.filter = { _ in nil }
      let outcome = try await client.submit(fixture())
      #expect(outcome == .dropped)
    }
  }
#endif
