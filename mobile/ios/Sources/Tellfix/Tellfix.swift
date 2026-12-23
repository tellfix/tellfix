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
      public var trail, crashContext, crashPrompt: Bool
      public var replay: Replay
      public var endpoint: URL
      public var sdk: Metadata.SDK
      public init(
        trigger: Trigger = .shake, optIn: Bool = false, voiceNotes: Bool = true,
        endpoint: URL = URL(string: "https://app.tellfix.app/ingest")!, sdk: Metadata.SDK = .init(),
        trail: Bool = false, crashContext: Bool = false, crashPrompt: Bool = false,
        replay: Replay = .off
      ) {
        self.trigger = trigger
        self.optIn = optIn
        self.voiceNotes = voiceNotes
        self.endpoint = endpoint
        self.sdk = sdk
        self.trail = trail
        self.crashContext = crashContext
        self.crashPrompt = crashPrompt
        self.replay = replay
      }
    }

    private(set) static var client: Client?
    public static func start(projectKey: String, options: Options = .init()) {
      client?.stop()
      client = Client(projectKey: projectKey, options: options)
      client?.start()
    }

    @_spi(Flutter) public static func flutterInteraction(x: Double, y: Double, direction: String?) {
      guard let client, client.options.sdk.name == "tellfix-flutter" else { return }
      if let direction {
        client.add(.init("scroll", direction: direction))
      } else {
        client.add(.init("tap", point: CGPoint(x: x, y: y)))
      }
    }

    public static func stop() {
      client?.stop()
      client = nil
    }

    public static func identify(_ identity: Identity?) { client?.identity = identity }
    public static func setFields(_ fields: [ReportField]) { client?.fields = fields }
    public static func setScreen(_ title: String?, url: URL? = nil) {
      client?.title = title
      if let title { client?.add(.init("screen", name: title)) }
      client?.url = url
    }
    public static func clearLogs() {
      client?.logs = []
      client?.history.clearLogs()
    }
    public static func log(_ message: String, level: LogLevel = .error) {
      guard let client, isEnabled else { return }
      client.add(.init("log", message: message, level: level == .warning ? "warn" : level.rawValue))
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
      client?.configure()
    }
    public static func disable() {
      client?.consent.enabled = false
      client?.configure()
    }
    @discardableResult public static func handle(_ url: URL) -> Bool {
      guard client?.consent.handle(url) == true else { return false }
      client?.configure()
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
    private let journal: Journal
    private static var build: String {
      (Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "").version
    }
    var history = Trail(build: Client.build)
    var touches: [ObjectIdentifier: CGPoint] = [:]
    private var configured: Bool?
    private var prompted = false
    private weak var prompt: UIAlertController?
    private var recording: ReplayBuffer?
    private var sampling: Task<Void, Never>?
    private var opening: Task<Void, Never>?

    init(projectKey: String, options: Tellfix.Options) {
      self.options = options
      journal = Journal(key: projectKey, endpoint: options.endpoint)
      consent = Consent(projectKey: projectKey, optIn: options.optIn)
      outbox = Outbox(projectKey: projectKey, endpoint: options.endpoint)
    }

    var tracking: Bool { options.trail && configured == true && consent.enabled }
    func add(_ item: TrailEvent) {
      if tracking { history.add(item) }
    }

    func configure() {
      let enabled = consent.enabled
      guard configured != enabled else { return }
      configured = enabled
      if !enabled {
        sampling?.cancel()
        recording = nil
        touches.removeAll()
        prompt?.dismiss(animated: false)
        logs = []
        close()
      }
      let diagnostics = enabled && (options.crashContext || options.crashPrompt)
      journal.stop(clear: !diagnostics)
      history = Trail(build: Self.build, saved: diagnostics ? journal.start(self) : nil)
      if !options.trail { history.clearSteps() }
      add(.init("launch"))
      refresh()
    }

    @objc private func background() {
      add(.init("app", state: "background"))
      sampling?.cancel()
      recording = nil
      touches.removeAll()
      journal.rest()
    }

    @objc private func foreground() {
      add(.init("app", state: "foreground"))
      journal.watch()
    }

    func ask() {
      guard options.crashPrompt, !prompted, consent.enabled, overlay == nil, opening == nil,
        // The app recovered from a hang, so it did not close.
        history.pending?.kind == "crash", let scene = activeScene,
        var presenter = scene.keyWindow?.rootViewController
      else { return }
      while let next = presenter.presentedViewController { presenter = next }
      guard presenter.viewIfLoaded?.window != nil else { return }
      prompted = true
      let alert = UIAlertController(
        title: "The app closed unexpectedly. Tell us what happened?",
        message: nil, preferredStyle: .alert)
      alert.addAction(
        UIAlertAction(title: "Report", style: .default) { [weak self] _ in
          self?.open(.bug, scene: scene, crashOnly: true)
        })
      alert.addAction(
        UIAlertAction(title: "Dismiss", style: .cancel) { [weak self] _ in
          self?.history.consume()
          self?.journal.save()
        })
      prompt = alert
      presenter.present(alert, animated: true)
    }

    func record(in scene: UIWindowScene) {
      guard case .rolling(let seconds) = options.replay, consent.enabled else { return }
      recording = ReplayBuffer(seconds: min(60, max(30, seconds)))
      close()
      sampling = Task { [weak self, weak scene] in
        while !Task.isCancelled {
          if let scene, scene.activationState == .foregroundActive, let window = scene.keyWindow,
            self?.button?.windowScene === scene, self?.button?.isHidden == false
          {
            self?.recording?.sample(window)
          }
          try? await Task.sleep(nanoseconds: 500_000_000)
        }
      }
    }

    func start() {
      if options.trigger == .shake { _ = UIWindow.installShake }
      if options.trail {
        _ = UIWindow.installTrail
        for name in [UITextField.textDidChangeNotification, UITextView.textDidChangeNotification] {
          NotificationCenter.default.addObserver(
            self, selector: #selector(input), name: name, object: nil)
        }
        monitor.pathUpdateHandler = { [weak self] path in
          let status = path.tellfixStatus
          Task { @MainActor in self?.add(.init("network", status: status)) }
        }
      }
      NotificationCenter.default.addObserver(
        self, selector: #selector(background), name: UIApplication.didEnterBackgroundNotification,
        object: nil)
      NotificationCenter.default.addObserver(
        self, selector: #selector(foreground), name: UIApplication.willEnterForegroundNotification,
        object: nil)
      monitor.start(queue: DispatchQueue(label: "app.tellfix.path"))
      NotificationCenter.default.addObserver(
        self, selector: #selector(refresh), name: UIScene.didActivateNotification, object: nil)
      NotificationCenter.default.addObserver(
        self, selector: #selector(disconnect), name: UIScene.didDisconnectNotification, object: nil)
      configure()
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
      configured = false
      journal.stop(clear: false)
      prompted = true
      prompt?.dismiss(animated: false)
      sampling?.cancel()
      recording = nil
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
      ask()
      guard consent.enabled, options.trigger == .button || recording != nil, overlay == nil,
        let scene = activeScene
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
      if recording != nil {
        control.configuration?.image = UIImage(systemName: "stop.circle.fill")
        control.configuration?.title = "Stop replay"
        control.accessibilityLabel = "Stop replay"
        control.tintColor = .systemRed
      }
      control.addAction(
        UIAction { [weak self, weak scene] _ in self?.open(nil, scene: scene) }, for: .touchUpInside
      )
      control.translatesAutoresizingMaskIntoConstraints = false
      controller.view.addSubview(control)
      let guide = controller.view.safeAreaLayoutGuide
      NSLayoutConstraint.activate([
        control.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
        control.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -16),
        control.widthAnchor.constraint(equalToConstant: recording == nil ? 52 : 172),
        control.heightAnchor.constraint(equalToConstant: 52),
      ])
      button = window
      window.isHidden = false
    }

    func open(
      _ kind: IssueKind?, screenshot: UIImage? = nil, scene: UIWindowScene?,
      crashOnly: Bool = false
    ) {
      guard overlay == nil, opening == nil, let scene = scene ?? activeScene else { return }
      let now = Trail.now
      let snapshot = history.snapshot(trail: tracking, now: now)
      let frames = recording?.finish(now: now)
      recording = nil
      sampling?.cancel()
      let skip = kind == .feature || frames != nil || crashOnly
      opening = Task {
        defer { opening = nil }
        var supplied = screenshot
        if !skip && supplied == nil { supplied = await provider?() }
        guard !Task.isCancelled, scene.activationState == .foregroundActive else { return }
        let capture =
          skip
          ? nil
          : Capture(
            windows: scene.windows, space: scene.coordinateSpace,
            scale: scene.screen.scale, supplied: supplied)
        var video: Data?
        if let frames { video = try? await ReplayBuffer.encode(frames) }
        guard !Task.isCancelled, scene.activationState == .foregroundActive else { return }
        previous = scene.keyWindow
        let screen = metadata(scene: scene, scale: capture?.image.scale ?? scene.screen.scale)
        // Without a picture the chooser has no way to report the crash.
        let crashed = kind == nil && frames == nil && capture == nil && snapshot.crash != nil
        let flow = Flow(
          client: self, scene: scene, capture: capture, metadata: screen,
          initial: video != nil || crashed ? .bug : (frames != nil ? nil : kind),
          events: snapshot.events, crash: snapshot.crash, video: video,
          replayFailed: frames != nil && video == nil)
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
      if clean.events == report.events
        && (clean.metadata.consoleErrors != report.metadata.consoleErrors
          || clean.metadata.title != report.metadata.title)
      {
        clean.events = nil
      }
      guard consent.enabled || (clean.events == nil && clean.crash == nil && clean.video == nil)
      else { return .dropped }
      // The form keeps its copy for another try. Later reports must not repeat
      // it, or one the hook took out, even if the app closes while uploading.
      if report.crash != nil {
        history.consume()
        journal.save()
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
      let network = monitor.currentPath.tellfixStatus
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
