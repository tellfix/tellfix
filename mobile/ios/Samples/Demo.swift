import Tellfix
import UIKit

@MainActor
func startDemo() {
  URLProtocol.registerClass(DemoServer.self)
  let trigger: Tellfix.Trigger =
    switch ProcessInfo.processInfo.environment["TRIGGER"] {
    case "manual": .manual
    case "shake": .shake
    default: .button
    }
  Tellfix.start(
    projectKey: "pk_demo",
    options: .init(
      trigger: trigger, endpoint: DemoServer.endpoint,
      trail: true, replay: .rolling(seconds: 30)))
  Tellfix.setScreen("Checkout")
  Tellfix.identify(.init(id: "tester"))
  Tellfix.setFields([.init(label: "Plan", value: "Pro", highlight: true)])
  Tellfix.log("Payment failed")
}

// Both samples are self-contained. Even a failed interception stays on loopback.
final class DemoServer: URLProtocol {
  static let endpoint = URL(string: "http://127.0.0.1:1/ingest")!
  override class func canInit(with request: URLRequest) -> Bool { request.url == endpoint }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    let response = HTTPURLResponse(
      url: Self.endpoint, statusCode: 201, httpVersion: nil, headerFields: nil)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: Data(#"{"id":"sample"}"#.utf8))
    client?.urlProtocolDidFinishLoading(self)
  }
  override func stopLoading() {}
}

// Exercise the same responder method as a physical shake in the UI test.
@MainActor
func testShake() {
  let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    .first { $0.activationState == .foregroundActive }
  scene?.keyWindow?.motionEnded(.motionShake, with: nil)
}
