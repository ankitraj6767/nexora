import 'package:flutter/material.dart';

import 'src/app.dart';
import 'src/services/services.dart';

/// Entry point.
///
/// Builds the single [Services] container and hands it to the app. Everything else — the API client,
/// the session controller, the secure token store — hangs off that one object, constructed once here.
void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(NexoraApp(services: Services.create()));
}
