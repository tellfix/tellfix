import SwiftUI
import Tellfix

@main
struct DemoApp: App {
  init() { startDemo() }

  var body: some Scene {
    WindowGroup {
      VStack(spacing: 24) {
        Text("Checkout").font(.title)
        Text("Private card number").tellfixMasked()
        if ProcessInfo.processInfo.environment["TRIGGER"] == "shake" {
          Button("Test shake", action: testShake)
        }
        TellfixButton()
        Button("Report a bug") { Tellfix.open(.bug) }
      }.onOpenURL { _ = Tellfix.handle($0) }
    }
  }
}
