#if os(iOS)
  import UIKit
  import Testing
  @testable import Tellfix

  @MainActor
  struct NativeTests {
    @Test func maskingAndConsentInTheTrail() throws {
      let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 200, height: 400))
      let group = UIView(frame: window.bounds)
      let field = UITextField(frame: CGRect(x: 10, y: 10, width: 100, height: 30))
      field.accessibilityIdentifier = "account"
      field.accessibilityLabel = "Private name"
      field.text = "Private value"
      window.addSubview(group)
      group.addSubview(field)
      group.tellfixMasked = true
      #expect(field.trailIdentifier(in: window) == nil)
      group.tellfixMasked = false
      field.isSecureTextEntry = true
      #expect(field.trailIdentifier(in: window) == nil)
      field.isSecureTextEntry = false
      #expect(field.trailIdentifier(in: window) == "account")
      let key = UUID().uuidString
      let client = Client(
        projectKey: key, options: .init(trigger: .manual, optIn: true, trail: true))
      defer {
        client.stop()
        UserDefaults.standard.removeObject(forKey: client.consent.key)
      }
      client.configure()
      client.add(.init("screen", name: "Before permission"))
      client.consent.enabled = true
      client.configure()
      client.add(.init("input", field: field.trailIdentifier(in: window)))
      let data = try #require(client.history.snapshot(trail: true).events)
      let text = String(decoding: data, as: UTF8.self)
      #expect(text.contains("account"))
      #expect(!text.contains("Private"))
      #expect(!text.contains("Before permission"))
      client.consent.enabled = false
      client.configure()
      let cleared = try #require(client.history.snapshot(trail: true).events)
      #expect(try JSONDecoder().decode(Trail.Log.self, from: cleared).events.isEmpty)
    }

    @Test func replayHoldsNoContent() throws {
      let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 240, height: 480))
      let root = UIView(frame: window.bounds)
      root.backgroundColor = .yellow
      window.addSubview(root)
      let label = UILabel(frame: CGRect(x: 0, y: 0, width: 240, height: 60))
      label.text = "4242 4242"
      label.textColor = .red
      label.backgroundColor = .green
      let masked = UIView(frame: CGRect(x: 0, y: 100, width: 240, height: 60))
      masked.backgroundColor = .cyan
      masked.tellfixMasked = true
      let field = UITextField(frame: CGRect(x: 0, y: 200, width: 240, height: 60))
      field.isSecureTextEntry = true
      field.text = "hunter2"
      field.backgroundColor = .magenta
      [label, masked, field].forEach(root.addSubview)
      window.isHidden = false
      var buffer = ReplayBuffer(seconds: 30)
      buffer.sample(window)
      let png = try #require(buffer.finish(now: Trail.now).first?.png)
      let image = try #require(UIImage(data: png)?.cgImage)
      #expect(image.width == 240)
      var bytes = [UInt8](repeating: 0, count: image.width * image.height * 4)
      let context = try #require(
        CGContext(
          data: &bytes, width: image.width, height: image.height, bitsPerComponent: 8,
          bytesPerRow: image.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
          bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
      context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
      func color(_ y: Int) -> [UInt8] { Array(bytes[((y * image.width + 120) * 4)...].prefix(3)) }
      let text = color(30)
      #expect(text[0] == text[1] && text[1] == text[2])
      #expect(color(130) == [0, 0, 0])
      #expect(color(230) == [0, 0, 0])
      #expect(color(400) == [255, 255, 0])
    }

    @Test func aHookThatRemovesTheCrashSettlesIt() async throws {
      let key = UUID().uuidString
      let client = Client(
        projectKey: key,
        options: .init(trigger: .manual, endpoint: URL(string: "http://127.0.0.1:1")!))
      defer { client.stop() }
      let now = Trail.now
      var last = Trail(build: "7", now: now - 60_000)
      last.prune(now - 30_000)
      client.history = Trail(build: "7", now: now - 1_000, saved: last)
      client.history.receive(
        Diagnostic(kind: "crash", at: now, reason: "r", stack: "s", appVersion: "1", build: "7"),
        since: now - 60_000)
      var report = try fixture()
      report.crash = client.history.snapshot(trail: false).crash
      #expect(report.crash != nil)
      client.filter = {
        var clean = $0
        clean.crash = nil
        return clean
      }
      #expect(try await client.submit(report) == .queued)
      #expect(client.history.pending == nil)
    }

    @Test func removesOnlyExpiredCheckpointsOfOtherKeys() throws {
      let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      defer { try? FileManager.default.removeItem(at: folder) }
      let old = Trail(build: "1", now: Trail.now - 2 * 86_400_000)
      let recent = Trail(build: "2")
      for (name, trail) in [("mine", old), ("old", old), ("recent", recent)] {
        try JSONEncoder().encode(trail).write(to: folder.appendingPathComponent(name + ".trail"))
      }
      try Data().write(to: folder.appendingPathComponent("keep.upload"))
      #expect(Journal.load(folder.appendingPathComponent("mine.trail")) == old)
      let left = try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted()
      #expect(left == ["keep.upload", "mine.trail", "recent.trail"])
    }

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
