import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/realtime_client.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../widgets/states.dart';

/// The signed-in shell: five destinations and a compose action.
///
/// Brief §41's recommended shape — Home, Discover, Create, Messages, Profile — with Notifications
/// promoted to its own destination because it is checked too often to bury, and Create kept as a
/// floating action rather than a tab, because it opens a modal composer rather than a place you navigate
/// to and stay.
///
/// The shell owns two things no single tab can:
///
///  - **The badges.** Unread counts for messages and activity are fetched here and refreshed on a socket
///    frame, so a message arriving while the user is on the feed updates the badge. A tab that fetched
///    its own count would only ever be right while it was on screen.
///  - **The connection notice.** One banner, above every tab, driven by the realtime status and the API
///    client's reachability signal.
class HomeShell extends StatefulWidget {
  const HomeShell({super.key, required this.navigationShell});

  final StatefulNavigationShell navigationShell;

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  StreamSubscription<RealtimeFrame>? _frames;
  Timer? _badgeTimer;

  int _unreadMessages = 0;
  int _unreadActivity = 0;
  bool _reachable = true;

  @override
  void initState() {
    super.initState();
    final services = NexoraScope.of(context);

    services.api.onReachabilityChanged = (reachable) {
      if (mounted) setState(() => _reachable = reachable);
    };

    // A frame that could change a badge refreshes it. Cheaper and more accurate than polling alone, and
    // polling stays as the fallback for anything that arrives while the socket is down.
    _frames = services.realtime.frames.listen((frame) {
      if (frame.type == 'MSG' || frame.type == 'NOTIFICATION') {
        _refreshBadges();
      }
    });

    _refreshBadges();
    _badgeTimer = Timer.periodic(const Duration(minutes: 2), (_) => _refreshBadges());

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

  Future<void> _refreshBadges() async {
    final services = NexoraScope.of(context);
    final messages = await services.messages.unreadCount();
    final activity = await services.notifications.unreadCount();
    if (!mounted) return;
    setState(() {
      _unreadMessages = messages;
      _unreadActivity = activity;
    });
  }

  void _goBranch(int index) {
    // initialLocation: true when re-tapping the current tab, which pops that branch back to its root —
    // the standard "tap the tab again to go back to the top" behaviour.
    widget.navigationShell.goBranch(
      index,
      initialLocation: index == widget.navigationShell.currentIndex,
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);

    return Scaffold(
      body: Column(
        children: [
          if (!_reachable)
            NoticeBanner(
              message: l10n.stateOfflineBanner,
              onAction: _refreshBadges,
              actionLabel: l10n.actionRetry,
            )
          else
            ValueListenableBuilder<RealtimeStatus>(
              valueListenable: services.realtime.status,
              builder: (context, status, _) {
                // Only `reconnecting` is worth a banner. `connecting` happens on every cold start and is
                // over in a moment; announcing it would flash a warning at every launch.
                if (status != RealtimeStatus.reconnecting) return const SizedBox.shrink();
                return NoticeBanner(
                  message: l10n.stateReconnecting,
                  icon: Icons.sync,
                );
              },
            ),
          Expanded(child: widget.navigationShell),
        ],
      ),
      floatingActionButton: FloatingActionButton(
        onPressed: () => context.push('/compose'),
        tooltip: l10n.navCreate,
        child: const Icon(Icons.add),
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: widget.navigationShell.currentIndex,
        onDestinationSelected: _goBranch,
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
          NavigationDestination(
            icon: _Badged(count: _unreadActivity, child: const Icon(Icons.notifications_none)),
            selectedIcon: _Badged(count: _unreadActivity, child: const Icon(Icons.notifications)),
            label: l10n.navActivity,
          ),
          NavigationDestination(
            icon: _Badged(count: _unreadMessages, child: const Icon(Icons.forum_outlined)),
            selectedIcon: _Badged(count: _unreadMessages, child: const Icon(Icons.forum)),
            label: l10n.navMessages,
          ),
          NavigationDestination(
            icon: const Icon(Icons.person_outline),
            selectedIcon: const Icon(Icons.person),
            label: l10n.navProfile,
          ),
        ],
      ),
    );
  }
}

/// An unread count over a navigation icon.
///
/// Caps at 99+ rather than rendering a four-digit number that overflows the dot, and announces the count
/// to a screen reader — a visual-only badge is invisible to exactly the people who most need to know
/// there is something waiting.
class _Badged extends StatelessWidget {
  const _Badged({required this.count, required this.child});

  final int count;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    if (count <= 0) return child;
    final colors = context.colors;
    final label = count > 99 ? '99+' : '$count';

    return Semantics(
      label: '$label unread',
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          child,
          Positioned(
            right: -6,
            top: -4,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
              constraints: const BoxConstraints(minWidth: 16),
              decoration: BoxDecoration(
                color: colors.danger,
                borderRadius: BorderRadius.circular(999),
                border: Border.all(color: colors.surface, width: 1.5),
              ),
              child: Text(
                label,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 10,
                  fontWeight: FontWeight.w700,
                  height: 1.2,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
