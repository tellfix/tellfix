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
          <Link className="text-emphasis underline" to="/install/android">
            Android with Compose or Views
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

export function InstallAndroid() {
  const snippet = installTabs()
    .find((tab) => tab.platform === "android")
    ?.code("pk_YOUR_KEY", `${API_URL}/ingest`);
  return (
    <main className="mx-auto max-w-2xl space-y-5 px-6 py-12 text-default">
      <Link className="text-sm underline" to="/install">
        Install guides
      </Link>
      <h1 className="text-2xl font-bold text-emphasis">Tellfix for Android</h1>
      <p>
        Collect bugs and feature requests in Kotlin apps using Views or Jetpack Compose. Use Android 7.0 (API 24) or
        later and compile with API 36.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Add the SDK from source</h2>
      <p>
        Download the{" "}
        <a className="underline" href="https://github.com/tellfix/tellfix">
          Tellfix source
        </a>{" "}
        and run <code>./gradlew publishToMavenLocal</code> in its mobile/android folder. You need JDK 21 and Android
        platform 36. Then add <code>mavenLocal()</code> to the repositories in your settings.gradle.kts.
      </p>
      <p>
        In your app’s Gradle dependencies, add <code>implementation("app.tellfix:tellfix-android:0.1.0")</code> for
        Views or <code>implementation("app.tellfix:tellfix-compose:0.1.0")</code> for Compose. The Compose package
        includes the Views SDK.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Start reporting</h2>
      <p>
        Use the public key from Settings → Install. If you restrict apps, add each build’s application ID to Settings →
        Apps. Use an HTTPS endpoint reachable from the device.
      </p>
      <pre className="overflow-x-auto rounded-xl bg-elevated p-4 text-sm">
        <code>{snippet}</code>
      </pre>
      <p>
        Shake the device or call <code>Tellfix.open()</code>. Use <code>Trigger.BUTTON</code> for a floating button or{" "}
        <code>Trigger.MANUAL</code> for your own controls. In Compose, import <code>app.tellfix.compose.*</code> and add{" "}
        <code>TellfixButton()</code>.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Protect private details</h2>
      <p>
        Use <code>view.tellfixMasked = true</code> or <code>Modifier.tellfixMasked()</code> on sensitive content,
        including Compose password fields. The SDK masks password inputs in Views automatically. To offer voice notes,
        declare <code>android.permission.RECORD_AUDIO</code> in the app manifest.
      </p>
      <p>
        Reports include the message, app, device, network type, screen, up to 20 explicit logs, any identity and fields
        you supply, a screenshot for bugs and any voice note. Review your privacy disclosures before release.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Check the connection</h2>
      <p>
        Choose Screenshot on a test screen. Check the masks, mark a box and send the report. In your project, verify
        that the crop matches the box.
      </p>
    </main>
  );
}
