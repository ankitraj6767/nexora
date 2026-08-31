import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import 'appearance_screen.dart';

/// Text size and motion, on their own screen.
///
/// A thin wrapper over [AccessibilityScreenBody], which lives beside the appearance controls because they
/// share the same store and the same listener. Split into two routes because accessibility is a
/// destination people look for by name, and burying it under "Appearance" makes it findable only by
/// accident.
class AccessibilityScreen extends StatelessWidget {
  const AccessibilityScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(L10n.of(context).settingsAccessibility)),
      body: const AccessibilityScreenBody(),
    );
  }
}
