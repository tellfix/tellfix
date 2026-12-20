import WebKit

#if os(macOS)
import AppKit
import SafariServices
typealias PlatformViewController = NSViewController
#else
import UIKit
typealias PlatformViewController = UIViewController
#endif

// The containing app only displays local instructions. Open the website
// outside this web view, leaving the setup screen available on return.
final class ViewController: PlatformViewController, WKNavigationDelegate {
    @IBOutlet private var webView: WKWebView!

    override func viewDidLoad() {
        super.viewDidLoad()
        webView.navigationDelegate = self
        let page = Bundle.main.url(forResource: "Main", withExtension: "html")!
        webView.loadFileURL(page, allowingReadAccessTo: Bundle.main.resourceURL!)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        #if os(macOS)
        webView.evaluateJavaScript("document.body.className = 'mac'")
        #else
        webView.evaluateJavaScript("document.body.className = 'ios'")
        #endif
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, action.navigationType == .linkActivated else {
            decisionHandler(action.request.url?.isFileURL == true ? .allow : .cancel)
            return
        }
        decisionHandler(.cancel)
        #if os(macOS)
        if url.absoluteString == "tellfix:settings", let id = Bundle.main.bundleIdentifier {
            SFSafariApplication.showPreferencesForExtension(withIdentifier: id + ".Extension") { _ in }
            return
        }
        #endif
        guard url.absoluteString == "https://tellfix.app/" else { return }
        #if os(macOS)
        NSWorkspace.shared.open(url)
        #else
        UIApplication.shared.open(url)
        #endif
    }
}
