# Tellfix for iOS

Collect a bug report or feature request in a SwiftUI or UIKit app. The source
package supports iPhone and iPad on iOS 15 or later, uses Swift 6 and has no
third-party dependencies. The library and module are both named `Tellfix`.

## Install from source

1. In Xcode choose File → Add Package Dependencies → Add Local. Select the
   directory containing this README and `Package.swift` (`mobile/ios` in the
   Tellfix monorepo). Add the Tellfix product to your app target.
2. Copy your project's public `pk_…` key from Settings → Install → iOS. If
   Settings → Apps restricts reports, include the bundle IDs of the builds
   you want to accept.
3. Start once on the main actor at launch. For self-hosting, pass your full
   HTTPS ingest URL as the `endpoint` option. The default is
   `https://app.tellfix.app/ingest`.

For SwiftUI, put the following in your app. In UIKit, use the same
`Tellfix.start` call in `application(_:didFinishLaunchingWithOptions:)`
and call `Tellfix.open()` from a button action.

```swift
import SwiftUI
import Tellfix

@main
struct CheckoutApp: App {
    init() {
        Tellfix.start(projectKey: "pk_YOUR_KEY", options: .init(
            trigger: .shake, optIn: false, voiceNotes: true
        ))
    }

    var body: some Scene {
        WindowGroup {
            VStack {
                Text("Private account details").tellfixMasked()
                TellfixButton()
                Button("Report a bug") { Tellfix.open(.bug) }
            }
            .onOpenURL { url in
                if url.scheme == "checkout" && url.host == "beta" {
                    Tellfix.handle(url)
                }
            }
        }
    }
}
```

The default `.shake` trigger observes `UIWindow.motionEnded` and calls the
original implementation. If a custom responder handles motion, forward it
to `super` to let it reach the window. Use `.button` for a floating control
or `.manual` for only your own controls. Call `Tellfix.open()` for the
chooser, `Tellfix.open(.bug)` for markup, or `Tellfix.open(.feature)` to
write an idea. Pass `in: window.windowScene` to target a specific scene.
Closing the overlay returns control to your app.

With `optIn: true`, automatic triggers start disabled. Call
`Tellfix.enable()`, `Tellfix.disable()` or read `Tellfix.isEnabled` to
manage the choice stored per project. Manual opening always works.
`Tellfix.handle(url)` returns true for `?tellfix=on` and `?tellfix=off`.
Choose which incoming links to forward. The SDK registers no URL schemes.

## Add context and scrub reports

```swift
Tellfix.identify(.init(id: "u_1", email: "tester@example.com", name: "Sam"))
Tellfix.setScreen("Checkout", url: URL(string: "checkout://payment"))
Tellfix.setFields([.init(label: "Plan", value: "Pro", highlight: true)])
Tellfix.log("Payment failed", level: .error)
Tellfix.beforeSend { report in
    var clean = report
    clean.fields.removeAll { $0.label == "Token" }
    clean.metadata.url = ""
    return clean
}
```

Return `nil` to drop a report before upload or persistence. The hook can be
asynchronous. On sign-out, dismiss any open draft with `Tellfix.dismiss()`,
then call `identify(nil)`, `setFields([])`, `clearLogs()` and
`setScreen(nil)` on Tellfix. Dismissal does not recall a submitted report.
Fields support `text`, `email`, `phone`, `url` and `id`. The first 30
nonblank labels are kept, with 60 UTF-16 units per label and 500 per value.
The last 20 explicit log entries stay in memory. Never log secrets. The SDK
doesn't read the system log or record network requests.

## Capture, voice and delivery

The chooser and bug flow freeze the active scene before presenting the SDK.
Use `.tellfixMasked()` in SwiftUI or `view.tellfixMasked = true` in UIKit.
The SDK covers marked views and secure text inputs with solid rectangles.
Review the screenshot before sending. A bug can include box, arrow, pen
and text marks. Select Text, enter a label, then tap to place it. Undo
removes the last mark. The crop uses scene points and the PNG uses up to
2 pixels per point, falling back to 1× if necessary to fit 5 MB. A UIKit
accessibility identifier path at the region center can appear as Element.
Use stable identifiers without personal data.

To offer voice notes, include a nonempty `NSMicrophoneUsageDescription`
in your app's Info.plist, for example “Record a voice note to attach to your
feedback.” The permission request follows a tap on Record. Without that key
or with `voiceNotes: false`, the control is hidden. A note is AAC in an M4A
file, limited to two minutes and 10 MB. The server receives `audio/mp4`.
Recording uses the shared audio session and can interrupt other playback.
Feature requests need text or a voice note and support three importance levels.

