# Tellfix for Safari

Test build for Mac, iPhone and iPad. Store approval and device validation are pending.

## Build and check locally

From the repository root on a Mac with full Xcode and the macOS and iOS SDKs selected, run

```sh
pnpm install --frozen-lockfile
pnpm -F @tellfix/extension test
pnpm -F @tellfix/extension build:safari
```

The [shared build](../README.md) produces `extension/dist/safari/` and
`safari.zip` on any OS. Set `TELLFIX_API_URL` to your HTTPS server for a
self-hosted build. Leave `TELLFIX_EXTENSION_EXTRA_HOSTS` unset.

On macOS, [build.sh](build.sh) checks the zip against the folder, runs
[Apple’s packager](https://developer.apple.com/documentation/safariservices/packaging-a-web-extension-for-safari)
and fails on compatibility warnings. Each run makes a fresh `apple.XXXXXX/`
directory under the build output and prints the path. It contains

- `compatibility.log` with the packager report.
- `Tellfix/Tellfix.xcodeproj` with two app schemes and two embedded web
  extension targets. The script copies the extension and installs the
  shared setup screen in both apps. Rebuild after changing the sources.
- `DerivedData/Build/Products/Release/Tellfix.app` for macOS and
  `DerivedData/Build/Products/Release-iphoneos/Tellfix.app` for iPhone
  and iPad. The script compares the bundled resources with the inputs.

The builds use generic destinations and disable signing. They require no
simulator, device or Apple account. The Safari workflow runs the same
checks on relevant pull requests with the `ci` label. Our test baseline is macOS 14 and
iOS/iPadOS 17 with Safari 17 or later. This keeps session storage in memory
across worker restarts and supports injection in the page’s main world.

The shared Playwright test loads both MV3 builds in Chromium. It checks
device login, project selection, injection on a strict CSP page and report
delivery. For Safari it disables tab capture and taps a box onto the
screenshot at phone width. This leaves Safari’s actual permission prompts,
tab capture and recording behavior for the checks below.

## Manual test plan

Record build number, hardware, OS, Safari version, permissions and outcome
for each step on **macOS Safari, a real iPhone and a real iPad**. Use
signed test builds, a test account with two projects and pages containing
only test data. Repeat on TestFlight before release.

1. Launch Tellfix. Check the setup screen in light and dark mode and with
   larger text. Follow the tellfix.app link and return. On Mac use **Open
   Safari Settings** or Safari → Settings → Extensions. On iPhone and iPad
   open Settings → Apps → Safari → Extensions (Settings → Safari →
   Extensions on version 17). Enable Tellfix.
2. Open an HTTPS page without Tellfix. Choose Tellfix from the Mac toolbar
   or the mobile page menu. Check denial and recovery for website access,
   including the Tellfix API host. No access to all sites should be asked for.
3. On a fresh install, start sign-in. Safari should ask for access to the
   Tellfix host first. Refuse it, check the message, then allow it. Check the new tab opens the dashboard at `/cli?code=…`,
   verify the code and **Tellfix for Safari**, then approve. Return to the
   page and reopen the popup. Check sign-in also completes after switching
   apps mid-flow. Try denial, retry and cancellation.
4. Pick project A, then B on a different origin. Reload each and check its
   selection. Open the widget twice and check for a single instance. On a
   site with its own widget, test both destinations.
5. Capture a scrolled page with a password field. Verify the visible
   viewport, masking and absence of widget controls. Record whether
   `tabs.captureVisibleTab` succeeded on each device. If missing or denied,
   check that the bundled DOM renderer still offers markup. Cross-origin
   images and video may differ. Switch tabs during capture and check that
   the other tab never appears.
6. Draw and undo marks with the mouse on Mac and fingers on both mobile
   devices. Try portrait, landscape and iPad Split View. Send with text.
   Verify the annotated image, page URL, extension attribution, account
   and chosen project in the dashboard.
7. Record a short interaction, stop, send and play back the session.
   The widget uses DOM events via rrweb. Check microphone approval and
   refusal separately, audio playback when allowed, and reporting without
   audio when denied. Cancel a recording and check nothing was submitted.
8. On an HTTPS site, switch on **Auto-capture logs on this site**. Safari
   should ask for that site alone. Refuse it and check the message, then
   allow it. Cause an error on the page, then report: the error should be in
   the report. Switch it off, reload, cause another and report: it should
   not be. The switch should be missing on an address with a port.
9. On Mac and on an iPad with a keyboard, try Alt+Shift+B, S and R. Signed
   out, each should put a `!` on the toolbar button until the popup opens.
10. Sign out and verify the previous widget can no longer send. Sign in
   again, revoke the token from the dashboard and verify recovery.

## Release checklist for the Apple account owner

- [ ] Confirm company enrollment, seller, app record and identifiers.
  The generated defaults are `app.tellfix.safari` and its `.Extension`
  child. Keep the suffix for the Mac settings shortcut.
- [ ] Rebuild from the release commit with the default API and no extra
  hosts. Review the manifest, packager log and both embedded extensions.
  Use the generated Xcode project for the custom setup screen. The
  [App Store Connect packager](https://developer.apple.com/documentation/safariservices/packaging-and-distributing-safari-web-extensions-with-app-store-connect)
  can ingest the web assets alone and generates its own containing apps.
- [ ] Set team and signing for all four targets in Xcode. Apply the
  deployment targets above and the extension package version to each
  applicable target, then set matching, incremented build numbers.
  The local script passes those deployment targets and version on the
  command line. Review generated app icons and supply final store artwork,
  including an opaque iOS icon. Archive and validate both app schemes.
- [ ] Distribute through TestFlight first. Attach the manual test results
  and resolve device-specific failures before App Review.
- [ ] Prepare free Mac and iOS listings, subtitle, reviewer instructions,
  screenshots for all three devices, support URL and
  [privacy policy](https://tellfix.app/legal/privacy). Review disclosures
  for sign-in, identity, page URLs and content, screenshots, replay,
  diagnostics, request data and optional voice sent with reports.
- [ ] After both stores approve and the listings are live, verify the
  links, update tellfix.app/install/browser-extension and the dashboard
  instructions, move Safari from the public roadmap to the changelog and
  tick the Safari item in tracker #19.
