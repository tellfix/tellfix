import ExpoModulesCore
import Foundation

final class TellfixMaskView: ExpoView {
  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    tellfixMasked = true
    clipsToBounds = true
  }
}

private struct Command: Decodable {
  var projectKey, endpoint, trigger, version, screen, kind, message, level, url: String?
  var optIn, voiceNotes, filter, trail, crashContext, crashPrompt: Bool?
  var replaySeconds: Int?
  var identity: Identity?
  var fields: [ReportField]?
  var id, result: String?
}

public final class TellfixModule: Module {
  @MainActor private static weak var owner: TellfixModule?
  @MainActor private var waiting: [String: (String?) -> Void] = [:]

  public func definition() -> ModuleDefinition {
    Name("Tellfix")
    Events("beforeSend")
    View(TellfixMaskView.self) {}
    AsyncFunction("dispatch") { (action: String, json: String) -> Bool in
      let command = try JSONDecoder().decode(Command.self, from: Data(json.utf8))
      return try MainActor.assumeIsolated { try self.dispatch(action, command) }
    }.runOnQueue(.main)
    OnDestroy {
      DispatchQueue.main.async { self.stop() }
    }
  }

  @MainActor private func stop() {
    guard Self.owner === self else { return }
    Self.owner = nil
    Tellfix.stop()
    for reply in waiting.values { reply(nil) }
    waiting.removeAll()
  }

  @MainActor private func dispatch(_ action: String, _ command: Command) throws -> Bool {
    switch action {
    case "start":
      guard let key = command.projectKey, let version = command.version else { return false }
      // Check this before stopping a client that works.
      let endpoint = try command.endpoint.map { text in
        guard let url = URL(string: text), url.host != nil else {
          throw Exception(name: "InvalidEndpoint", description: "Tellfix endpoint is not a full URL: \(text)")
        }
        return url
      }
      Self.owner?.stop()
      Self.owner = self
      var options = Tellfix.Options(
        optIn: command.optIn ?? false, voiceNotes: command.voiceNotes ?? true,
        sdk: .init(name: "tellfix-react-native", version: "0.1.0"))
      options.trail = command.trail ?? false
      options.crashContext = command.crashContext ?? false
      options.crashPrompt = command.crashPrompt ?? false
      if let seconds = command.replaySeconds, seconds > 0 { options.replay = .rolling(seconds: seconds) }
      if let endpoint { options.endpoint = endpoint }
      if command.trigger == "button" { options.trigger = .button }
      if command.trigger == "manual" { options.trigger = .manual }
      Tellfix.start(projectKey: key, options: options)
      Tellfix.beforeSend { [weak self] original in
        var report = original
        report.metadata.userAgent += " React Native/\(version)"
        guard command.filter == true else { return report }
        return await self?.filter(report)
      }
    case "stop": stop()
    case "identify": Tellfix.identify(command.identity)
    case "setFields": Tellfix.setFields(command.fields ?? [])
    case "setScreen": Tellfix.setScreen(command.screen)
    case "log": Tellfix.log(command.message ?? "", level: LogLevel(rawValue: command.level ?? "") ?? .error)
    case "clearLogs": Tellfix.clearLogs()
    case "open": Tellfix.open(command.kind.flatMap(IssueKind.init(rawValue:)))
    case "dismiss": Tellfix.dismiss()
    case "enable": Tellfix.enable()
    case "disable": Tellfix.disable()
    case "isEnabled": return Tellfix.isEnabled
    case "handleUrl":
      guard let url = command.url.flatMap(URL.init(string:)) else { return false }
      return Tellfix.handle(url)
    case "reply":
      waiting.removeValue(forKey: command.id ?? "")?(command.result)
    default: return false
    }
    return true
  }

  @MainActor private func filter(_ report: Report) async -> Report? {
    let id = UUID().uuidString
    guard let data = try? report.encoded(projectKey: "") else { return nil }
    return await withCheckedContinuation { continuation in
      waiting[id] = { result in
        guard let result, let edits = try? JSONDecoder().decode(Edits.self, from: Data(result.utf8))
        else { return continuation.resume(returning: nil) }
        continuation.resume(returning: edits.apply(to: report))
      }
      sendEvent("beforeSend", [
        "id": id, "json": String(decoding: data, as: UTF8.self), "hasAudio": report.audio != nil,
        "hasEvents": report.events != nil, "hasCrash": report.crash != nil, "hasVideo": report.video != nil,
      ])
      DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
        if self?.waiting.removeValue(forKey: id) != nil {
          continuation.resume(returning: report)
        }
      }
    }
  }
}
