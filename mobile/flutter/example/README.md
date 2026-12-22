# Local Tellfix demo

From mobile/flutter, run `sh tool/prepare.sh` and `flutter pub get`.
Start the shared loopback receiver with Node 24 in a separate terminal
from that directory.

```sh
node ../react-native/example/receiver.mjs
```

In the example directory run `flutter test`, then `flutter run` on an iOS
simulator or Android emulator. For Android, forward the receiver port with
`adb reverse tcp:18787 tcp:18787` first. Use fake data only. The debug app
sends reports to 127.0.0.1 and the receiver prints metadata and discards files.

Open Checkout, enter a demo name, dismiss the keyboard and tap Report a bug.
Check the field is covered, mark a region, optionally record a voice note and
send. Look for Checkout, demo, Plan, the checkout log and tellfix-flutter in
the terminal. Try the floating button and the feature flow too.

Run `flutter test integration_test -d DEVICE_ID` for the consent round trip
and Android platform view check. The latter compares the PNG against an
embedded green Android view using hybrid composition.
