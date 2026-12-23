import Tellfix
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    startDemo()
    return true
  }
  func application(
    _ application: UIApplication, configurationForConnecting session: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    let config = UISceneConfiguration(name: nil, sessionRole: session.role)
    config.delegateClass = SceneDelegate.self
    return config
  }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  func scene(
    _ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions
  ) {
    guard let scene = scene as? UIWindowScene else { return }
    let window = UIWindow(windowScene: scene)
    let root = UIViewController()
    root.view.backgroundColor = .systemBackground
    root.view.accessibilityIdentifier = "Checkout"
    let secret = UILabel()
    secret.text = "Private card number"
    secret.tellfixMasked = true
    let feedback = UIButton(
      type: .system, primaryAction: UIAction(title: "Send feedback") { _ in Tellfix.open() })
    let bug = UIButton(
      type: .system, primaryAction: UIAction(title: "Report a bug") { _ in Tellfix.open(.bug) })
    let title = UILabel()
    title.text = "Checkout"
    let navigate = UIButton(
      type: .system,
      primaryAction: UIAction(title: "Switch screen") { _ in
        title.text = title.text == "Cart" ? "Checkout" : "Cart"
        Tellfix.setScreen(title.text)
      })
    let stack = UIStackView(arrangedSubviews: [title, navigate, secret, feedback, bug])
    if ProcessInfo.processInfo.environment["TRIGGER"] == "shake" {
      stack.addArrangedSubview(
        UIButton(type: .system, primaryAction: UIAction(title: "Test shake") { _ in testShake() }))
    }
    stack.axis = .vertical
    stack.spacing = 24
    stack.translatesAutoresizingMaskIntoConstraints = false
    root.view.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.centerXAnchor.constraint(equalTo: root.view.centerXAnchor),
      stack.centerYAnchor.constraint(equalTo: root.view.centerYAnchor),
    ])
    window.rootViewController = root
    self.window = window
    window.makeKeyAndVisible()
  }
}
