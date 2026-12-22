import SwiftUI
import Tellfix

@main
struct DemoApp: App {
  @State private var showCart = false

  init() { startDemo() }

  var body: some Scene {
    WindowGroup {
      VStack(spacing: 24) {
        Text(showCart ? "Cart" : "Checkout").font(.title)
        Button("Switch screen") {
          showCart.toggle()
          Tellfix.setScreen(showCart ? "Cart" : "Checkout")
        }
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
