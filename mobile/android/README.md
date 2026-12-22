# Tellfix for Android

Let people report a bug or suggest a feature from a Kotlin app. The Views
library works on its own. The Compose library adds a button and a masking
modifier and includes the Views library. Both support API 24 and later and
compile against API 36.

## Install from source

The libraries are not on Maven Central yet, so build them once from a Tellfix
checkout. You need JDK 21 and the Android SDK with platform 36. No signing
key is needed.

```sh
cd tellfix/mobile/android
./gradlew publishToMavenLocal
```

In your app's `settings.gradle.kts`, let Gradle find them. Run the command
again after you update the checkout.

```kotlin
dependencyResolutionManagement {
    repositories {
        mavenLocal { content { includeGroup("app.tellfix") } }
        google()
        mavenCentral()
    }
}
```

Your app needs compileSdk 36. We tested with Android Gradle Plugin 8.13 and
Kotlin 2.2. In the app module, choose one line.

```kotlin
dependencies {
    implementation("app.tellfix:tellfix-android:0.1.0") // Views
    // implementation("app.tellfix:tellfix-compose:0.1.0") // Compose
}
```

If your app uses Android Gradle Plugin 9.1.0 exactly, you can add
`includeBuild("../tellfix/mobile/android")` to `settings.gradle.kts` instead.
Gradle does not allow two versions of the plugin in one build.

Copy your public project key from Settings → Install → Android. If you
restrict reports in Settings → Apps, include each build's application ID.
Start once at launch in your registered Application class.

```kotlin
import android.app.Application
import app.tellfix.*

class CheckoutApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Tellfix.start(this, projectKey = "pk_YOUR_KEY", options = TellfixOptions(
            trigger = Trigger.SHAKE,
            optIn = false,
            voiceNotes = true,
        ))
    }
}
```

Calling `start` again replaces the client. Set the identity, fields and
hooks again after it.

The default endpoint is `https://app.tellfix.app/ingest`. For self-hosting
pass your full HTTPS ingest URL as `endpoint`. A device needs a reachable
host. Its localhost refers to the device itself.

Shake listens to the accelerometer only with a resumed activity. Use
`Trigger.BUTTON` for a floating control or `Trigger.MANUAL` for only your
own UI. Call `Tellfix.open()` for the chooser, `Tellfix.open(Kind.BUG)` for
markup or `Tellfix.open(Kind.FEATURE)` for an idea. Use the main thread for
all calls except logging. In Compose, import `app.tellfix.compose.*`.

```kotlin
// Views
accountView.tellfixMasked = true
feedbackButton.setOnClickListener { Tellfix.open() }

// Compose
Text("Private account details", Modifier.tellfixMasked())
TellfixButton()
```

With `optIn = true`, automatic triggers start disabled. `Tellfix.enable()`,
`Tellfix.disable()` and `Tellfix.isEnabled` use a project-specific preference.
Manual opening always works. Pass trusted incoming links to
`Tellfix.handle(uri)` to process `?tellfix=on` or `?tellfix=off`. The SDK
declares no intent filters.

## Include context and filter a report

```kotlin
Tellfix.identify(Identity(id = "u_1", email = "tester@example.com", name = "Sam"))
Tellfix.setFields(listOf(ReportField("Plan", "Pro", highlight = true)))
Tellfix.setScreen("Checkout", url = "checkout://payment")
Tellfix.log("Payment failed", level = LogLevel.ERROR, throwable = e)
Tellfix.beforeSend { report ->
    report.copy(
        fields = report.fields.filter { it.label != "Token" },
        metadata = report.metadata.copy(url = ""),
    )
}
```

The suspend hook runs before encoding, storage and upload. Return `null`
to cancel. Fields support TEXT, EMAIL, PHONE, URL and ID. The encoder keeps
the first 30 nonblank labels, up to 60 UTF-16 units per label and 500 per
value. The last 20 explicit logs stay in memory. If your app uses Timber 5,
plant `Timber.plant(TellfixTree())` to include errors. Avoid secrets in
messages, exceptions and links. At sign-out call `Tellfix.dismiss()`, then
`identify(null)`, `setFields(emptyList())`, `clearLogs()` and `setScreen(null)`
on Tellfix. Already submitted reports can still be delivered.

## Screenshots and voice

The chooser freezes the screen before showing the dialog. A feature sends
no screenshot. For a bug, check what is visible and select Box, Arrow, Pen
or Text. For Text, enter a label and tap to place it. Use Undo to remove
the last mark. The PNG includes the marks. The crop covers their union in
dp. Images use at most two pixels per dp, reduced to fit 5 MiB.

