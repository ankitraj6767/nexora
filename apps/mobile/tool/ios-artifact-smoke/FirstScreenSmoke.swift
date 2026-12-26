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
    XCTAssertTrue(create.waitForExistence(timeout: 20), "NEXORA_IOS_WITNESS:welcome-create-exists")
    XCTAssertTrue(create.isHittable, "NEXORA_IOS_WITNESS:welcome-create-hittable")
    XCTAssertTrue(signIn.isHittable, "NEXORA_IOS_WITNESS:welcome-signin-hittable")
    signIn.tap()
    XCTAssertTrue(app.staticTexts["Sign in"].waitForExistence(timeout: 10), "NEXORA_IOS_WITNESS:signin-title-exists")
    let identifier = app.textFields.matching(NSPredicate(
      format: "label == %@ OR placeholderValue == %@", "Email or username", "Email or username"
    )).firstMatch
    let password = app.secureTextFields.matching(NSPredicate(
      format: "label == %@ OR placeholderValue == %@", "Password", "Password"
    )).firstMatch
    XCTAssertTrue(identifier.waitForExistence(timeout: 5), "NEXORA_IOS_WITNESS:signin-identifier-exists")
    XCTAssertTrue(password.exists, "NEXORA_IOS_WITNESS:signin-password-exists")
    // XCTest may represent an empty field as nil, an empty string, or its placeholder.
    // Never print actual field contents or enter credentials.
    XCTAssertTrue(isEmpty(identifier, placeholder: "Email or username"), "NEXORA_IOS_WITNESS:signin-identifier-empty")
    XCTAssertTrue(isEmpty(password, placeholder: "Password"), "NEXORA_IOS_WITNESS:signin-password-empty")
    // Do not enter text, open an external sign-in provider, or submit either form.
  }
}
