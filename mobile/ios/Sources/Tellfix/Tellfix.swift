#if os(iOS)
  import Network
  import SwiftUI
  import UIKit

  @MainActor
  public enum Tellfix {
    public enum Trigger: Sendable { case shake, button, manual }

    public struct Options {
      public var trigger: Trigger
      public var optIn, voiceNotes: Bool
      public var endpoint: URL
      public var sdk: Metadata.SDK
      public init(
        trigger: Trigger = .shake, optIn: Bool = false, voiceNotes: Bool = true,
        endpoint: URL = URL(string: "https://app.tellfix.app/ingest")!, sdk: Metadata.SDK = .init()
      ) {
        self.trigger = trigger
        self.optIn = optIn
        self.voiceNotes = voiceNotes
        self.endpoint = endpoint
        self.sdk = sdk
      }
    }

    private static var client: Client?
    public static func start(projectKey: String, options: Options = .init()) {
      client?.stop()
      client = Client(projectKey: projectKey, options: options)
      client?.start()
    }

    public static func stop() {
      client?.stop()
      client = nil
    }

    public static func identify(_ identity: Identity?) { client?.identity = identity }
    public static func setFields(_ fields: [ReportField]) { client?.fields = fields }
    public static func setScreen(_ title: String?, url: URL? = nil) {
      client?.title = title
      client?.url = url
    }
    public static func clearLogs() { client?.logs = [] }
    public static func log(_ message: String, level: LogLevel = .error) {
      guard let client else { return }
      client.logs.append("[\(level.rawValue)] " + message.clipped(3980))
      if client.logs.count > 20 { client.logs.removeFirst() }
    }
    public static func beforeSend(_ hook: (@MainActor (Report) async -> Report?)?) {
      client?.filter = hook
    }
    public static func setScreenshotProvider(_ provider: (@MainActor () async -> UIImage?)?) {
      client?.provider = provider
    }
    public static func dismiss() { client?.close() }
    public static func onResult(_ handler: (@MainActor (Delivery) -> Void)?) {
      client?.result = handler
    }
    public static var isEnabled: Bool { client?.consent.enabled ?? false }
    public static func enable() {
      client?.consent.enabled = true
      client?.refresh()
    }
    public static func disable() {
      client?.consent.enabled = false
      client?.refresh()
    }
    @discardableResult public static func handle(_ url: URL) -> Bool {
      guard client?.consent.handle(url) == true else { return false }
      client?.refresh()
      return true
    }

    public static func open(
      _ kind: IssueKind? = nil, screenshot: UIImage? = nil, in scene: UIWindowScene? = nil
    ) {
      client?.open(kind, screenshot: screenshot, scene: scene)
    }

    static func shake(in scene: UIWindowScene?) {
      guard client?.options.trigger == .shake, isEnabled else { return }
      client?.open(nil, scene: scene)
    }
  }

  public struct TellfixButton: View {
    public init() {}
    public var body: some View {
      Button {
        Tellfix.open()
      } label: {
        Label("Send feedback", systemImage: "bubble.left")
      }
    }
  }

  final class FeedbackWindow: UIWindow {
    var floating = false
    override var canBecomeKey: Bool { !floating }
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
      let hit = super.hitTest(point, with: event)
      return floating && hit === rootViewController?.view ? nil : hit
    }
  }

  extension UIWindow {
    // Install on UIWindow only. Its motionEnded is UIResponder's, which passes
    // the event to the next responder by the selector it was called with, so
    // the original has to be called by its own.
    fileprivate static let installShake: Void = {
      let selector = #selector(UIResponder.motionEnded(_:with:))
      guard let method = class_getInstanceMethod(UIWindow.self, selector) else { return }
      typealias Motion = @convention(c) (UIWindow, Selector, UIEvent.EventSubtype, UIEvent?) -> Void
      let original = unsafeBitCast(method_getImplementation(method), to: Motion.self)
      let hook: @convention(block) (UIWindow, UIEvent.EventSubtype, UIEvent?) -> Void = {
        window, motion, event in
        original(window, selector, motion, event)
        if motion == .motionShake { Tellfix.shake(in: window.windowScene) }
      }
      class_replaceMethod(
        UIWindow.self, selector, imp_implementationWithBlock(hook), method_getTypeEncoding(method))
    }()
  }

  @MainActor
  final class Client: NSObject {
    let options: Tellfix.Options
    let consent: Consent
    let outbox: Outbox
    var fields: [ReportField] = []
    var logs: [String] = []
    var identity: Identity?
    var title: String?
    var url: URL?
    var filter: (@MainActor (Report) async -> Report?)?
    var provider: (@MainActor () async -> UIImage?)?
    var result: (@MainActor (Delivery) -> Void)?
    private let monitor = NWPathMonitor()
    private var button: FeedbackWindow?
    private var overlay: FeedbackWindow?
    private weak var previous: UIWindow?
    private var opening: Task<Void, Never>?

    init(projectKey: String, options: Tellfix.Options) {
      self.options = options
      consent = Consent(projectKey: projectKey, optIn: options.optIn)
      outbox = Outbox(projectKey: projectKey, endpoint: options.endpoint)
    }

    func start() {
      if options.trigger == .shake { _ = UIWindow.installShake }
      monitor.start(queue: DispatchQueue(label: "app.tellfix.path"))
      NotificationCenter.default.addObserver(
        self, selector: #selector(refresh), name: UIScene.didActivateNotification, object: nil)
      NotificationCenter.default.addObserver(
        self, selector: #selector(disconnect), name: UIScene.didDisconnectNotification, object: nil)
      refresh()
      Task { await outbox.retry() }
      #if DEBUG
        if options.voiceNotes && !Voice.available {
          print("Tellfix: add NSMicrophoneUsageDescription to enable voice notes.")
        }
      #endif
    }

    func stop() {
      NotificationCenter.default.removeObserver(self)
      monitor.cancel()
      close()
      button?.isHidden = true
      button = nil
    }

    @objc private func disconnect(_ notification: Notification) {
      guard let scene = notification.object as? UIWindowScene else { return }
      if overlay?.windowScene === scene { close() }
      if button?.windowScene === scene {
        button = nil
        refresh()
      }
    }

    private var activeScene: UIWindowScene? {
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        .first { $0.activationState == .foregroundActive && $0.keyWindow != nil }
    }

    @objc func refresh() {
      button?.isHidden = true
      button = nil
      guard consent.enabled, options.trigger == .button, overlay == nil, let scene = activeScene
      else { return }
      let window = FeedbackWindow(windowScene: scene)
      window.backgroundColor = .clear
      window.floating = true
      window.windowLevel = .normal + 1
      let controller = UIViewController()
      controller.view.backgroundColor = .clear
      window.rootViewController = controller
      let control = UIButton(type: .system)
      control.configuration = .filled()
      control.configuration?.cornerStyle = .capsule
      control.configuration?.image = UIImage(systemName: "bubble.left.fill")
      control.accessibilityLabel = "Report feedback"
      control.addAction(
        UIAction { [weak self, weak scene] _ in self?.open(nil, scene: scene) }, for: .touchUpInside
      )
      control.translatesAutoresizingMaskIntoConstraints = false
      controller.view.addSubview(control)
      let guide = controller.view.safeAreaLayoutGuide
      NSLayoutConstraint.activate([
        control.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
        control.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -16),
        control.widthAnchor.constraint(equalToConstant: 52),
        control.heightAnchor.constraint(equalToConstant: 52),
      ])
      button = window
      window.isHidden = false
    }

    func open(_ kind: IssueKind?, screenshot: UIImage? = nil, scene: UIWindowScene?) {
      guard overlay == nil, opening == nil, let scene = scene ?? activeScene else { return }
      opening = Task {
        defer { opening = nil }
        var supplied = screenshot
        if kind != .feature && supplied == nil { supplied = await provider?() }
        guard !Task.isCancelled, scene.activationState == .foregroundActive else { return }
        let capture =
          kind == .feature
          ? nil
          : Capture(
            windows: scene.windows, space: scene.coordinateSpace,
            scale: scene.screen.scale, supplied: supplied)
        previous = scene.keyWindow
        let screen = metadata(scene: scene, scale: capture?.image.scale ?? scene.screen.scale)
        let flow = Flow(
          client: self, scene: scene, capture: capture, metadata: screen, initial: kind)
        let window = FeedbackWindow(windowScene: scene)
        window.windowLevel = .alert + 1
        window.rootViewController = UIHostingController(rootView: flow)
        button?.isHidden = true
        overlay = window
        window.makeKeyAndVisible()
      }
    }

    func close() {
      opening?.cancel()
      let restore = overlay?.isKeyWindow == true
      overlay?.isHidden = true
      overlay?.rootViewController = nil
      overlay = nil
      if restore { previous?.makeKey() }
      refresh()
    }

    func submit(_ report: Report) async throws -> Delivery {
      var clean = report
      if let filter {
        guard let filtered = await filter(report) else { return .dropped }
        clean = filtered
      }
      return try await outbox.submit(clean)
    }

    func metadata(scene: UIWindowScene, scale: CGFloat) -> Metadata {
      var controller = scene.keyWindow?.rootViewController
      while let next = controller?.presentedViewController { controller = next }
      controller = (controller as? UINavigationController)?.visibleViewController ?? controller
      let screen =
        title ?? controller.map {
          String(String(describing: type(of: $0)).prefix { $0 != "<" })
        } ?? "Screen"
      let path = monitor.currentPath
      let network: String
      if path.status != .satisfied {
        network = "offline"
      } else if path.usesInterfaceType(.wifi) {
        network = "wifi"
      } else if path.usesInterfaceType(.cellular) {
        network = "cellular"
      } else if path.usesInterfaceType(.wiredEthernet) {
        network = "ethernet"
      } else {
        network = "unknown"
      }
      return metadata(
        size: scene.coordinateSpace.bounds.size, scale: scale, screen: screen, network: network)
    }

    func metadata(size: CGSize, scale: CGFloat, screen: String, network: String) -> Metadata {
      let bundle = Bundle.main
      // The server refuses a report with a blank or overlong value here.
      func value(_ key: String, _ limit: Int = 50) -> String? {
        let text = (bundle.object(forInfoDictionaryKey: key) as? String)?.trimmed ?? ""
        return text.isEmpty ? nil : text.clipped(limit)
      }
      let app = Metadata.App(
        id: bundle.bundleIdentifier ?? "unknown",
        name: value("CFBundleDisplayName", 100) ?? value("CFBundleName", 100),
        version: value("CFBundleShortVersionString") ?? "0", build: value("CFBundleVersion") ?? "0")
      var system = utsname()
      uname(&system)
      let model = withUnsafeBytes(of: &system.machine) {
        String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self)
      }
      let device = Metadata.Device(
        model: ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? model,
        manufacturer: "Apple", osName: UIDevice.current.systemName,
        osVersion: UIDevice.current.systemVersion,
        orientation: size.width > size.height ? "landscape" : "portrait", network: network)
      let agent =
        "Tellfix-iOS/\(options.sdk.version) (\(device.model); \(device.osName) \(device.osVersion)) \(app.id)/\(app.version) (\(app.build))"
      return Metadata(
        url: url?.absoluteString ?? "", title: screen,
        viewport: .init(width: size.width, height: size.height),
        devicePixelRatio: scale, userAgent: agent,
        language: Locale.preferredLanguages.first ?? "en",
        timezone: TimeZone.current.identifier, consoleErrors: logs, identity: identity,
        fields: fields,
        app: app, device: device, sdk: options.sdk)
    }
  }
#endif
