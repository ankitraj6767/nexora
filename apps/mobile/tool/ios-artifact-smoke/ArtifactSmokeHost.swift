import SwiftUI

// This app only gives Xcode a standard, separate UITest association.
// It is never used as the smoke witness and has no services or functionality.
@main
struct ArtifactSmokeHost: App {
  var body: some Scene {
    WindowGroup { Color.clear }
  }
}
