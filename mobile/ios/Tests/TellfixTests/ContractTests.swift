import CoreGraphics
import Foundation
import ImageIO
import Testing

@testable import Tellfix

private let endpoint = URL(string: "http://127.0.0.1:1/ingest")!

func fixture() throws -> Report {
  let file = try #require(Bundle.module.url(forResource: "mobile-report", withExtension: "json"))
  let report = try JSONDecoder().decode(Report.Payload.self, from: Data(contentsOf: file))
  return Report(
    kind: report.kind, text: report.text, region: report.region, metadata: report.metadata,
    screenshot: Data([137, 80, 78, 71]), audio: Data([9, 8, 7]))
}

@Test func groundworkContract() throws {
  let actual = try fixture().encoded(projectKey: "pk_contract_fixture")
  let file = try #require(Bundle.module.url(forResource: "mobile-report", withExtension: "json"))
  let expected = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? NSDictionary
  let json = try JSONSerialization.jsonObject(with: actual) as? NSDictionary
  #expect(json == expected)
}

@Test func serverLimitsAndImportance() throws {
  var report = try fixture()
  report.importance = .critical
  report.fields =
    [.init(label: "  ", value: "")]
    + Array(
      repeating: .init(
        label: String(repeating: "a", count: 65),
        value: "x" + String(repeating: "🍏", count: 250)), count: 32)
  report.metadata.consoleErrors = (1...32).map(String.init)
  func payload() throws -> Report.Payload {
    try JSONDecoder().decode(Report.Payload.self, from: report.encoded(projectKey: "pk_test"))
  }
  let bug = try payload()
  #expect(bug.importance == nil)
  #expect(bug.metadata.fields.count == 30)
  #expect(bug.metadata.fields[0].label.count == 60)
  #expect(bug.metadata.fields[0].value.utf16.count == 499)
  #expect(bug.metadata.consoleErrors.first == "13")
  report.kind = .feature
  report.screenshot = nil
  report.text = " "
  #expect(try payload().importance == .critical)
  report.audio = nil
  #expect(throws: UploadError.self) { try payload() }
}

@Test func multipart() throws {
  let upload = try Upload(fixture(), projectKey: "pk_example", endpoint: endpoint)
  let body = String(decoding: upload.body, as: UTF8.self)
  #expect(upload.request.value(forHTTPHeaderField: "Origin") == nil)
  #expect(upload.request.value(forHTTPHeaderField: "Idempotency-Key") == upload.id.uuidString)
  #expect(
    body.hasPrefix("--\(upload.boundary)\r\nContent-Disposition: form-data; name=\"json\"\r\n\r\n{")
  )
  #expect(
    body.contains("name=\"screenshot\"; filename=\"screenshot.png\"\r\nContent-Type: image/png"))
  #expect(body.contains("name=\"audio\"; filename=\"note.m4a\"\r\nContent-Type: audio/mp4"))
  #expect(body.hasSuffix("\r\n--\(upload.boundary)--\r\n"))
}

@Test @MainActor func projectConsent() throws {
  let suite = UUID().uuidString
  let defaults = try #require(UserDefaults(suiteName: suite))
  defer { defaults.removePersistentDomain(forName: suite) }
  let first = Consent(projectKey: "pk_a", optIn: true, defaults: defaults)
  let other = Consent(projectKey: "pk_b", optIn: false, defaults: defaults)
  #expect(!first.enabled)
  #expect(other.enabled)
  #expect(!first.handle(URL(string: "demo://x?tellfix=true")!))
  #expect(first.handle(URL(string: "demo://x?x=1&tellfix=on")!))
  #expect(Consent(projectKey: "pk_a", optIn: true, defaults: defaults).enabled)
  #expect(first.handle(URL(string: "demo://x?tellfix=off")!))
  #expect(!first.enabled)
  #expect(other.enabled)
}

@Test func vectorToolsAndRegion() throws {
  let size = CGSize(width: 200, height: 200)
  #expect(Mark.bounds([], in: size) == nil)
  let box = Mark(tool: .box, points: [.init(x: 100, y: 70), .init(x: 20, y: 30)])
  let pen = Mark(
    tool: .pen, points: [.init(x: 10, y: 20), .init(x: 110, y: 80), .init(x: 80, y: 70)])
  let arrow = Mark(tool: .arrow, points: [.init(x: 25, y: 40), .init(x: 60, y: 40)])
  let text = Mark(tool: .text, points: [.init(x: 40, y: 30)], text: "Fix")
  #expect(Mark.bounds([box], in: size) == CGRect(x: 20, y: 30, width: 80, height: 40))
  #expect(
    Mark.bounds([box, pen, arrow, text], in: size) == CGRect(x: 10, y: 20, width: 100, height: 60))
  for mark in [box, pen, arrow, text] {
    let context = try bitmap()
    mark.draw(in: context)
    let data = try #require(context.data)
    #expect(
      UnsafeRawBufferPointer(start: data, count: context.bytesPerRow * context.height).contains {
        $0 > 0
      })
  }
}

private func bitmap() throws -> CGContext {
  try #require(
    CGContext(
      data: nil, width: 786, height: 1704, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
  )
}

private actor Attempts {
  var attempts: [Upload] = []
  func record(_ upload: Upload) { attempts.append(upload) }
}

