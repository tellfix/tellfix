import Flutter
import Testing
import UIKit
@testable import tellfix

private struct Frames: TellfixFramesProtocol {
  var data: Data?
  func capture() async throws -> FlutterStandardTypedData? {
    data.map { FlutterStandardTypedData(bytes: $0) }
  }
}

@MainActor
struct RunnerTests {
  @Test func onlyMissingScopeFallsBack() async {
    let missing = await TellfixPlugin.screenshot(Frames())
    #expect(missing == nil)
    let invalid = await TellfixPlugin.screenshot(Frames(data: Data()))
    #expect(invalid?.size.width == 1)
    let png = UIGraphicsImageRenderer(size: CGSize(width: 5, height: 4)).pngData { _ in }
    let image = await TellfixPlugin.screenshot(Frames(data: png))
    #expect((image?.size.width ?? 0) >= 5)
  }

  @Test func consentAndFields() throws {
    let plugin = TellfixPlugin(frames: Frames())
    try plugin.start(
      projectKey: "pk_" + UUID().uuidString, endpoint: "http://127.0.0.1:18787/ingest",
      trigger: .manual, optIn: true, voiceNotes: false, runtime: "Flutter/test",
      trail: true, crashContext: false, crashPrompt: false, replaySeconds: 0)
    defer { plugin.stop() }
    #expect(!plugin.isEnabled())
    #expect(plugin.handleUri(uri: "?tellfix=on"))
    #expect(plugin.isEnabled())
    plugin.disable()
    #expect(!plugin.isEnabled())
    let field = Field(label: "Plan", value: "Pro", type: .text, highlight: true).native
    #expect(field.type?.rawValue == "text")
    #expect(field.highlight == true)
  }
}
