import 'package:flutter/material.dart';

import '../l10n/generated/app_localizations.dart';
import '../services/services.dart';
import '../services/session_controller.dart';
import '../theme/brand.dart';
import '../theme/theme.dart';
import '../theme/tokens.dart';

/// Shown only while a persisted session is being validated at startup.
class SplashScreen extends StatelessWidget {
  const SplashScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Scaffold(
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              Brand.name,
              style: Theme.of(context).textTheme.headlineMedium?.copyWith(
                fontWeight: FontWeight.w700,
                color: colors.accent,
              ),
            ),
            const SizedBox(height: Space.x24),
            const CircularProgressIndicator(),
          ],
        ),
      ),
    );
  }
}

/// Shown when a held session could not be validated because the server was unreachable **and** there was
/// no cached profile to open the app with.
///
/// This screen is the visible half of the fix for a real defect: launching without connectivity used to
/// clear the tokens and sign the user out, unrecoverably — reconnecting did not bring the session back,
/// the password had to be typed again. The session is intact here; only the *check* failed. So the offer
/// is "try again", and signing out is available but deliberately not the default.
class UnreachableScreen extends StatefulWidget {
  const UnreachableScreen({super.key});

  @override
  State<UnreachableScreen> createState() => _UnreachableScreenState();
}

class _UnreachableScreenState extends State<UnreachableScreen> {
  bool _retrying = false;

  Future<void> _retry() async {
    setState(() => _retrying = true);
    await NexoraScope.of(context).session.retryValidation();
    if (mounted) setState(() => _retrying = false);
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(Space.x32),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  Icons.wifi_off_outlined,
                  size: 44,
                  color: colors.textSubtle,
                ),
                const SizedBox(height: Space.x20),
                Text(
                  l10n.splashUnreachableTitle(Brand.name),
                  style: Theme.of(context).textTheme.titleLarge,
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: Space.x8),
                Text(
                  l10n.splashUnreachableBody,
                  textAlign: TextAlign.center,
                  style: TextStyle(color: colors.textMuted, height: 1.45),
                ),
                const SizedBox(height: Space.x24),
                SizedBox(
                  width: double.infinity,
                  child: FilledButton(
                    onPressed: _retrying ? null : _retry,
                    child: _retrying
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: Colors.white,
                            ),
                          )
                        : Text(l10n.actionRetry),
                  ),
                ),
                const SizedBox(height: Space.x8),
                TextButton(
                  onPressed: _retrying
                      ? null
                      : () => NexoraScope.of(context).session.signOut(),
                  child: Text(l10n.splashSignOutInstead),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Secure storage has not answered: expose neither sign-in nor private data.
class StorageUnavailableScreen extends StatefulWidget {
  const StorageUnavailableScreen({super.key});

  @override
  State<StorageUnavailableScreen> createState() =>
      _StorageUnavailableScreenState();
}

class _StorageUnavailableScreenState extends State<StorageUnavailableScreen> {
  bool _retrying = false;

  Future<void> _retry() async {
    setState(() => _retrying = true);
    try {
      await NexoraScope.of(context).session.retryValidation();
    } finally {
      if (mounted) setState(() => _retrying = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(Space.x32),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  Icons.lock_outline,
                  size: 44,
                  color: context.colors.textSubtle,
                ),
                const SizedBox(height: Space.x20),
                Semantics(
                  identifier:
                      (NexoraScope.of(context).session.storageFailure ??
                              StorageFailure.other)
                          .semanticsIdentifier,
                  child: Text(
                    l10n.splashStorageUnavailableTitle,
                    style: Theme.of(context).textTheme.titleLarge,
                    textAlign: TextAlign.center,
                  ),
                ),
                const SizedBox(height: Space.x8),
                Text(
                  l10n.splashStorageUnavailableBody,
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: Space.x24),
                FilledButton(
                  onPressed: _retrying ? null : _retry,
                  child: Text(l10n.actionRetry),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// The router's fallback. Reachable from a malformed deep link, so it says what failed rather than
/// showing a blank page.
class RouteNotFoundScreen extends StatelessWidget {
  const RouteNotFoundScreen({super.key, required this.location});

  final String location;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.splashNotFoundTitle)),
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(Space.x32),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.explore_off_outlined,
                size: 40,
                color: colors.textSubtle,
              ),
              const SizedBox(height: Space.x16),
              Text(
                l10n.splashNotFoundBody,
                style: Theme.of(context).textTheme.titleMedium,
              ),
              const SizedBox(height: Space.x8),
              Text(
                location,
                textAlign: TextAlign.center,
                style: TextStyle(color: colors.textSubtle, fontSize: 12),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// A blocking screen for a build the server refuses (`426 Upgrade Required`).
///
/// Blocking rather than dismissible because every request will get the same answer — a dismissible
/// warning would put the user back into an app that cannot load anything, which reads as "the app is
/// broken" rather than "the app needs updating". There is no in-app updater, so this states what to do
/// rather than offering a button that cannot deliver.
class UpdateRequiredScreen extends StatelessWidget {
  const UpdateRequiredScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(Space.x32),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.system_update, size: 44, color: colors.accent),
                const SizedBox(height: Space.x20),
                Text(
                  l10n.splashUpdateTitle(Brand.name),
                  style: Theme.of(context).textTheme.titleLarge,
                ),
                const SizedBox(height: Space.x8),
                Text(
                  l10n.splashUpdateBody(Brand.name),
                  textAlign: TextAlign.center,
                  style: TextStyle(color: colors.textMuted, height: 1.45),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