@Test func retryAcrossLaunch() async throws {
  let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: directory) }
  let attempts = Attempts()
  let offline = Outbox(projectKey: "pk_test", endpoint: endpoint, directory: directory) { upload in
    await attempts.record(upload)
    throw URLError(.notConnectedToInternet)
  }
  let report = try fixture()
  #expect(try await offline.submit(report) == .queued)
  let other = Outbox(projectKey: "pk_other", endpoint: endpoint, directory: directory) { _ in
    Issue.record("Wrong project")
    return ""
  }
  await other.retry()
  let online = Outbox(projectKey: "pk_test", endpoint: endpoint, directory: directory) { upload in
    await attempts.record(upload)
    return "issued"
  }
  await online.retry()
  await online.retry()
  let calls = await attempts.attempts
  try #require(calls.count == 2)
  #expect(calls[0].id == calls[1].id)
  #expect(calls[0].body == calls[1].body)
  #expect(try await offline.submit(report) == .queued)
  await online.retry(now: Date().addingTimeInterval(Outbox.lifetime + 1))
  #expect(await attempts.attempts.count == 3)
  let refused = Outbox(projectKey: "pk_test", endpoint: endpoint, directory: directory) { _ in
    throw UploadError("App not allowed")
  }
  await #expect(throws: UploadError.self) { try await refused.submit(report) }
  #expect(try FileManager.default.contentsOfDirectory(atPath: directory.path).isEmpty)
}

@Test func savesBeforeSending() async throws {
  let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: directory) }
  let saved: @Sendable () -> Int = {
    (try? FileManager.default.contentsOfDirectory(atPath: directory.path).count) ?? 0
  }
  let outbox = Outbox(projectKey: "pk_test", endpoint: endpoint, directory: directory) { _ in
    // The app could be killed here.
    #expect(saved() == 1)
    return "issued"
  }
  #expect(try await outbox.submit(fixture()) == .sent("issued"))
  #expect(saved() == 0)

  // A folder that can't be made: the report still goes when the network is up.
  let blocked = directory.appendingPathComponent("file")
  try Data().write(to: blocked)
  let full = Outbox(projectKey: "pk_test", endpoint: endpoint, directory: blocked) { _ in "issued" }
  #expect(try await full.submit(fixture()) == .sent("issued"))
}

private final class StubServer: URLProtocol {
  override class func canInit(with request: URLRequest) -> Bool {
    request.url?.host == "status.test"
  }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    let status = Int(request.url!.lastPathComponent)!
    client?.urlProtocol(
      self,
      didReceive: HTTPURLResponse(
        url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!,
      cacheStoragePolicy: .notAllowed)
    client?.urlProtocolDidFinishLoading(self)
  }
  override func stopLoading() {}
}

@Test(arguments: [408, 429, 503]) func keepsReportWhenServerIsBusy(status: Int) async throws {
  URLProtocol.registerClass(StubServer.self)
  let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: directory) }
  let busy = Outbox(
    projectKey: "pk_test", endpoint: URL(string: "https://status.test/\(status)")!,
    directory: directory)
  #expect(try await busy.submit(fixture()) == .queued)
  await busy.retry()
  #expect(try FileManager.default.contentsOfDirectory(atPath: directory.path).count == 1)
}

#if os(macOS)
  @Test(.enabled(if: ProcessInfo.processInfo.environment["TELLFIX_LOCAL_PORT"] != nil))
  func localIngest() async throws {
    let env = ProcessInfo.processInfo.environment
    let port = try #require(env["TELLFIX_LOCAL_PORT"].flatMap(UInt16.init))
    let key = try #require(env["TELLFIX_LOCAL_KEY"])
    let local = try #require(URL(string: "http://127.0.0.1:\(port)/ingest"))
    let context = try bitmap()
    context.scaleBy(x: 2, y: 2)
    Mark(tool: .box, points: [.init(x: 24, y: 640), .init(x: 366, y: 696)]).draw(in: context)
    let image = try #require(context.makeImage())
    let png = NSMutableData()
    let output = try #require(
      CGImageDestinationCreateWithData(png, "public.png" as CFString, 1, nil))
    CGImageDestinationAddImage(output, image, nil)
    try #require(CGImageDestinationFinalize(output))
    var report = try fixture()
    report.screenshot = png as Data
    var previous = Trail(build: "45", now: 1000)
    previous.add(.init("screen", name: "Checkout"), now: 1100)
    var trail = Trail(build: "46", now: 3000, saved: previous)
    trail.receive(
      Diagnostic(
        kind: "crash", at: 2000, reason: "App crash", stack: "frame", appVersion: "2.3.0",
        build: "45"), since: 1000, now: 3000)
    let snapshot = trail.snapshot(trail: true, now: 3000)
    report.events = snapshot.events
    report.crash = snapshot.crash
    report.video = try await ReplayBuffer.encode([
      .init(time: 0, png: png as Data), .init(time: 1000, png: png as Data),
    ])
    let upload = try Upload(report, projectKey: key, endpoint: local)
    let id = try await Upload.send(upload)
    let retry = try await Upload.send(upload)
    #expect(id == retry)
    let unknown = try Upload(report, projectKey: "pk_unknown", endpoint: local)
    do {
      _ = try await Upload.send(unknown)
      Issue.record("Unknown project was accepted")
    } catch let error as UploadError {
      #expect(error.localizedDescription == "Unknown project key")
    }
    print("Tellfix local issue " + id)
  }
#endif