The SDK masks Android password input types and marked views, including on
supplied images. Mark sensitive Compose content, including passwords, with
`Modifier.tellfixMasked()`. Mask custom-rendered details in the renderer.
Window PixelCopy runs on API 26+, with a decor draw fallback. SurfaceView
uses a separate copy. On API 29+ visible dialog and sheet roots associated
with this activity can also be drawn. Other windows, protected media and
some GPU-backed content may be missing. A protected activity or detected
secure window disables capture, including custom screenshots. A bug needs
a screenshot, so the dialog explains how to proceed and offers an idea.

To enable voice notes, add this permission in the host manifest, outside
the application element.

```xml
<uses-permission android:name="android.permission.RECORD_AUDIO" />
```

The button is hidden without that declaration or with `voiceNotes = false`.
The first recording asks for permission. A note uses AAC in MPEG-4, up to
two minutes and 10 MiB. Leaving the app or rotating the device cancels an
active recording. Rotating keeps the rest of the report.
A feature needs text or a voice note and has three importance levels.

## Native bridges

Use a full-window bitmap with `Tellfix.open(Kind.BUG, screenshot = image)`
or supply a suspend provider for manual and automatic triggers. An explicit
bitmap takes precedence. Returning null requests native capture. Supply
`sdk = Sdk("tellfix-flutter", wrapperVersion)` in the startup options, or
the corresponding React Native name. Use `setScreen` for route changes.
The renderer and bridge in this example belong to the host.

```kotlin
Tellfix.setScreenshotProvider { renderer.snapshot() }
Tellfix.onResult { result ->
    when (result) {
        is Delivery.Sent -> bridge.sent(result.id)
        Delivery.Queued -> bridge.queued()
        Delivery.Dropped -> bridge.cancelled()
    }
}
```

Pass null to clear a hook. A queued result means delivery is pending.
The callback describes the initial submission. A rejected request shows
the error in the composer.

## Privacy and delivery

Review your app's disclosures and downstream integrations before release.
A report includes the message, feature importance or bug PNG with optional
region, any voice note, and app ID, name, version and build. It also includes
the SDK name and version, device model and manufacturer, Android version
and API level, orientation, connection type, language, time zone, viewport,
scale, screen name and any deep link, identity, fields and recent logs you
provide. The library declares INTERNET and ACCESS_NETWORK_STATE. It reads
neither logcat nor network traffic.

The filtered multipart request is staged in the app's private no-backup
files directory before it is sent. Closing the form does not stop it. On
network errors and 408, 429 and 5xx responses the SDK retries with
the original Idempotency-Key after 10 seconds, doubling up to one hour.
Restarting the same project and endpoint retries pending reports. Any other
4xx ends retries. The next scan discards requests at seven days. The matching
backend deduplicates Android uploads for seven days. Removing the app
deletes pending requests.

## Development and release checks

From this directory run the following with an Android SDK and JDK 21.
The samples target API 36. Both use a dummy key and cancel in beforeSend
so no demo data leaves the device. Change the trigger in
`samples/shared/Demo.kt` to test shake and manual mode. The Compose sample
declares microphone access. The Views sample includes a SurfaceView and
a protected screen.

```sh
./gradlew :tellfix-android:testDebugUnitTest assembleDebug
./gradlew :samples:views:connectedDebugAndroidTest :samples:compose:connectedDebugAndroidTest
./gradlew :tellfix-android:assembleRelease :tellfix-compose:assembleRelease sourceReleaseJar javaDocReleaseJar
```

The JVM tests use the server's mobile fixture and Robolectric. For the
loopback round trip, configure isolated Postgres in `backend/.env.test`
and run `TELLFIX_TEST_ANDROID=1 pnpm -F @tellfix/backend test test/android.int.test.ts`
from the repo root. It submits one marked PNG and simulated voice data
twice and reads back one stored issue, the crop and a fake transcript.

Before release, check physical shake, real microphone recording, denied
permission, protected screens, dark mode, large fonts and TalkBack on a
phone. Confirm the coordinates and verify the app.tellfix namespace with
Sonatype. The Gradle publishing plugin configures Central Portal and
signing. A release environment needs Central user token properties
`mavenCentralUsername`, `mavenCentralPassword` and in-memory
`signingInMemoryKey`, `signingInMemoryKeyPassword` via private
`ORG_GRADLE_PROJECT_` environment variables. The test workflow has no
publishing credentials or release step.

## Optional mobile diagnostics

Use `TellfixOptions(optIn = true, trail = true, crashContext = true, replay = Replay.Rolling(30))`. Set `crashPrompt = true` to offer the composer after an unexpected exit. Compose hosts should call `Tellfix.setScreen("Cart")` on navigation.

Steps, crash context and replay default to off. Obtain consent before calling
`Tellfix.enable()`. Replay also needs the user to choose **Start masked replay**
in the feedback chooser. Update your privacy notice and review the
[masking, storage and device limitations](https://github.com/tellfix/tellfix/blob/main/mobile/REPLAY.md)
before enabling these options. Custom rendering can appear as solid blocks.
