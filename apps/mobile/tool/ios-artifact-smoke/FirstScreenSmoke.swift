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
    let createExists = create.waitForExistence(timeout: 20)
    var createWitness = "NEXORA_IOS_WITNESS:welcome-create-exists"
    if !createExists {
      // Failure classification only. Never read values, dump the accessibility
      // tree, take screenshots, or relax the exact button witness.
      let foreground = app.state == .runningForeground
      let createLabel = foreground && app.descendants(matching: .any).matching(NSPredicate(
        format: "label == %@", "Create an account"
      )).firstMatch.exists
      let signInButton = foreground && signIn.exists
      let welcomeTagline = foreground && app.staticTexts["People, communities and conversations."].exists
      let progress = foreground && app.progressIndicators.firstMatch.exists
      let unreachable = foreground && app.staticTexts[
        "You’re still signed in. We just couldn’t check your session — usually that means no connection."
      ].exists
      // Exact known labels only; these booleans describe candidates, not a causal
      // attribution. The app's unlabeled indeterminate spinner may not be exposed
      // as an XCUI progress indicator, and brand text alone is not a splash proof.
      func hasKnownLabel(_ labels: [String]) -> Bool {
        foreground && app.descendants(matching: .any).matching(NSPredicate(
          format: "label IN %@", argumentArray: [labels]
        )).firstMatch.exists
      }
      let storageTitle = hasKnownLabel([
        "Secure storage unavailable", "सुरक्षित स्टोरेज उपलब्ध नहीं है", "التخزين الآمن غير متاح"
      ])
      // The app exposes only one of these fixed identifiers on the known unavailable
      // title. Missing or unrecognized identifiers remain unknown; never read error data.
      func hasStorageKind(_ identifier: String) -> Bool {
        storageTitle && app.descendants(matching: .any).matching(NSPredicate(
          format: "identifier == %@", identifier
        )).firstMatch.exists
      }
      let storagePlugin = hasStorageKind("nexora-storage-plugin-unavailable")
      let storageEntitlement = hasStorageKind("nexora-storage-entitlement")
      let storageInteraction = hasStorageKind("nexora-storage-interaction-unavailable")
      let storageOther = hasStorageKind("nexora-storage-other")
      let updateTitle = hasKnownLabel([
        "Update Nexora", "Nexora अपडेट करें", "تحديث Nexora", "حدِّث Nexora"
      ])
      let brandLabel = hasKnownLabel(["Nexora"])
      let localizedWelcome = hasKnownLabel([
        "खाता बनाएँ", "मेरे पास पहले से खाता है", "लोग, समुदाय और बातचीत।",
        "إنشاء حساب", "لدي حساب بالفعل", "أشخاص ومجتمعات ومحادثات."
      ])
      func bit(_ value: Bool) -> Int { value ? 1 : 0 }
      createWitness += " NEXORA_IOS_DIAGNOSTIC:foreground=\(bit(foreground))" +
        " create-label=\(bit(createLabel)) signin-button=\(bit(signInButton))" +
        " welcome-tagline=\(bit(welcomeTagline)) progress=\(bit(progress))" +
        " unreachable=\(bit(unreachable)) storage-title=\(bit(storageTitle))" +
        " update-title=\(bit(updateTitle)) brand-label=\(bit(brandLabel))" +
        " localized-welcome=\(bit(localizedWelcome))" +
        " storage-plugin=\(bit(storagePlugin)) storage-entitlement=\(bit(storageEntitlement))" +
        " storage-interaction=\(bit(storageInteraction)) storage-other=\(bit(storageOther))"
    }
    XCTAssertTrue(createExists, createWitness)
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
    // Flutter's unfocused UITextInput surrogate can expose an obscured
    // password as an ordinary text field. Focus only the exact, unique,
    // hittable field, without entering text; the secure-field witness below
    // remains mandatory.
    if !password.exists {
      let ordinary = app.textFields.matching(NSPredicate(
        format: "label == %@ OR placeholderValue == %@", "Password", "Password"
      ))
      if ordinary.count == 1 && ordinary.firstMatch.isHittable {
        ordinary.firstMatch.tap()
      }
    }
    XCTAssertTrue(password.exists, "NEXORA_IOS_WITNESS:signin-password-exists")
    // XCTest may represent an empty field as nil, an empty string, or its placeholder.
    // Never print actual field contents or enter credentials.
    XCTAssertTrue(isEmpty(identifier, placeholder: "Email or username"), "NEXORA_IOS_WITNESS:signin-identifier-empty")
    XCTAssertTrue(isEmpty(password, placeholder: "Password"), "NEXORA_IOS_WITNESS:signin-password-empty")
    // Do not enter text, open an external sign-in provider, or submit either form.
  }
}
