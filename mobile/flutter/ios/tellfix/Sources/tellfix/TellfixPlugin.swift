import Flutter
import UIKit
#if SWIFT_PACKAGE
  @_spi(Flutter) import TellfixNative
#endif

extension Field {
  var native: ReportField {
    ReportField(
      label: label, value: value,
      type: type.flatMap { ReportField.FieldType(rawValue: String(describing: $0)) },
      highlight: highlight)
  }
}

@MainActor
public final class TellfixPlugin: NSObject, @preconcurrency FlutterPlugin, @preconcurrency TellfixHost {
  private static weak var owner: TellfixPlugin?
  private let frames: TellfixFramesProtocol

  init(frames: TellfixFramesProtocol) {
    self.frames = frames
  }

  public static func register(with registrar: FlutterPluginRegistrar) {
    let messenger = registrar.messenger()
    let plugin = TellfixPlugin(frames: TellfixFrames(binaryMessenger: messenger))
    TellfixHostSetup.setUp(binaryMessenger: messenger, api: plugin)
    registrar.publish(plugin)
  }

  public func detachFromEngine(for registrar: FlutterPluginRegistrar) {
    TellfixHostSetup.setUp(binaryMessenger: registrar.messenger(), api: nil)
    stop()
  }

  func start(
    projectKey: String, endpoint: String?, trigger: TellfixTrigger,
    optIn: Bool, voiceNotes: Bool, runtime: String,
    trail: Bool, crashContext: Bool, crashPrompt: Bool, replaySeconds: Int64
  ) throws {
    var options = Tellfix.Options(
      optIn: optIn, voiceNotes: voiceNotes,
      sdk: .init(name: "tellfix-flutter", version: "0.1.0"))
    options.trail = trail
    options.crashContext = crashContext
    options.crashPrompt = crashPrompt
    if replaySeconds > 0 { options.replay = .rolling(seconds: Int(replaySeconds)) }
    switch trigger {
    case .shake: options.trigger = .shake
    case .manual: options.trigger = .manual
    case .button: options.trigger = .button
    }
    if let endpoint {
      guard let url = URL(string: endpoint) else { throw URLError(.badURL) }
      options.endpoint = url
    }
    Self.owner = self
    Tellfix.start(projectKey: projectKey, options: options)
    Tellfix.setScreenshotProvider { [frames] in await Self.screenshot(frames) }
    Tellfix.beforeSend { original in
      var report = original
      report.metadata.userAgent += " " + runtime
      return report
    }
  }

  static func screenshot(_ frames: TellfixFramesProtocol) async -> UIImage? {
    do {
      guard let png = try await frames.capture() else { return nil }
      if let image = UIImage(data: png.data) { return image }
    } catch {
      // Fall through to a safe placeholder. Returning nil would recapture
      // the Flutter surface without its masks.
    }
    let size = CGSize(width: 1, height: 1)
    return UIGraphicsImageRenderer(size: size).image { context in
      UIColor.black.setFill()
      context.fill(CGRect(origin: .zero, size: size))
    }
  }

  func interaction(x: Double, y: Double, direction: String?) {
    guard Self.owner === self else { return }
    Tellfix.flutterInteraction(x: x, y: y, direction: direction)
  }

  func stop() {
    guard Self.owner === self else { return }
    Tellfix.stop()
    Self.owner = nil
  }

  func identify(identity: TellfixIdentity?) {
    Tellfix.identify(identity.map { Identity(id: $0.id, email: $0.email, name: $0.name, phone: $0.phone) })
  }

  func setFields(fields: [Field]) { Tellfix.setFields(fields.map(\.native)) }
  func setScreen(screen: String?) { Tellfix.setScreen(screen) }
  func log(message: String, level: TellfixLogLevel) {
    Tellfix.log(message, level: LogLevel(rawValue: String(describing: level)) ?? .error)
  }
  func clearLogs() { Tellfix.clearLogs() }
  func open(kind: TellfixKind?) {
    Tellfix.open(kind.map { $0 == .bug ? .bug : .feature })
  }
  func dismiss() { Tellfix.dismiss() }
  func enable() { Tellfix.enable() }
  func disable() { Tellfix.disable() }
  func isEnabled() -> Bool { Tellfix.isEnabled }
  func handleUri(uri: String) -> Bool {
    guard let url = URL(string: uri) else { return false }
    return Tellfix.handle(url)
  }
}
