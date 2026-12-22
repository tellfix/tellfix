// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "tellfix",
  platforms: [.iOS(.v15)],
  products: [.library(name: "tellfix", targets: ["tellfix"])],
  dependencies: [
    .package(name: "FlutterFramework", path: "../FlutterFramework"),
    .package(name: "TellfixSDK", path: "Native"),
  ],
  targets: [
    .target(name: "tellfix", dependencies: [
      .product(name: "FlutterFramework", package: "FlutterFramework"),
      .product(name: "TellfixNative", package: "TellfixSDK"),
    ])
  ]
)
