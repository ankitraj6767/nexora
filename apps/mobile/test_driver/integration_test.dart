import 'package:integration_test/integration_test_driver.dart';

/// `flutter drive` entry point for the integration tests. Writes each test's `reportData` (the feed scroll's
/// frame summary among them) to `build/integration_response_data.json`.
Future<void> main() => integrationDriver();