Each submission is a multipart POST. The filtered upload is saved with its
idempotency key in Application Support/Tellfix, protected while the device
is locked and excluded from backups, and deleted once it is sent. Closing
the form while it sends doesn't cancel it. A network failure, a server 5xx,
408 or 429 keeps it for later. Retries back off from 10 seconds to an hour while the app runs,
and resume at launch for the same project and endpoint. After seven days
the next queue scan discards it. The matching backend deduplicates iOS
retries for seven days. Any other 4xx stops retries and an immediate rejection
shows the server's error. A queued result means delivery is still pending.

## Native bridges and custom rendering

All calls into Tellfix run on the main actor. Supply a full scene image with
`Tellfix.open(.bug, screenshot: image)`, or use an async provider for the
chooser, shake and floating button. Explicit images take precedence. Returning
`nil` falls back to UIKit capture. Mask private content in custom rendering
before handing it over. UIKit cannot inspect views inside a game or Flutter
canvas. The image is fitted to the scene's point dimensions.

```swift
Tellfix.setScreenshotProvider { await renderer.snapshot() }
Tellfix.onResult { result in
    switch result {
    case .sent(let id): bridge.sent(id)
    case .queued: bridge.queued()
    case .dropped: bridge.cancelled()
    }
}
```

The renderer and bridge above are supplied by the host. Pass
`sdk: .init(name: "tellfix-flutter", version: wrapperVersion)` or the
corresponding React Native name in startup options to identify a wrapper.
Use `setScreen` to name a route, and `beforeSend` to apply a bridge policy
before the request is encoded. Pass `nil` to remove a hook.

## Privacy manifest

The package bundles `PrivacyInfo.xcprivacy`. It declares app-only
UserDefaults access for the reporting preference under reason
[`CA92.1`](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitypereasons).
The [data types](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacycollecteddatatypes/nsprivacycollecteddatatype)
below are declared for app functionality, potentially linked to the reporter,
with tracking disabled. Review your own app's disclosures, custom fields,
delivery destinations and retention settings before shipping.

| Manifest value | Report content |
| --- | --- |
| NSPrivacyCollectedDataTypeUserID | Optional account ID |
| NSPrivacyCollectedDataTypeEmailAddress | Optional email |
| NSPrivacyCollectedDataTypeName | Optional name |
| NSPrivacyCollectedDataTypePhoneNumber | Optional phone number |
| NSPrivacyCollectedDataTypePhotosorVideos | Bug screenshot with markup or optional masked replay |
| NSPrivacyCollectedDataTypeCrashData | Optional system diagnostic and stack |
| NSPrivacyCollectedDataTypeProductInteraction | Optional steps, screen names and taps |
| NSPrivacyCollectedDataTypeAudioData | Optional voice recording |
| NSPrivacyCollectedDataTypeOtherUserContent | Message, feature importance and fields |
| NSPrivacyCollectedDataTypeOtherDiagnosticData | App ID, name, version and build, SDK, device model, OS, orientation, network type, language, time zone, viewport, scale, screen, optional deep link, region, selector and recent logs |

## Development

Run `swift test` on a Mac for the contract, graphics, preference and
queue tests. macOS is a test host. The reporting UI requires iOS.
For simulator tests, use an installed iPhone simulator destination.

```sh
destination='platform=iOS Simulator,name=iPhone 16'
xcodebuild -scheme Tellfix -destination "$destination" test
cd Samples
xcodegen generate
for scheme in SwiftUIDemo UIKitDemo; do
  xcodebuild -project TellfixSamples.xcodeproj -scheme "$scheme" -destination "$destination" test
done
```

Install XcodeGen for the samples. Both use a fake response restricted to a
loopback URL. The SwiftUI demo includes a microphone description and the
UIKit demo exercises its absence. Set the launch environment variable
`TRIGGER` to `shake` or `manual` to change the default floating button.
The shake test invokes the responder method. Check physical shake, undo,
microphone permission, VoiceOver, Dynamic Type and light and dark appearance
on a device before release.

In the monorepo, configure an isolated Postgres test database in
`backend/.env.test`. From the repository root run
`TELLFIX_TEST_IOS=1 pnpm -F @tellfix/backend test test/ios.int.test.ts`.
It starts the ingest app on a temporary loopback port, sends Swift multipart
data twice, then checks the authenticated issue API for the crop and fake
transcript. CI compares the bundled contract fixture against
`packages/server/fixtures/mobile-report.json`. Keep the package directory
self-contained so it can be mirrored as the root of a SwiftPM repository.

## Optional mobile diagnostics

Use `Tellfix.Options(optIn: true, trail: true, crashContext: true, replay: .rolling(seconds: 30))`. Set `crashPrompt: true` to offer the composer after an unexpected exit. SwiftUI hosts should call `Tellfix.setScreen("Cart")` on navigation.

Steps, crash context and replay default to off. Obtain consent before calling
`Tellfix.enable()`. Replay also needs the user to choose **Start masked replay**
in the feedback chooser. Update your privacy notice and review the
[masking, storage and device limitations](https://github.com/tellfix/tellfix/blob/main/mobile/REPLAY.md)
before enabling these options. Custom rendering can appear as solid blocks.
