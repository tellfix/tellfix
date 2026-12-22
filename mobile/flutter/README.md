# Tellfix for Flutter

Let people mark up a screenshot, record a voice note or suggest a feature
without leaving your Android or iOS app. Flutter captures the frame. The
native Tellfix SDKs present the chooser, editor and composer, store consent
and queue and send reports.

## Install from source

Use Flutter 3.50 or later, Android API 24+ (compile SDK 36, JDK 21) and
iOS 15+ (Xcode 16+). In a [Tellfix checkout](https://github.com/tellfix/tellfix)
beside your app, run `cd mobile/flutter && sh tool/prepare.sh`. This stages
the local Swift and Kotlin 0.1.0 SDKs, Android resources and Apple privacy
manifest. Repeat after updating the checkout. Avoid linking a second copy
of the native SDKs.

From the root of your Flutter app, adjust the path and run

```sh
flutter pub add tellfix --path ../tellfix/mobile/flutter
```

Rebuild both apps. The plugin supports Swift Package Manager and CocoaPods.
Use the public key from Settings → Install. If you restrict apps, add each
build's bundle ID and package name to Settings → Apps. For self-hosting,
pass your full HTTPS ingest URL as `endpoint`.

```dart
import 'package:flutter/widgets.dart';
import 'package:tellfix/tellfix.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Tellfix.start(projectKey: 'pk_YOUR_KEY', trigger: TellfixTrigger.shake);
  runApp(TellfixScope(child: MyApp()));
}
```

`start` never throws. If it fails it prints the reason and your app still
launches. On the web and desktop every call does nothing.

Start once in the foreground engine. Choose `shake` (default), `button`
(floating control) or `manual` (only your controls). These calls return
futures and can be awaited in event handlers.

```dart
await Tellfix.identify(TellfixIdentity(id: '42', name: 'Demo'));
await Tellfix.setFields([const TellfixField('Plan', 'Pro', highlight: true)]);
await Tellfix.log('Payment failed', level: TellfixLogLevel.error);
await Tellfix.open(); // chooser
// Or call Tellfix.open(TellfixKind.bug) or Tellfix.open(TellfixKind.feature).
```

Use `dismiss()` to close the flow. At sign-out, call `identify(null)`,
`setFields([])` and `clearLogs()`. Call `stop()` to remove automatic
triggers and restore error handlers.

## Consent and privacy

With `optIn: true`, automatic triggers start off. The native SDK remembers
`enable()` and `disable()` per project. Check `await Tellfix.isEnabled()`.
Explicit `open()` works either way. Pass trusted deep links to
`await Tellfix.handleUri(uri)` on launch and later link events. It returns
true for a handled `?tellfix=on` or `?tellfix=off` choice.

Add `TellfixNavigatorObserver()` to `MaterialApp.navigatorObservers` or
`GoRouter.observers`. Use non-sensitive route names or call
`Tellfix.setScreen('Checkout')`. Dialogs and sheets keep the page's name.
With `StatefulShellRoute`, switching back to a tab is not a navigation, so
call `setScreen` when the tab changes. Reports include the app, device, screen,
Flutter and Dart versions, identity and custom fields you provide, and the
last 20 log entries. Automatic logging chains the existing FlutterError and
PlatformDispatcher handlers. Use `captureErrors: false` to opt out.
Keep secrets out of logs and review your privacy disclosures. There is no
`beforeSend` hook in Dart yet, so nothing can edit a report after it is made.

Wrap the entire app once in `TellfixScope`. Cover private content explicitly,
including password inputs and overlays, and keep it inside the mask bounds.

```dart
TellfixMask(child: CardNumberField())
```

Put the mask inside a `Hero`, and outside a blur or other `ImageFiltered`.
A mask follows its own position, so a `Hero` in flight or a filter can draw
its child somewhere else. Check any custom page transition the same way.

The plugin paints over the transformed bounds of masks before returning
a PNG (up to 2048 pixels on the longest side and 5 MiB). Without a scope
the native SDK captures the screen and **cannot apply Flutter masks**.
On Android, a native screen in front of Flutter is captured by the native
SDK. On iOS a native sheet over Flutter is missing from the picture.
A failed scoped capture disables the Android screenshot or produces a
black placeholder on iOS.

The Android 16 emulator integration test confirmed that the Flutter PNG
omits a native view using hybrid composition. Maps, video and web views may
therefore appear blank. Other composition modes and iOS platform views can
behave differently. Check screenshots on each target device before shipping.
Do not rely on an embedded view being absent to protect private data.

## Optional voice notes

In the host app, add this pair to the Info.plist dictionary.

```xml
<key>NSMicrophoneUsageDescription</key>
<string>Record a voice note with your bug report.</string>
```

Add this child to the AndroidManifest.xml manifest element.

```xml
<uses-permission android:name="android.permission.RECORD_AUDIO" />
```

Omit the permissions to leave recording out, or pass `voiceNotes: false`
if the app uses the microphone for other reasons.

## Development

Run `sh tool/prepare.sh`, `flutter pub get`, `flutter analyze` and
`flutter test`. After editing the bridge run
`sh tool/generate.sh` and commit all three outputs.
The local build uses the bundled Kotlin sources. The Gradle dependency
for a build without bundled sources requires the matching Maven release.
Check that both SDKs are included in `flutter pub publish --dry-run`.
See [the example](example/README.md) for a local smoke test.

## Optional mobile diagnostics

Pass `optIn: true, trail: true, crashContext: true, replaySeconds: 30` to Tellfix.start. Set `crashPrompt: true` to offer the composer after an unexpected exit. Use TellfixScope and TellfixNavigatorObserver for mask-aware gestures and route changes.

Steps, crash context and replay default to off. Obtain consent before calling
`Tellfix.enable()`. Replay also needs the user to choose **Start masked replay**
in the feedback chooser. Update your privacy notice and review the
[masking, storage and device limitations](https://github.com/tellfix/tellfix/blob/main/mobile/REPLAY.md)
before enabling these options. Custom rendering can appear as solid blocks.
