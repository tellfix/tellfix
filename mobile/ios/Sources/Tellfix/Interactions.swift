#if os(iOS)
  import UIKit
  import Network

  extension NWPath {
    var tellfixStatus: String {
      guard status == .satisfied else { return "offline" }
      if usesInterfaceType(.wifi) { return "wifi" }
      if usesInterfaceType(.cellular) { return "cellular" }
      if usesInterfaceType(.wiredEthernet) { return "ethernet" }
      return "unknown"
    }
  }

  extension UIView {
    func trailIdentifier(in window: UIWindow) -> String? {
      var next: UIView? = self
      var identifier: String?
      while let view = next, view !== window {
        if view.tellfixMasked || (view as? UITextInputTraits)?.isSecureTextEntry == true {
          return nil
        }
        identifier = identifier ?? view.accessibilityIdentifier
        next = view.superview
      }
      return identifier
    }
  }

  extension UIWindow {
    // As with the shake, each original is called by its own selector.
    static let installTrail: Void = {
      let send = #selector(UIWindow.sendEvent(_:))
      if let method = class_getInstanceMethod(UIWindow.self, send) {
        typealias Send = @convention(c) (UIWindow, Selector, UIEvent) -> Void
        let original = unsafeBitCast(method_getImplementation(method), to: Send.self)
        let hook: @convention(block) (UIWindow, UIEvent) -> Void = { window, event in
          window.follow(event)
          original(window, send, event)
        }
        class_replaceMethod(
          UIWindow.self, send, imp_implementationWithBlock(hook), method_getTypeEncoding(method))
      }
      let appear = #selector(UIViewController.viewDidAppear(_:))
      if let method = class_getInstanceMethod(UIViewController.self, appear) {
        typealias Appear = @convention(c) (UIViewController, Selector, Bool) -> Void
        let original = unsafeBitCast(method_getImplementation(method), to: Appear.self)
        let hook: @convention(block) (UIViewController, Bool) -> Void = { controller, animated in
          original(controller, appear, animated)
          controller.appeared()
        }
        class_replaceMethod(
          UIViewController.self, appear, imp_implementationWithBlock(hook),
          method_getTypeEncoding(method))
      }
    }()

    private func follow(_ event: UIEvent) {
      if isKeyWindow, !(self is FeedbackWindow), event.type == .touches,
        let client = Tellfix.client, client.tracking, client.options.sdk.name != "tellfix-flutter"
      {
        for touch in event.touches(for: self) ?? [] {
          client.observe(touch, in: self)
        }
      }
    }
  }

  extension UIViewController {
    fileprivate func appeared() {
      guard let window = viewIfLoaded?.window, window.isKeyWindow, !(window is FeedbackWindow),
        let client = Tellfix.client, client.tracking
      else { return }
      client.add(
        .init(
          "screen",
          name: client.title ?? String(String(describing: type(of: self)).prefix { $0 != "<" })))
    }
  }

  extension Client {
    func observe(_ touch: UITouch, in window: UIWindow) {
      let point = touch.location(in: window)
      let key = ObjectIdentifier(touch)
      switch touch.phase {
      case .began:
        if !window.masks(in: window).contains(where: { $0.contains(point) }) {
          touches[key] = point
        }
      case .cancelled: touches[key] = nil
      case .ended:
        guard let start = touches.removeValue(forKey: key),
          !window.masks(in: window).contains(where: { $0.contains(point) || $0.contains(start) })
        else { return }
        let dx = point.x - start.x
        let dy = point.y - start.y
        if max(abs(dx), abs(dy)) > 10 {
          let direction = abs(dx) > abs(dy) ? (dx < 0 ? "right" : "left") : (dy < 0 ? "down" : "up")
          add(.init("scroll", direction: direction))
        } else {
          add(.init("tap", id: touch.view?.trailIdentifier(in: window), point: point))
        }
      default: break
      }
    }

    @objc func input(_ notification: Notification) {
      guard tracking, options.sdk.name != "tellfix-flutter",
        let view = notification.object as? UIView,
        let window = view.window, window.isKeyWindow, !(window is FeedbackWindow),
        !window.masks(in: window).contains(where: {
          $0.intersects(view.convert(view.bounds, to: window))
        })
      else { return }
      add(.init("input", field: view.trailIdentifier(in: window)))
    }
  }
#endif
