import Foundation

// Run on the macOS host with the exact Swift sources in the installed tarball.
@main
struct EditsTest {
  static func main() throws {
    let meta = Metadata(
      url: "demo://checkout", title: "Checkout", viewport: .init(width: 100, height: 200),
      devicePixelRatio: 2, userAgent: "React Native/0.81.5", language: "en", timezone: "UTC",
      consoleErrors: ["private"], identity: .init(id: "42"), fields: [],
      app: .init(id: "app.demo", version: "1", build: "1"),
      device: .init(model: "test", manufacturer: "Apple", osName: "iOS", osVersion: "18",
                    orientation: "portrait", network: "wifi"),
      sdk: .init(name: "tellfix-react-native"))
    let report = Report(kind: .bug, text: "private", metadata: meta, screenshot: Data([1]), audio: Data([2]), events: Data([3]), crash: Data([4]), video: Data([5]))
    let json = """
      {"text":"clean","title":"Cart","url":"","identity":null,"consoleErrors":[],
       "fields":[{"label":"Plan","value":"Pro","highlight":true}],"keepAudio":false,"keepEvents":false,"keepCrash":false,"keepVideo":false}
      """
    let edits = try JSONDecoder().decode(Edits.self, from: Data(json.utf8))
    let result = edits.apply(to: report)
    precondition(result.text == "clean" && result.metadata.title == "Cart")
    precondition(result.events == nil && result.crash == nil && result.video == nil)
    precondition(result.audio == nil && result.screenshot == report.screenshot)
    precondition(result.metadata.identity == nil && result.metadata.consoleErrors.isEmpty)
    precondition(result.metadata.url.isEmpty && result.fields.first?.highlight == true)
    precondition(result.metadata.sdk.name == "tellfix-react-native")
    precondition(report.audio != nil && report.metadata.identity?.id == "42")
  }
}
