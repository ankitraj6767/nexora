import XCTest

final class FirstScreenSmoke: XCTestCase {
  override func setUpWithError() throws {
    continueAfterFailure = false
    executionTimeAllowance = 60
  }

  func testFirstScreen() {
    // Use the already installed artifact, not an application target in this test scheme.
    let app = XCUIApplication(bundleIdentifier: "com.nexora.nexoraMobile")
    app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
    app.launch()
    defer { app.terminate() }

    let create = app.buttons["Create an account"]
    let signIn = app.buttons["I already have an account"]
    XCTAssertTrue(create.waitForExistence(timeout: 20))
    XCTAssertTrue(create.isHittable)
    XCTAssertTrue(signIn.isHittable)
    signIn.tap()
    XCTAssertTrue(app.staticTexts["Sign in"].waitForExistence(timeout: 10))
    XCTAssertTrue(app.textFields.firstMatch.exists)
    XCTAssertTrue(app.secureTextFields.firstMatch.exists)
    // Do not enter text, open an external sign-in provider, or submit either form.
  }
}
