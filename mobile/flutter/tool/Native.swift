// swift-tools-version: 6.0
import PackageDescription

// Give the embedded SDK a distinct module name. Tellfix and tellfix would
// otherwise overwrite each other's build products on case-insensitive volumes.
let package = Package(
  name: "TellfixNative",
  platforms: [.iOS(.v15)],
  products: [.library(name: "TellfixNative", targets: ["TellfixNative"])],
  targets: [
    .target(
      name: "TellfixNative", path: "Sources/Tellfix",
      resources: [.process("PrivacyInfo.xcprivacy")])
  ]
)
