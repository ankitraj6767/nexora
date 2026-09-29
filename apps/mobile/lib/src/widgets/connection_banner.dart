import 'package:flutter/material.dart';

import '../core/realtime_client.dart';
import '../l10n/generated/app_localizations.dart';
import '../services/services.dart';
import '../services/session_controller.dart';
import 'states.dart';
import '../theme/brand.dart';

/// The one connection notice, placed above the app's navigator so every route shows it exactly once.
///
/// It used to live in the signed-in shell, which meant anything pushed over the tabs — a post, a
/// conversation, settings — lost it, and somebody composing in a conversation had no idea they were
/// offline. Placing it in `MaterialApp.builder` (see `NexoraApp`) covers every route without each screen
/// having to remember.
///
/// Signed-in only: the splash and the "can't reach" screen already say what the connection is doing, and
/// the sign-in forms report their own failures.
///
/// The child is always laid out in the same slot, and only the banner above it comes and goes, so the
/// navigator's state survives the banner appearing. The top safe-area inset is consumed by the banner
/// while it shows, so the route's app bar does not pad for a status bar that is no longer above it.
class ConnectionBannerHost extends StatelessWidget {
  const ConnectionBannerHost({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final services = NexoraScope.of(context);
    return ListenableBuilder(
      listenable: Listenable.merge([
        services.session,
        services.network,
        services.outbox,
        services.realtime.status,
      ]),
      builder: (context, _) {
        final banner = services.session.status == AuthStatus.signedIn
            ? ConnectionBanner.forState(context, services)
            : null;
        return Column(
          children: [
            if (banner != null)
              Material(
                color: Colors.transparent,
                child: SafeArea(bottom: false, child: banner),
              ),
            Expanded(
              child: MediaQuery.removePadding(
                context: context,
                removeTop: banner != null,
                child: child,
              ),
            ),
          ],
        );
      },
    );
  }
}

/// What the connection notice says, from the network status, the outbox and the socket.
class ConnectionBanner {
  const ConnectionBanner._();

  /// The banner for the current state, or null when there is nothing worth saying.
  static Widget? forState(BuildContext context, Services services) {
    final l10n = L10n.of(context);
    if (!services.network.isOnline) {
      final waiting = services.outbox.pendingCount;
      return NoticeBanner(
        key: const Key('connection-banner'),
        message: waiting > 0
            ? l10n.networkOfflineWithQueue(waiting)
            : services.network.deviceOffline
                ? l10n.stateOfflineBanner
                : l10n.networkServerUnreachable(Brand.name),
        icon: Icons.cloud_off_outlined,
        onAction: () {
          services.api.probe().ignore();
          services.outbox.drain();
          services.badges.refresh();
        },
        actionLabel: l10n.actionRetry,
      );
    }
    // Only `reconnecting` is worth a banner. `connecting` happens on every cold start and is over in a
    // moment; announcing it would flash a warning at every launch.
    if (services.realtime.status.value == RealtimeStatus.reconnecting) {
      return NoticeBanner(
        key: const Key('connection-banner'),
        message: l10n.stateReconnecting,
        icon: Icons.sync,
      );
    }
    return null;
  }
}
