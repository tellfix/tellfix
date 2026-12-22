import XCTest

@MainActor
final class FlowTests: XCTestCase {
  func testReplayRequiresStartAndStop() {
    let app = XCUIApplication()
    app.launch()
    let stop = app.buttons["Stop replay"]
    XCTAssertFalse(stop.exists)
    app.buttons["Report feedback"].tap()
    app.buttons["Start masked replay"].tap()
    XCTAssertTrue(stop.waitForExistence(timeout: 3))
    app.buttons["Switch screen"].tap()
    XCTAssertTrue(app.staticTexts["Cart"].waitForExistence(timeout: 3))
    stop.tap()
    XCTAssertTrue(
      app.staticTexts["Masked replay attached. Close to discard."].waitForExistence(timeout: 10))
    app.buttons["Close"].tap()
    XCTAssertFalse(stop.exists)
  }

  func testFloatingButtonAndScreenshot() {
    let app = XCUIApplication()
    app.launch()
    let button = app.buttons["Report feedback"]
    XCTAssertTrue(button.waitForExistence(timeout: 5))
    button.tap()
    app.buttons["Screenshot"].tap()
    let canvas = app.descendants(matching: .any)["TellfixCanvas"].firstMatch
    XCTAssertTrue(canvas.waitForExistence(timeout: 3))
    let start = canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.3))
    start.press(
      forDuration: 0.2,
      thenDragTo: canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5)))
    XCTAssertTrue(app.buttons["Undo"].isEnabled)
    app.buttons["Continue"].tap()
    let mic = app.buttons["Record voice note (up to 2 min)"]
    XCTAssertEqual(
      mic.exists, Bundle(for: Self.self).bundleIdentifier?.hasSuffix("SwiftUIFlowTests") == true)
    app.buttons["Send report"].tap()
    XCTAssertTrue(app.staticTexts["Thanks for your feedback!"].waitForExistence(timeout: 5))
    app.buttons["Done"].tap()
    XCTAssertTrue(button.waitForExistence(timeout: 3))
  }

  func testShakeResponderAndDirectOpen() {
    let app = XCUIApplication()
    app.launchEnvironment = ["TRIGGER": "shake"]
    app.launch()
    XCTAssertFalse(app.buttons["Report feedback"].exists)
    app.buttons["Test shake"].tap()
    XCTAssertTrue(app.buttons["Screenshot"].waitForExistence(timeout: 3))
    app.buttons["Close"].tap()
    app.buttons["Report a bug"].tap()
    XCTAssertTrue(app.buttons["Continue"].waitForExistence(timeout: 3))
  }

  func testManualFeature() {
    let app = XCUIApplication()
    app.launchEnvironment = ["TRIGGER": "manual"]
    app.launch()
    app.buttons["Send feedback"].tap()
    app.buttons["Suggest a feature"].tap()
    XCTAssertFalse(app.buttons["Send idea"].isEnabled)
    app.pickerWheels.firstMatch.adjust(toPickerWheelValue: "Important")
    let editor = app.textViews.firstMatch
    editor.tap()
    editor.typeText("Export receipts")
    app.buttons["Hide keyboard"].tap()
    app.buttons["Send idea"].tap()
    XCTAssertTrue(app.staticTexts["Thanks for your feedback!"].waitForExistence(timeout: 5))
  }
}
