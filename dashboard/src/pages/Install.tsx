import { Link } from "react-router";

import { ScrollRegion } from "../components/ScrollRegion";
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
          <Link className="text-emphasis underline" to="/install/react-native">
            React Native
          </Link>
        </li>
        <li>
          <Link className="text-emphasis underline" to="/install/expo">
            Expo development builds
          </Link>
        </li>
        <li>
          <Link className="text-emphasis underline" to="/install/flutter">
            Flutter for Android and iOS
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
      <ScrollRegion as="pre" label="iOS setup snippet" className="overflow-x-auto rounded-xl bg-elevated p-4 text-sm">
        <code>{snippet}</code>
      </ScrollRegion>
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
      <ScrollRegion
        as="pre"
        label="Android setup snippet"
        className="overflow-x-auto rounded-xl bg-elevated p-4 text-sm"
      >
        <code>{snippet}</code>
      </ScrollRegion>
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

export function InstallExpo() {
  return <ReactNativeGuide expo />;
}

export function InstallReactNative() {
  return <ReactNativeGuide expo={false} />;
}

const voicePlugin = `["@tellfix/react-native", {
  "voiceNotes": true,
  "microphonePermission": "Record a voice note with your bug report."
}]`;

function ReactNativeGuide({ expo }: { expo: boolean }) {
  const snippet = installTabs()
    .find((tab) => tab.platform === "react-native")
    ?.code("pk_YOUR_KEY", `${API_URL}/ingest`);
  return (
    <main className="mx-auto max-w-2xl space-y-5 px-6 py-12 text-default">
      <Link className="text-sm underline" to="/install">
        Install guides
      </Link>
      <h1 className="text-2xl font-bold text-emphasis">Tellfix for {expo ? "Expo" : "React Native"}</h1>
      <p>
        Use a development build. Expo Go cannot load the native SDKs. You need React Native 0.76 or later with Expo
        modules.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Install from source</h2>
      <p>
        Download the{" "}
        <a className="underline" href="https://github.com/tellfix/tellfix">
          Tellfix source
        </a>
        . At its root run <code>pnpm install</code>, then <code>cd mobile/react-native</code> and <code>pnpm pack</code>
        . Copy the resulting tarball to your app folder.
      </p>
      {!expo && (
        <p>
          In a bare app without Expo modules, run <code>npx install-expo-modules@latest</code> first. For SDK 52, run{" "}
          <code>npx expo install expo-asset expo-constants expo-file-system expo-font expo-keep-awake</code> so the
          native build can find the Expo dependencies.
        </p>
      )}
      <p>
        In your app run <code>npm install ./tellfix-react-native-0.1.0.tgz</code>. Both native SDKs are included.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Choose whether to offer voice notes</h2>
      {expo ? (
        <>
          <p>
            For voice notes, add this entry to <code>expo.plugins</code> in app.json. Leave it out to skip microphone
            permissions.
          </p>
          <ScrollRegion
            as="pre"
            label="Expo voice notes plugin config"
            className="overflow-x-auto rounded-xl bg-elevated p-4 text-sm"
          >
            <code>{voicePlugin}</code>
          </ScrollRegion>
          <p>
            Run <code>npx expo install expo-dev-client</code>, <code>npx expo prebuild</code>, then{" "}
            <code>npx expo run:ios</code> or <code>npx expo run:android</code>.
          </p>
        </>
      ) : (
        <>
          <p>
            For voice notes, add <code>NSMicrophoneUsageDescription</code> with a purpose string to Info.plist and
            declare <code>android.permission.RECORD_AUDIO</code> in AndroidManifest.xml.
          </p>
          <p>
            Run <code>npx pod-install</code> for iOS and rebuild your native apps.
          </p>
        </>
      )}
      <h2 className="text-lg font-bold text-emphasis">Start reporting</h2>
      <p>
        Start once in your app entry point with the public key from Settings → Install. Check that your device can reach
        the endpoint. If you restrict apps, include your iOS bundle ID and Android package name.
      </p>
      <ScrollRegion
        as="pre"
        label={expo ? "Expo setup snippet" : "React Native setup snippet"}
        className="overflow-x-auto rounded-xl bg-elevated p-4 text-sm"
      >
        <code>{snippet}</code>
      </ScrollRegion>
      <p>
        Wrap private views in <code>TellfixMask</code>. JavaScript errors share the last 20 log entries. Pass{" "}
        <code>captureErrors: false</code> to disable automatic collection and <code>voiceNotes: false</code> to hide
        recording even if your app already uses the microphone.
      </p>
      <p>
        <code>beforeSend</code> can edit or drop a report. If it takes more than three seconds, the original report is
        sent, so keep secrets out of logs and fields rather than relying on it to remove them.
      </p>
      <p>
        Call <code>useTellfixScreenTracking(navigationRef)</code> with your React Navigation or Expo Router container
        ref. Open feedback, mark a screenshot and check the screen name and masks in the report.
      </p>
    </main>
  );
}

export function InstallFlutter() {
  const snippet = installTabs()
    .find((tab) => tab.platform === "flutter")
    ?.code("pk_YOUR_KEY", `${API_URL}/ingest`);
  return (
    <main className="mx-auto max-w-2xl space-y-5 px-6 py-12 text-default">
      <Link className="text-sm underline" to="/install">
        Install guides
      </Link>
      <h1 className="text-2xl font-bold text-emphasis">Tellfix for Flutter</h1>
      <p>Collect feedback on Android (API 24+) and iOS (15+). Use Flutter 3.50, JDK 21 and Xcode 16 or later.</p>
      <h2 className="text-lg font-bold text-emphasis">Install from source</h2>
      <p>
        Put the{" "}
        <a className="underline" href="https://github.com/tellfix/tellfix">
          Tellfix checkout
        </a>{" "}
        beside your app. From <code>mobile/flutter</code> run <code>sh tool/prepare.sh</code> to include both native
        SDKs. From your app run <code>flutter pub add tellfix --path ../tellfix/mobile/flutter</code>. Adjust the path
        for your checkout. Rebuild the app.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Start reporting</h2>
      <p>
        Use the public key from Settings → Install and your own root widget in place of MyApp. If you restrict apps,
        allow the package name and bundle ID in Settings → Apps.
      </p>
      <ScrollRegion
        as="pre"
        label="Flutter setup snippet"
        className="overflow-x-auto rounded-xl bg-elevated p-4 text-sm"
      >
        <code>{snippet}</code>
      </ScrollRegion>
      <p>
        Add <code>TellfixNavigatorObserver()</code> to your navigator or go_router observers for named routes. For
        optional voice notes add <code>NSMicrophoneUsageDescription</code> to Info.plist and declare{" "}
        <code>android.permission.RECORD_AUDIO</code> in AndroidManifest.xml.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Check a test report</h2>
      <p>
        Wrap private content in <code>TellfixMask(child: ...)</code> inside the scope. Without the scope the native SDK
        captures the screen and cannot see Flutter masks. Embedded maps, video and web views may appear blank. Shake or
        call <code>Tellfix.open()</code>, check the masked screenshot, mark a region and send it. Check the route,
        recent logs and screenshot in your project. Use <code>captureErrors: false</code> to skip automatic Flutter and
        Dart error collection.
      </p>
    </main>
  );
}
