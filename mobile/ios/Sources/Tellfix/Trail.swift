import Foundation

struct TrailEvent: Codable, Sendable, Equatable {
  var type: String
  var name, id, field, direction, state, status, message, level: String?
  var x, y: CGFloat?
  var at = 0
  init(
    _ type: String, name: String? = nil, id: String? = nil, field: String? = nil,
    direction: String? = nil, state: String? = nil, status: String? = nil,
    message: String? = nil, level: String? = nil, point: CGPoint? = nil
  ) {
    self.type = type
    self.name = name?.clipped(400)
    self.id = id?.clipped(400)
    self.field = field?.clipped(400)
    self.direction = direction
    self.state = state
    self.status = status
    self.message = message?.clipped(400)
    self.level = level
    x = point?.x
    y = point?.y
  }
}

struct Diagnostic: Codable, Sendable, Equatable {
  var kind: String
  var at: Int
  var reason: String
  var exception, signal: String?
  var stack, appVersion, build: String
}

struct Trail: Codable, Sendable, Equatable {
  struct Log: Codable {
    var v = 1
    var events: [TrailEvent]
  }
  struct Session: Codable, Sendable, Equatable {
    var start: Int
    var end: Int
    var build: String
    var events: [TrailEvent] = []
  }
  static var now: Int { Int(Date().timeIntervalSince1970 * 1000) }
  private var current: Session
  private var previous: [Session] = []
  private(set) var pending: Diagnostic?
  private var before: [TrailEvent] = []
  private var consumed = 0
  // MetricKit hands over the same payloads at every launch for days.
  private var received: [String] = []

  init(build: String, now: Int = Self.now, saved: Trail? = nil) {
    current = Session(start: now, end: now, build: build)
    if let saved {
      previous = Array((saved.previous + [saved.current]).suffix(5))
      consumed = saved.consumed
      received = saved.received
      pending = saved.pending
      before = saved.before
    }
    prune(now)
  }

  mutating func prune(_ now: Int) {
    current.end = now
    current.events.removeAll { !(0...300_000).contains(now - $0.at) }
    previous.removeAll { !(0...86_400_000).contains(now - $0.end) }
    if let pending, !(0...86_400_000).contains(now - pending.at) { consume() }
  }

  var expired: Bool { Self.now - current.end > 86_400_000 }

  /// What a checkpoint holds, apart from the time it was taken.
  var state: Trail {
    var copy = self
    copy.current.end = 0
    return copy
  }

  mutating func add(_ event: TrailEvent, now: Int = Self.now) {
    prune(now)
    var event = event
    event.at = now
    if let last = current.events.last, now - last.at < 1500, last.type == event.type,
      (event.type == "scroll" && event.direction == last.direction)
        || (event.type == "input" && event.field == last.field)
    {
      current.events.removeLast()
    }
    current.events.append(event)
    if current.events.count > 200 { current.events.removeFirst() }
  }

  mutating func clearSteps() {
    current.events = []
    before = []
    for index in previous.indices { previous[index].events = [] }
  }

  mutating func clearLogs() {
    current.events.removeAll { $0.type == "log" }
    before.removeAll { $0.type == "log" }
    for index in previous.indices { previous[index].events.removeAll { $0.type == "log" } }
  }

  mutating func consume() {
    consumed = max(consumed, pending?.at ?? 0)
    pending = nil
    before = []
  }

  // Older MetricKit payloads give an interval, not the instant of failure.
  // Match a checkpoint within that interval and require the same build.
  mutating func receive(_ diagnostic: Diagnostic, since: Int, now: Int = Self.now) {
    prune(now)
    let id =
      "\(since) \(diagnostic.at) \(diagnostic.kind) \(diagnostic.build) \(diagnostic.signal ?? "") \(diagnostic.exception ?? "") \(diagnostic.stack.utf8.count)"
    guard !received.contains(id) else { return }
    received = (received + [id]).suffix(100)
    guard diagnostic.at <= now,
      let session = (previous + [current]).last(where: {
        $0.build == diagnostic.build && $0.start <= diagnostic.at && $0.end >= since - 70_000
          && (diagnostic.kind == "hang" || $0.start < current.start)
      })
    else { return }
    let time = min(
      session.end + 4_000, diagnostic.at, diagnostic.kind == "crash" ? current.start : now)
    guard time > consumed, now - time <= 86_400_000 else { return }
    if let pending {
      // The app recovered from a hang, so a crash always matters more.
      guard
        pending.kind == diagnostic.kind ? time > pending.at : diagnostic.kind == "crash"
      else { return }
    }
    pending = diagnostic
    pending?.at = time
    before = session.events.filter { (0...300_000).contains(time - $0.at) }
  }

