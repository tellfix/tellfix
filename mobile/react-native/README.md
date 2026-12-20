# Tellfix for React Native and Expo

**Use a development build. Expo Go cannot load Tellfix.** For React Native
0.76+ on iOS and Android, with the matching Expo modules (SDK 52+). On the
web this package loads but does nothing. Use `@tellfix/web` there. The native SDKs handle the chooser, screenshot
markup, microphone, consent, offline queue and upload.

## Install the local package

From the Tellfix checkout, with Node 24 and pnpm installed, run

```sh
pnpm install --frozen-lockfile
cd mobile/react-native
pnpm pack
```

Copy `tellfix-react-native-0.1.0.tgz` to the root of your app. This package
includes the Swift and Kotlin 0.1.0 SDK sources from the same checkout,
Android resources and the Apple privacy manifest. Expo autolinks the
local podspec and Android library. No published Tellfix pod, Maven artifact
or npm package is required. Avoid linking a second copy of either SDK.

### Expo

```sh
npm install ./tellfix-react-native-0.1.0.tgz
npx expo install expo-dev-client
```

For optional voice notes, add this entry to `expo.plugins` in app.json.

```json
["@tellfix/react-native", {
  "voiceNotes": true,
  "microphonePermission": "Record a voice note with your bug report."
}]
```

Leave the plugin out or set `voiceNotes` to false to add no microphone
permissions. The plugin leaves existing permissions in place. Rebuild from
clean generated projects when removing permissions. Check the final merged
manifest and Info.plist since other modules can also request them.

Run `npx expo prebuild`, then `npx expo run:ios` or `npx expo run:android`.
Rebuild after changing native dependencies or plugin settings.

### Bare React Native

If you haven't set up Expo modules, run `npx install-expo-modules@latest`
first. Choose the Expo SDK matching your React Native version. Then run
`npm install ./tellfix-react-native-0.1.0.tgz`. Use iOS 15.1+ with Xcode 16+
and Android API 24+ with JDK 17. Follow any higher minimums from your version
of React Native.

With SDK 52, npm can nest the Expo runtime dependencies where its older
autolinker misses them. Before rebuilding, run
`npx expo install expo-asset expo-constants expo-file-system expo-font expo-keep-awake`
in the bare app to put the matching dependencies at the app root.

To offer voice notes, add this pair inside the app's Info.plist dictionary

```xml
<key>NSMicrophoneUsageDescription</key>
<string>Record a voice note with your bug report.</string>
```

and this child of the AndroidManifest.xml manifest element

```xml
<uses-permission android:name="android.permission.RECORD_AUDIO" />
```

Run `npx pod-install` on macOS and rebuild each native app.

## Use one client per app

Copy the public key from Settings → Install. For self-hosting, set
`endpoint` to your full HTTPS ingest URL. If you restrict apps, allow each
build's package name and bundle ID in Settings → Apps.

```tsx
import { Tellfix } from "@tellfix/react-native";

await Tellfix.start({ projectKey: "pk_YOUR_KEY", trigger: "shake", optIn: true });
await Tellfix.identify({ id: "42", name: "Demo" });
await Tellfix.setFields([{ label: "Plan", value: "Pro", highlight: true }]);
await Tellfix.log("Payment failed", "error");
await Tellfix.setScreen("Checkout");
await Tellfix.enable();
await Tellfix.open();
```

Use the calls above in an async startup function and button handlers.
Choose `shake` (default), `button` (floating control) or `manual` (your UI).
Use `open("bug")` for screenshot markup or `open("feature")` for an idea.
`dismiss()` closes the flow. Development menus can also respond to shake.
`stop()` removes triggers and JS listeners. At sign-out call
`identify(null)`, `setFields([])` and `clearLogs()`.

With `optIn: true`, automatic triggers start off. `enable()`, `disable()` and
`await Tellfix.isEnabled()` use a per-project preference. Explicit `open()`
still works. Only pass URLs you trust to `await Tellfix.handleUrl(url)`
from React Native Linking, both at launch and for subsequent URL events.
It returns true for a handled `?tellfix=on` or `?tellfix=off` choice.

### React and navigation

The provider owns startup and teardown. Use it in place of calling
`start()` yourself. Identity and fields follow the props when you pass them.
Leave a prop out to set that value through the hook, which returns the same
client as the imperative API.

```tsx
import { Button, Text } from "react-native";
import { TellfixProvider, TellfixMask, useTellfix } from "@tellfix/react-native";

function Account() {
  const feedback = useTellfix();
  return (
    <TellfixMask>
      <Text>Private account details</Text>
      <Button title="Send feedback" onPress={() => void feedback.open()} />
    </TellfixMask>
  );
}

export default function App() {
  return (
    <TellfixProvider projectKey="pk_YOUR_KEY" identity={{ id: "42" }}>
      <Account />
    </TellfixProvider>
  );
}
```

Call `useTellfixScreenTracking(ref)` with the result of
`useNavigationContainerRef()` from React Navigation or Expo Router.
With React Navigation, also pass that ref to `NavigationContainer`. The
helper reads the current route name on readiness and state changes. Route
params stay out of the report. See [the example](example/App.tsx).

### Privacy and beforeSend

Check masks on every sensitive screen. Keep private content inside the
wrapper's bounds. Elements rendered in portals need their own masks.
The last 20 native log entries include explicit logs, console errors and
chained global JS errors. Use `captureErrors: false` to skip automatic JS
collection. Use `voiceNotes: false` at startup to hide recording even if
the app has microphone permission.

Pass a synchronous or async `beforeSend` option to start or the provider.
Return the report with edits, or return null to drop it. You can change
text, title, URL, identity, fields and console errors, and set `keepAudio`
to false to remove audio. Attachments stay native. A thrown error or
rejection drops the report. **After three seconds without a reply the
native SDK sends the original report.** Keep secrets out of logs and
fields at collection time. Do not rely on the hook for required redaction.

```ts
beforeSend: async (report) => {
  report.metadata.consoleErrors = [];
  report.keepAudio = false;
  return report;
}
```

## Run the local example

After packing, copy the example outside the workspace so Metro and npm
resolve the installed tarball as they would in a host app.

```sh
demo=$(mktemp -d)
cp -R example tellfix-react-native-0.1.0.tgz "$demo/"
cd "$demo/example"
npm install
npx tsc --noEmit
npx expo prebuild
node receiver.mjs
```

Leave the loopback receiver running. In a second terminal in that copy of
the example run `npm run ios` for the simulator, or forward the test port
with `adb reverse tcp:18787 tcp:18787` and run `npm run android`.
Use fake data. The receiver prints metadata and file names and discards the
upload. Open Checkout, choose Report a bug, confirm the private row is
covered, draw a box and send. Verify the receiver shows Checkout, the
demo identity, the Plan and Source fields, React Native version and SDK name.
The Source field is added asynchronously through the bridge.

## Optional mobile diagnostics

Pass `optIn`, `trail`, `crashContext`, `crashPrompt` and `replaySeconds={30}` to TellfixProvider as needed. Use `useTellfixScreenTracking` for route changes. A beforeSend hook can set `keepEvents`, `keepCrash` or `keepVideo` to false.

Steps, crash context and replay default to off. Obtain consent before calling
`Tellfix.enable()`. Replay also needs the user to choose **Start masked replay**
in the feedback chooser. Update your privacy notice and review the
[masking, storage and device limitations](https://github.com/tellfix/tellfix/blob/main/mobile/REPLAY.md)
before enabling these options. Custom rendering can appear as solid blocks.
