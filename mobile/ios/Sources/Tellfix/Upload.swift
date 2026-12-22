import Foundation

struct UploadError: LocalizedError {
  let errorDescription: String?
  init(_ message: String) { errorDescription = message }
}

struct Upload: Codable, Sendable {
  let id: UUID
  let created: Date
  let endpoint: URL
  let projectKey: String
  let body: Data
  var boundary: String { "Tellfix-" + id.uuidString }

  init(_ report: Report, projectKey: String, endpoint: URL, now: Date = Date()) throws {
    let uuid = UUID()
    id = uuid
    created = now
    self.endpoint = endpoint
    self.projectKey = projectKey
    var data = Data()
    func line(_ string: String) { data.append(contentsOf: (string + "\r\n").utf8) }
    func part(_ name: String, _ bytes: Data, filename: String? = nil, type: String? = nil) {
      line("--Tellfix-" + uuid.uuidString)
      var header = "Content-Disposition: form-data; name=\"\(name)\""
      if let filename { header += "; filename=\"\(filename)\"" }
      line(header)
      if let type { line("Content-Type: " + type) }
      line("")
      data.append(bytes)
      line("")
    }
    part("json", try report.encoded(projectKey: projectKey))
    if let image = report.screenshot {
      part("screenshot", image, filename: "screenshot.png", type: "image/png")
    }
    if let events = report.events {
      part("events", events, filename: "events.json", type: "application/json")
    }
    if let crash = report.crash {
      part("crash", crash, filename: "crash.json", type: "application/json")
    }
    if let video = report.video {
      part("video", video, filename: "recording.mp4", type: "video/mp4")
    }
    if let audio = report.audio { part("audio", audio, filename: "note.m4a", type: "audio/mp4") }
    line("--Tellfix-" + uuid.uuidString + "--")
    body = data
  }

  var request: URLRequest {
    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    request.timeoutInterval = 30
    request.httpShouldHandleCookies = false
    request.setValue(id.uuidString, forHTTPHeaderField: "Idempotency-Key")
    request.setValue(
      "multipart/form-data; boundary=" + boundary, forHTTPHeaderField: "Content-Type")
    return request
  }

  static func send(_ upload: Upload) async throws -> String {
    let (data, response) = try await URLSession.shared.upload(
      for: upload.request, from: upload.body)
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    if status == 200 || status == 201, let id = json?["id"] as? String { return id }
    // Busy or down, not a refusal: the same report can go later.
    if status >= 500 || status == 408 || status == 429 { throw URLError(.badServerResponse) }
    throw UploadError(json?["error"] as? String ?? "Could not send feedback (HTTP \(status)).")
  }
}

public enum Delivery: Sendable, Equatable {
  case sent(String)
  case queued
  case dropped
}

/// Retry only the exact, already scrubbed request. Never substitute a new endpoint or project.
actor Outbox {
  typealias Transport = @Sendable (Upload) async throws -> String
  static let lifetime: TimeInterval = 7 * 86400
  let directory: URL
  let endpoint: URL
  let projectKey: String
  let send: Transport
  private var draining = false
  private var sending: Set<UUID> = []
  private var timer: Task<Void, Never>?
  private var delay: UInt64 = 10

  init(
    projectKey: String, endpoint: URL,
    directory: URL = FileManager.default.urls(
      for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Tellfix"),
    send: @escaping Transport = Upload.send
  ) {
    self.projectKey = projectKey
    self.endpoint = endpoint
    self.directory = directory
    self.send = send
  }

  func submit(_ report: Report) async throws -> Delivery {
    let upload = try Upload(report, projectKey: projectKey, endpoint: endpoint)
    // Saved first, so it outlives the app being closed while it uploads. A
    // full disk only matters if the upload fails as well.
    sending.insert(upload.id)
    defer { sending.remove(upload.id) }
    let saved = Result { try save(upload) }
    do {
      let id = try await send(upload)
      discard(upload)
      return .sent(id)
    } catch is URLError {
      try saved.get()
      schedule()
      return .queued
    } catch {
      discard(upload)
      throw error
    }
  }

  private func file(_ upload: Upload) -> URL {
    directory.appendingPathComponent(upload.id.uuidString + ".upload")
  }

  private func discard(_ upload: Upload) { try? FileManager.default.removeItem(at: file(upload)) }

  private func save(_ upload: Upload) throws {
    var folder = directory
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try folder.setResourceValues(values)
    let data = try PropertyListEncoder().encode(upload)
    let file = file(upload)
    #if os(iOS)
      try data.write(to: file, options: [.atomic, .completeFileProtection])
    #else
      try data.write(to: file, options: .atomic)
    #endif
  }

  private func schedule() {
    guard timer == nil else { return }
    let seconds = delay
    delay = min(delay * 2, 3600)
    timer = Task { [weak self] in
      try? await Task.sleep(nanoseconds: seconds * 1_000_000_000)
      guard !Task.isCancelled else { return }
      await self?.timerFired()
    }
  }

  private func timerFired() async {
    timer = nil
    if draining { schedule() } else { await retry() }
  }

  func retry(now: Date = Date()) async {
    guard !draining else { return }
    timer?.cancel()
    timer = nil
    draining = true
    defer { draining = false }
    let files = FileManager.default
    guard let paths = try? files.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
    else { return }
    for path in paths where path.pathExtension == "upload" {
      guard let data = try? Data(contentsOf: path) else {
        schedule()
        continue
      }
      guard let upload = try? PropertyListDecoder().decode(Upload.self, from: data),
        now.timeIntervalSince(upload.created) < Self.lifetime
      else {
        try? files.removeItem(at: path)
        continue
      }
      guard upload.projectKey == projectKey, upload.endpoint == endpoint,
        !sending.contains(upload.id)
      else { continue }
      do {
        _ = try await send(upload)
      } catch is URLError {
        schedule()
        continue
      } catch {
        // Refused. Never replay a rejected report.
      }
      try? files.removeItem(at: path)
    }
    if timer == nil { delay = 10 }
  }
}
