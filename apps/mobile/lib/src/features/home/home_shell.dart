import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/realtime_client.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../widgets/count_badge.dart';
import '../../widgets/states.dart';

/// Which shell branch each bottom-bar destination opens, in bar order.
///
/// Brief §41's shape exactly — Home, Discover, **Create**, Messages, Profile. Create is a destination in
/// the bar but *not* a branch: it opens the composer as a modal route over whatever tab the person was on,
/// because a composer is something you finish and leave, not a place with its own back stack. A Create
/// branch would keep a half-written post alive behind the tab bar and make "back" from the composer land
/// on a blank tab.
///
/// Notifications left the bar for Home's app-bar bell. `/activity` still exists as a full-screen route, so
/// a tapped push notification deep-links there exactly as before.
const List<int?> kShellDestinationBranches = [0, 1, null, 2, 3];

/// The bar index that shows a branch as selected — the inverse of [kShellDestinationBranches].
int destinationForBranch(int branch) => kShellDestinationBranches.indexOf(branch);

/// The signed-in shell: four tab branches and a Create destination.
///
/// The shell owns two things no single tab can:
///
///  - **When badges refresh.** Unread counts live in [Services.badges] so the Messages tab and Home's bell
///    show the same number; the shell refreshes them on a socket frame and on a slow poll, so a message
///    arriving while the user is on the feed updates the badge.
///  - **The connection notice.** One banner, above every tab, driven by [Services.network] — the device's
///    interfaces and the API's reachability together — and by the realtime status.
class HomeShell extends StatefulWidget {
  const HomeShell({super.key, required this.navigationShell});

  final StatefulNavigationShell navigationShell;

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  StreamSubscription<RealtimeFrame>? _frames;
  Timer? _badgeTimer;

  @override
  void initState() {
    super.initState();
    final services = NexoraScope.of(context);

    // A frame that could change a badge refreshes it. Cheaper and more accurate than polling alone, and
    // polling stays as the fallback for anything that arrives while the socket is down.
    _frames = services.realtime.frames.listen((frame) {
      if (frame.type == 'MSG' || frame.type == 'NOTIFICATION') services.badges.refresh();
    });

    services.badges.refresh();
    _badgeTimer = Timer.periodic(const Duration(minutes: 2), (_) => services.badges.refresh());

    services.analytics.record('app_opened');

    // Subscribing to one's own user channel is what delivers notification badges and any account-level
    // notice. Done here because the shell is the first signed-in surface and outlives every tab.
    final me = services.session.me;
    if (me != null) {
      services.realtime.subscribe(RealtimeClient.userChannel(me.userId));
    }
  }

  @override
  void dispose() {
    _frames?.cancel();
    _badgeTimer?.cancel();
    super.dispose();
  }

  void _onDestinationSelected(int index) {
    final branch = kShellDestinationBranches[index];
    if (branch == null) {
      // Create: intercepted rather than navigated to. Pushed on the root navigator (see the route's
      // parentNavigatorKey), so it covers the bar and returns to the tab the person left.
      context.push('/compose');
      return;
    }
    // initialLocation: true when re-tapping the current tab, which pops that branch back to its root —
    // the standard "tap the tab again to go back to the top" behaviour.
    widget.navigationShell.goBranch(
      branch,
      initialLocation: branch == widget.navigationShell.currentIndex,
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    final colors = context.colors;

    return Scaffold(
      body: Column(
        children: [
          ListenableBuilder(
            listenable: Listenable.merge([services.network, services.outbox]),
            builder: (context, _) {
              if (!services.network.isOnline) {
                final waiting = services.outbox.pendingCount;
                return NoticeBanner(
                  message: waiting > 0
                      ? l10n.networkOfflineWithQueue(waiting)
                      : services.network.deviceOffline
                          ? l10n.stateOfflineBanner
                          : l10n.networkServerUnreachable,
                  icon: Icons.cloud_off_outlined,
                  onAction: () {
                    services.api.probe().ignore();
                    services.outbox.drain();
                    services.badges.refresh();
                  },
                  actionLabel: l10n.actionRetry,
                );
              }
              return ValueListenableBuilder<RealtimeStatus>(
                valueListenable: services.realtime.status,
                builder: (context, status, _) {
                  // Only `reconnecting` is worth a banner. `connecting` happens on every cold start and
                  // is over in a moment; announcing it would flash a warning at every launch.
                  if (status != RealtimeStatus.reconnecting) return const SizedBox.shrink();
                  return NoticeBanner(message: l10n.stateReconnecting, icon: Icons.sync);
                },
              );
            },
          ),
          Expanded(child: widget.navigationShell),
        ],
      ),
      bottomNavigationBar: ListenableBuilder(
        listenable: services.badges,
        builder: (context, _) {
          final unreadMessages = services.badges.unreadMessages;
          return NavigationBar(
            selectedIndex: destinationForBranch(widget.navigationShell.currentIndex),
            onDestinationSelected: _onDestinationSelected,
            destinations: [
              NavigationDestination(
                icon: const Icon(Icons.home_outlined),
                selectedIcon: const Icon(Icons.home),
                label: l10n.navHome,
              ),
              NavigationDestination(
                icon: const Icon(Icons.explore_outlined),
                selectedIcon: const Icon(Icons.explore),
                label: l10n.navDiscover,
              ),
              // Tab-styled so it reads as a peer of the others, filled so it reads as the primary
              // action. Never shown as "selected": it is an action, and the composer covers the bar.
              NavigationDestination(
                icon: Semantics(
                  label: l10n.navCreateHint,
                  child: Container(
                    width: 40,
                    height: 32,
                    decoration: BoxDecoration(
                      color: colors.accent,
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: Icon(Icons.add, color: colors.textOnAccent),
                  ),
                ),
                label: l10n.navCreate,
                tooltip: l10n.navCreateHint,
              ),
              NavigationDestination(
                icon: CountBadge(count: unreadMessages, child: const Icon(Icons.forum_outlined)),
                selectedIcon: CountBadge(count: unreadMessages, child: const Icon(Icons.forum)),
                label: l10n.navMessages,
              ),
              NavigationDestination(
                icon: const Icon(Icons.person_outline),
                selectedIcon: const Icon(Icons.person),
                label: l10n.navProfile,
              ),
            ],
          );
        },
      ),
    );
  }
}

/// Home's notification bell, with the unread badge.
///
/// Lives in the feed's app bar rather than the tab bar (brief §41). Opens `/activity` as a pushed route and
/// refreshes the count on return, because opening the list is what marks things seen.
class NotificationBell extends StatelessWidget {
  const NotificationBell({super.key});

  @override
  Widget build(BuildContext context) {
    final services = NexoraScope.of(context);
    final l10n = L10n.of(context);
    return ListenableBuilder(
      listenable: services.badges,
      builder: (context, _) {
        final count = services.badges.unreadActivity;
        return IconButton(
          onPressed: () async {
            await context.push('/activity');
            services.badges.refresh();
          },
          tooltip: count > 0 ? l10n.notificationsBellUnread(count) : l10n.navActivity,
          icon: CountBadge(
            count: count,
            child: Icon(count > 0 ? Icons.notifications : Icons.notifications_none),
          ),
        );
      },
    );
  }
}