  mutating func snapshot(trail: Bool, now: Int = Self.now) -> (events: Data?, crash: Data?) {
    prune(now)
    let encoder = JSONEncoder()
    var crash = pending
    if let stamp = crash?.at { crash?.at = now - stamp }
    let items =
      before + current.events.filter { $0.at > (pending?.at ?? -1) }.suffix(200 - before.count)
    let log = Log(
      events: items.map { item in
        var entry = item
        entry.at = now - item.at
        return entry
      })
    return (trail ? try? encoder.encode(log) : nil, crash.flatMap { try? encoder.encode($0) })
  }
}

#if os(iOS)
  import CryptoKit
  import MetricKit

  private let journalIO = DispatchQueue(label: "app.tellfix.checkpoints", qos: .utility)

  @MainActor
  final class Journal: NSObject, MXMetricManagerSubscriber {
    let file: URL
    weak var client: Client?
    var task: Task<Void, Never>?
    private var written: (state: Trail, at: Int)?

    init(key: String, endpoint: URL) {
      let name = SHA256.hash(data: Data((key + "\u{0}" + endpoint.absoluteString).utf8))
        .map { String(format: "%02x", $0) }.joined()
      file = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("Tellfix").appendingPathComponent(name + ".trail")
    }

    func start(_ client: Client) -> Trail? {
      self.client = client
      let saved = journalIO.sync { Self.load(file) }
      MXMetricManager.shared.add(self)
      Task { [weak self] in self?.didReceive(MXMetricManager.shared.pastDiagnosticPayloads) }
      watch()
      return saved
    }

    /// Also removes expired files of a key or endpoint the app no longer uses.
    nonisolated static func load(_ file: URL) -> Trail? {
      func read(_ url: URL) -> Trail? {
        try? JSONDecoder().decode(Trail.self, from: Data(contentsOf: url))
      }
      let all = try? FileManager.default.contentsOfDirectory(
        at: file.deletingLastPathComponent(), includingPropertiesForKeys: nil)
      for other in all ?? []
      where other.pathExtension == "trail" && other.lastPathComponent != file.lastPathComponent {
        // Its own record of the time. File dates need a declared reason.
        if let trail = read(other), !trail.expired { continue }
        try? FileManager.default.removeItem(at: other)
      }
      return read(file)
    }

    func watch() {
      guard client != nil else { return }
      task?.cancel()
      task = Task { [weak self] in
        while !Task.isCancelled {
          self?.save(always: false)
          try? await Task.sleep(nanoseconds: 4_000_000_000)
        }
      }
    }

    /// Nothing more happens in the background, so there is nothing to poll for.
    func rest() {
      task?.cancel()
      task = nil
      save()
    }

    // An idle session still notes the time every minute. MetricKit gives only
    // an interval, so that note is what dates a crash.
    func save(always: Bool = true) {
      guard let client else { return }
      client.history.prune(Trail.now)
      let value = client.history
      let state = value.state
      if !always, let written, written.state == state, Trail.now - written.at < 60_000 { return }
      written = (state, Trail.now)
      journalIO.async { [file] in
        var folder = file.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        try? JSONEncoder().encode(value).write(
          to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      }
    }

    func stop(clear: Bool) {
      if client != nil { MXMetricManager.shared.remove(self) }
      client = nil
      task?.cancel()
      task = nil
      if clear { journalIO.async { [file] in try? FileManager.default.removeItem(at: file) } }
    }

    nonisolated func didReceive(_ payloads: [MXDiagnosticPayload]) {
      for payload in payloads {
        let since = Int(payload.timeStampBegin.timeIntervalSince1970 * 1000)
        let end = Int(payload.timeStampEnd.timeIntervalSince1970 * 1000)
        func report(_ item: MXDiagnostic, tree: MXCallStackTree, crash: MXCrashDiagnostic?) {
          let reason = crash?.terminationReason?.trimmed ?? ""
          let value = Diagnostic(
            kind: crash == nil ? "hang" : "crash", at: end,
            reason: reason.isEmpty
              ? (crash == nil ? "App hang" : "App crash") : reason.clipped(1000),
            exception: crash?.exceptionType.map {
              "\($0) (code \(crash?.exceptionCode?.stringValue ?? "unknown"))"
            },
            signal: crash?.signal?.stringValue,
            stack: String(decoding: tree.jsonRepresentation().prefix(150_000), as: UTF8.self),
            appVersion: item.applicationVersion.version,
            build: item.metaData.applicationBuildVersion.version)
          Task { @MainActor [weak self] in
            guard let self, let client = self.client else { return }
            client.history.receive(value, since: since)
            self.save()
            client.ask()
          }
        }
        for crash in payload.crashDiagnostics ?? [] {
          report(crash, tree: crash.callStackTree, crash: crash)
        }
        for hang in payload.hangDiagnostics ?? [] {
          report(hang, tree: hang.callStackTree, crash: nil)
        }
      }
    }
  }
#endif
