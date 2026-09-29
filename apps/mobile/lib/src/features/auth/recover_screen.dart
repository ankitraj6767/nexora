import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';

/// The landing for the contact-change alert's "Secure my account" link (`AuthMailer` → `/recover`).
///
/// Mirrors the web's static `/recover`. That mail goes to the address being moved *away from*, so the
/// reader may be the rightful owner of an account somebody else is taking over. There is no recovery
/// endpoint or token to redeem: the one action that works without a session is a password reset to the
/// old address, which the change record still honours, and a reset ends every session — the intruder's
/// included. So this says that plainly and points at it, and, for somebody still signed in on a device they
/// trust, at their devices.
///
/// Reachable signed in or out, like an invite link.
class RecoverScreen extends StatelessWidget {
  const RecoverScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final signedIn = NexoraScope.of(context).session.status == AuthStatus.signedIn;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.recoverTitle)),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(Space.x24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Icon(Icons.shield_outlined, size: 48, color: colors.accent),
                  const SizedBox(height: Space.x16),
                  Semantics(
                    header: true,
                    child: Text(
                      l10n.recoverHeading,
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.titleLarge,
                    ),
                  ),
                  const SizedBox(height: Space.x12),
                  Text(
                    l10n.recoverBody,
                    textAlign: TextAlign.center,
                    style: TextStyle(color: colors.textMuted, height: 1.45),
                  ),
                  const SizedBox(height: Space.x24),
                  // Signed out: the reset. Signed in (the router keeps a session away from the reset
                  // forms), the same outcome is a password change on Security, and the devices list.
                  if (!signedIn)
                    FilledButton(
                      key: const Key('recover-reset'),
                      onPressed: () => context.push('/forgot-password'),
                      child: Text(l10n.recoverResetPassword),
                    )
                  else ...[
                    Text(
                      l10n.recoverDevicesBody,
                      textAlign: TextAlign.center,
                      style: TextStyle(color: colors.textMuted, fontSize: 13),
                    ),
                    const SizedBox(height: Space.x12),
                    FilledButton(
                      key: const Key('recover-security'),
                      onPressed: () => context.push('/settings/security'),
                      child: Text(l10n.recoverChangePassword),
                    ),
                    TextButton(
                      key: const Key('recover-devices'),
                      onPressed: () => context.push('/settings/sessions'),
                      style: TextButton.styleFrom(minimumSize: const Size.fromHeight(kTapTarget)),
                      child: Text(l10n.recoverReviewDevices),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
