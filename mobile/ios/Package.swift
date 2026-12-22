// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "Tellfix",
  platforms: [.iOS(.v15), .macOS(.v13)],
  products: [.library(name: "Tellfix", targets: ["Tellfix"])],
  targets: [
    .target(name: "Tellfix", resources: [.process("PrivacyInfo.xcprivacy")]),
    .testTarget(
      name: "TellfixTests", dependencies: ["Tellfix"], resources: [.copy("mobile-report.json")]),
  ],
  swiftLanguageModes: [.v6]
)
