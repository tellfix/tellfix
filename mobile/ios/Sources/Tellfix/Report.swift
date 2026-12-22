import Foundation

public enum IssueKind: String, Codable, Sendable { case bug, feature }
public enum Importance: String, Codable, Sendable { case nice, important, critical }
public enum LogLevel: String, Sendable { case debug, info, warning, error }

public struct Identity: Codable, Sendable {
  public var id, email, name, phone: String?
  public init(id: String? = nil, email: String? = nil, name: String? = nil, phone: String? = nil) {
    self.id = id
    self.email = email
    self.name = name
    self.phone = phone
  }
}

public struct ReportField: Codable, Sendable {
  public enum FieldType: String, Codable, Sendable { case text, email, phone, url, id }
  public var label, value: String
  public var type: FieldType?
  public var highlight: Bool?
  public init(label: String, value: String, type: FieldType? = nil, highlight: Bool? = nil) {
    self.label = label
    self.value = value
    self.type = type
    self.highlight = highlight
  }
}

extension String {
  func clipped(_ limit: Int) -> String {
    let units = utf16.prefix(limit)
    if let last = units.last, UTF16.isLeadSurrogate(last) {
      return String(decoding: units.dropLast(), as: UTF16.self)
    }
    return String(decoding: units, as: UTF16.self)
  }
  var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
  /// The server refuses a blank or overlong app version or build.
  var version: String { trimmed.isEmpty ? "0" : trimmed.clipped(50) }
}

public struct Region: Codable, Sendable {
  public var x, y, width, height: CGFloat
  public var selector: String?
}

public struct Metadata: Codable, Sendable {
  public struct Viewport: Codable, Sendable { public var width, height: CGFloat }
  public struct App: Codable, Sendable {
    public var id: String
    public var name: String?
    public var version, build: String
  }
  public struct Device: Codable, Sendable {
    public var model, manufacturer, osName, osVersion, orientation, network: String
  }
  public struct SDK: Codable, Sendable {
    public var name, version: String
    public init(name: String = "tellfix-ios", version: String = "0.1.0") {
      self.name = name
      self.version = version
    }
  }
  public var url, title: String
  public var viewport: Viewport
  public var devicePixelRatio: CGFloat
  public var userAgent, language, timezone: String
  public var selector: String?
  public var consoleErrors: [String]
  public var identity: Identity?
  public var fields: [ReportField]
  public var platform = "ios"
  public var app: App
  public var device: Device
  public var sdk: SDK
}

public struct Report: Sendable {
  public var kind: IssueKind
  public var importance: Importance?
  public var text: String
  public var region: Region?
  public var metadata: Metadata
  public var screenshot, audio, events, crash, video: Data?
  public var fields: [ReportField] {
    get { metadata.fields }
    set { metadata.fields = newValue }
  }

  struct Payload: Codable {
    var projectKey: String
    var kind: IssueKind
    var importance: Importance?
    var text: String
    var region: Region?
    var metadata: Metadata
  }

  func encoded(projectKey: String) throws -> Data {
    guard
      kind == .bug
        ? (screenshot != nil || crash != nil || video != nil)
        : (!text.trimmed.isEmpty || audio != nil)
    else {
      throw UploadError(
        "Include a screenshot, replay or crash for a bug, or text or a voice note for a feature.")
    }
    guard (events?.count ?? 0) <= 1024 * 1024, (crash?.count ?? 0) <= 1024 * 1024,
      (video?.count ?? 0) <= 50 * 1024 * 1024,
      (screenshot?.count ?? 0) <= 5 * 1024 * 1024, (audio?.count ?? 0) <= 10 * 1024 * 1024
    else {
      throw UploadError("The attachment is too large.")
    }
    var info = metadata
    info.fields = Array(fields.filter { !$0.label.trimmed.isEmpty }.prefix(30)).map {
      ReportField(
        label: $0.label.trimmed.clipped(60), value: $0.value.trimmed.clipped(500),
        type: $0.type, highlight: $0.highlight)
    }
    info.consoleErrors = info.consoleErrors.suffix(20).map { $0.clipped(4000) }
    let payload = Payload(
      projectKey: projectKey, kind: kind, importance: kind == .feature ? importance : nil,
      text: text.clipped(10000), region: region, metadata: info)
    return try JSONEncoder().encode(payload)
  }
}

@MainActor
struct Consent {
  let defaults: UserDefaults
  let key: String
  let optIn: Bool

  init(projectKey: String, optIn: Bool, defaults: UserDefaults = .standard) {
    self.defaults = defaults
    key = "app.tellfix.enabled." + projectKey
    self.optIn = optIn
  }

  var enabled: Bool {
    get { defaults.object(forKey: key) as? Bool ?? !optIn }
    nonmutating set { defaults.set(newValue, forKey: key) }
  }

  func handle(_ url: URL) -> Bool {
    let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
    guard let choice = query?.first(where: { $0.name == "tellfix" })?.value,
      choice == "on" || choice == "off"
    else { return false }
    enabled = choice == "on"
    return true
  }
}
