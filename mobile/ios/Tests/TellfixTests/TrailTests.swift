import AVFoundation
import Foundation
import ImageIO
import Testing

@testable import Tellfix

private func log(_ data: Data?) throws -> [TrailEvent] {
  try JSONDecoder().decode(Trail.Log.self, from: #require(data)).events
}

@Test func recentSteps() throws {
  var trail = Trail(build: "1", now: 0)
  for n in 0...201 { trail.add(.init("screen", name: String(n)), now: n) }
  let events = try log(trail.snapshot(trail: true, now: 202).events)
  #expect(events.count == 200)
  #expect(events.first?.name == "2")
  #expect(events.first?.at == 200)
  trail.add(.init("scroll", direction: "up"), now: 400000)
  trail.add(.init("scroll", direction: "up"), now: 401000)
  trail.add(.init("log", message: "remove"), now: 401100)
  trail.clearLogs()
  #expect(try log(trail.snapshot(trail: true, now: 401200).events).map(\.at) == [200])
  #expect(trail.snapshot(trail: false, now: 401200).events == nil)
}

@Test func diagnosticMatchesOnlyTheRightLaunchAndBuild() throws {
  var saved = Trail(build: "10", now: 10000)
  saved.add(.init("screen", name: "Cart"), now: 11000)
  let bytes = try JSONEncoder().encode(saved)
  var next = Trail(
    build: "11", now: 15000, saved: try JSONDecoder().decode(Trail.self, from: bytes))
  var crash = Diagnostic(
    kind: "crash", at: 12000, reason: "App crash", stack: "frame", appVersion: "2", build: "9")
  next.receive(crash, since: 10500, now: 16000)
  #expect(next.pending == nil)
  crash.build = "10"
  next.receive(crash, since: 10500, now: 16000)
  next.add(.init("launch"), now: 16000)
  let snapshot = next.snapshot(trail: true, now: 17000)
  #expect(try log(snapshot.events).map(\.at) == [6000, 1000])
  let context = try JSONDecoder().decode(Diagnostic.self, from: #require(snapshot.crash))
  #expect(context.at == 5000)
  var report = try fixture()
  report.screenshot = nil
  report.crash = snapshot.crash
  report.events = snapshot.events
  report.audio = nil
  report.text = ""
  let upload = try Upload(report, projectKey: "pk", endpoint: URL(string: "http://localhost")!)
  let body = String(decoding: upload.body, as: UTF8.self)
  #expect(body.contains("events.json"))
  #expect(body.contains("crash.json"))
  var again = Trail(build: "11", now: 18000, saved: next)
  #expect(again.snapshot(trail: true, now: 86_412_001).crash == nil)
  next.consume()
  next.receive(crash, since: 10500, now: 18000)
  #expect(next.pending == nil)
  crash.kind = "hang"
  crash.build = "11"
  crash.at = 19000
  next.receive(crash, since: 16000, now: 20000)
  #expect(next.pending?.kind == "hang")
}

@Test func rollingMP4() async throws {
  func png(_ level: CGFloat) throws -> Data {
    let context = try #require(
      CGContext(
        data: nil, width: 240, height: 480, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    context.setFillColor(gray: level, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: 240, height: 480))
    let data = NSMutableData()
    let dest = try #require(
      CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil))
    CGImageDestinationAddImage(dest, try #require(context.makeImage()), nil)
    try #require(CGImageDestinationFinalize(dest))
    return data as Data
  }
  var buffer = ReplayBuffer(seconds: 30)
  let size = CGSize(width: 240, height: 480)
  let a = try png(0)
  buffer.add(a, size: size, now: 0)
  buffer.add(a, size: size, now: 21000)
  buffer.add(try png(1), size: size, now: 32000)
  let frames = buffer.finish(now: 40000)
  #expect(frames.map(\.time) == [0, 22000, 30000])
  let data = try await ReplayBuffer.encode(frames)
  let url = FileManager.default.temporaryDirectory.appendingPathComponent(
    UUID().uuidString + ".mp4")
  defer { try? FileManager.default.removeItem(at: url) }
  try data.write(to: url)
  let asset = AVURLAsset(url: url)
  let duration = try await asset.load(.duration)
  #expect(abs(duration.seconds - 30) < 0.1)
  #expect(try await asset.loadTracks(withMediaType: .video).count == 1)
  #expect(try await asset.loadTracks(withMediaType: .audio).isEmpty)
}

private func diagnostic(_ kind: String, at: Int) -> Diagnostic {
  Diagnostic(kind: kind, at: at, reason: "r", stack: "s", appVersion: "1", build: "7")
}

@Test func aDismissedCrashStaysDismissed() {
  var first = Trail(build: "7", now: 1_000)
  first.prune(50_000)
  var second = Trail(build: "7", now: 100_000, saved: first)
  second.receive(diagnostic("crash", at: 101_000), since: 0, now: 102_000)
  #expect(second.pending?.at == 54_000)
  second.consume()
  second.prune(160_000)
  // MetricKit delivers it again, and by now it also fits the second session.
  var third = Trail(build: "7", now: 200_000, saved: second)
  third.receive(diagnostic("crash", at: 101_000), since: 0, now: 200_100)
  #expect(third.pending == nil)
}

@Test func aHangNeverReplacesACrash() {
  var first = Trail(build: "7", now: 1_000)
  first.prune(50_000)
  var next = Trail(build: "7", now: 100_000, saved: first)
  next.receive(diagnostic("crash", at: 60_000), since: 0, now: 102_000)
  next.receive(diagnostic("hang", at: 130_000), since: 100_000, now: 140_000)
  #expect(next.pending?.kind == "crash")
  var other = Trail(build: "7", now: 100_000, saved: first)
  other.receive(diagnostic("hang", at: 130_000), since: 100_000, now: 140_000)
  #expect(other.pending?.kind == "hang")
  other.receive(diagnostic("crash", at: 60_000), since: 0, now: 141_000)
  #expect(other.pending?.kind == "crash")
}

@Test func aCheckpointChangesOnlyWithItsContent() {
  var trail = Trail(build: "7", now: 0)
  trail.add(.init("launch"), now: 10)
  let before = trail.state
  trail.prune(5_000)
  #expect(trail.state == before)
  trail.add(.init("screen", name: "Cart"), now: 6_000)
  #expect(trail.state != before)
}

@Test func blankVersionsAreValid() {
  #expect("".version == "0")
  #expect(" \n".version == "0")
  #expect(" 1.2 ".version == "1.2")
}

@Test func replayPastTheWindowHasOneFrameAtTheStart() {
  var buffer = ReplayBuffer(seconds: 30)
  let size = CGSize(width: 240, height: 480)
  for n in 0...69 { buffer.add(Data([UInt8(n)]), size: size, now: n * 510) }
  let last = 69 * 510
  for late in stride(from: 0, through: 500, by: 50) {
    let frames = buffer.finish(now: last + late)
    let times = frames.map(\.time)
    #expect(times.first == 0)
    #expect(zip(times, times.dropFirst()).allSatisfy { $0 < $1 })
    #expect(times.last == 30_000)
    #expect(frames.first?.png == Data([UInt8((last + late - 30_000) / 510)]))
  }
}
