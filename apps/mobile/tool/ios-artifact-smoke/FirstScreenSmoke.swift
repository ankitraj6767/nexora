import XCTest

final class FirstScreenSmoke: XCTestCase {
  override func setUpWithError() throws {
    continueAfterFailure = false
    executionTimeAllowance = 60
  }

  private func isEmpty(_ field: XCUIElement, placeholder: String) -> Bool {
    guard let value = field.value else { return true }
    guard let text = value as? String else { return false }
    return text.isEmpty || text == placeholder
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
    let identifier = app.textFields.matching(NSPredicate(
      format: "label == %@ OR placeholderValue == %@", "Email or username", "Email or username"
    )).firstMatch
    let password = app.secureTextFields.matching(NSPredicate(
      format: "label == %@ OR placeholderValue == %@", "Password", "Password"
    )).firstMatch
    XCTAssertTrue(identifier.waitForExistence(timeout: 5))
    XCTAssertTrue(password.exists)
    // XCTest may represent an empty field as nil, an empty string, or its placeholder.
    // Never print actual field contents or enter credentials.
    XCTAssertTrue(isEmpty(identifier, placeholder: "Email or username"))
    XCTAssertTrue(isEmpty(password, placeholder: "Password"))
    // Do not enter text, open an external sign-in provider, or submit either form.
  }
}
