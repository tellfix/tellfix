#!/bin/sh
# Include the Swift package in the pub archive and share its sources with CocoaPods.
set -eu
cd "$(dirname "$0")/.."
native=ios/tellfix/Native
mkdir -p "$native/Sources"
rm -rf "$native/Sources/Tellfix"
cp -R ../ios/Sources/Tellfix "$native/Sources/"
cp ../ios/LICENSE "$native/"
cp tool/Native.swift "$native/Package.swift"

# Use the same local SDK on Android until the Maven artifact is released.
android=../android/tellfix-android
rm -rf android/sdk
cp -R "$android/src/main" android/sdk
rm android/sdk/kotlin/app/tellfix/TellfixTree.kt
cp "$android/consumer-rules.pro" android/sdk/
