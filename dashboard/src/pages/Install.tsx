import { Link } from "react-router";

import { API_URL } from "../lib/authConfig";
import { installTabs } from "../lib/snippet";

export function Install() {
  return (
    <main className="mx-auto max-w-2xl space-y-5 px-6 py-12 text-default">
      <h1 className="text-2xl font-bold text-emphasis">Install Tellfix</h1>
      <p>For a snippet with your project key, open Settings in your project and choose Install.</p>
      <ul className="space-y-3">
        <li>
          <Link className="text-emphasis underline" to="/install/ios">
            iOS with SwiftUI or UIKit
          </Link>
        </li>
        <li>
          <a className="text-emphasis underline" href="https://tellfix.app/install">
            Web widget and integrations
          </a>
        </li>
      </ul>
    </main>
  );
}

export function InstallIOS() {
  const snippet = installTabs()
    .find((tab) => tab.platform === "ios")
    ?.code("pk_YOUR_KEY", `${API_URL}/ingest`);
  return (
    <main className="mx-auto max-w-2xl space-y-5 px-6 py-12 text-default">
      <Link className="text-sm underline" to="/install">
        Install guides
      </Link>
      <h1 className="text-2xl font-bold text-emphasis">Tellfix for iOS</h1>
      <p>
        Let people report a bug or suggest a feature from your SwiftUI or UIKit app. You need Swift 6 and an iOS 15 or
        later deployment target.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Add the Swift package</h2>
      <p>
        Download the{" "}
        <a className="text-emphasis underline" href="https://github.com/tellfix/tellfix">
          Tellfix source
        </a>
        . In Xcode, choose File, Add Package Dependencies, then Add Local. Select <code>mobile/ios</code> and link the
        Tellfix product to your app target.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Start reporting</h2>
      <p>
        Replace <code>pk_YOUR_KEY</code> with the public key from project settings. If you restrict Apps, add the bundle
        ID of each build you want to test.
      </p>
      <pre className="overflow-x-auto rounded-xl bg-elevated p-4 text-sm">
        <code>{snippet}</code>
      </pre>
      <p>
        Shake the device or call <code>Tellfix.open()</code>. For a floating button use <code>.button</code>. For only
        your own control use <code>.manual</code>. In SwiftUI you can also place <code>TellfixButton()</code> in a view.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Protect private details</h2>
      <p>
        Mask sensitive views with <code>.tellfixMasked()</code> or <code>view.tellfixMasked = true</code>. Secure text
        fields are masked automatically. Add <code>NSMicrophoneUsageDescription</code> to Info.plist to offer voice
        notes.
      </p>
      <p>
        Reports include app, device, network type and screen details, the message, a marked screenshot for bugs, any
        voice note and up to 20 entries from <code>Tellfix.log</code>. Identity and custom fields come from your app.
        Review your privacy disclosures before release.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Check the connection</h2>
      <p>
        Open Screenshot on a test screen, draw a box and send a report. In your project, check that the crop matches the
        box and private views are covered.
      </p>
    </main>
  );
}
