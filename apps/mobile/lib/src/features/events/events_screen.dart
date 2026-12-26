import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/event.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/states.dart';

/// Events: discover, yours, and invitations.
class EventsScreen extends StatelessWidget {
  const EventsScreen({super.key,this.initialTab=0});
  final int initialTab;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);

    return DefaultTabController(
      length: 3,
      initialIndex:initialTab,
      child: Scaffold(
        appBar: AppBar(
          title: Text(l10n.eventsTitle),
          actions: [
            IconButton(
              onPressed: () => context.push('/events/new'),
              icon: const Icon(Icons.add),
              tooltip: l10n.eventsCreate,
            ),
          ],
          bottom: TabBar(
            tabs: [
              Tab(text: l10n.eventListTabUpcoming),
              Tab(text: l10n.eventListTabYours),
              Tab(text: l10n.communitiesInvitations),
            ],
          ),
        ),
        body: TabBarView(
          children: [
            PagedListView<Event>(
              loader: (cursor) async {
                final page = await services.events.discover(cursor: cursor as String?);
                return PageResult(page.items, nextCursor: page.nextCursor);
              },
              emptyTitle: l10n.eventListEmptyTitle,
              emptyMessage: l10n.eventListEmptyBody,
              emptyIcon: Icons.event_outlined,
              itemBuilder: (context, event, index) => EventTile(event: event),
            ),
            PagedListView<Event>(
              loader: (cursor) async {
                final page = await services.events.mine(cursor: cursor as String?);
                return PageResult(page.items, nextCursor: page.nextCursor);
              },
              emptyTitle: l10n.eventListMineEmptyTitle,
              emptyMessage: l10n.eventListMineEmptyBody,
              emptyIcon: Icons.event_available_outlined,
              emptyAction: FilledButton(
                onPressed: () => context.push('/events/new'),
                child: Text(l10n.eventsCreate),
              ),
              itemBuilder: (context, event, index) => EventTile(event: event),
            ),
            _InvitationsTab(),
          ],
        ),
      ),
    );
  }
}

class _InvitationsTab extends StatefulWidget {
  @override
  State<_InvitationsTab> createState() => _InvitationsTabState();
}

class _InvitationsTabState extends State<_InvitationsTab> {
  List<Event> _events = const [];
  Object? _error;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final events = await NexoraScope.of(context).events.invitations();
      if (!mounted) return;
      setState(() {
        _events = events;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const LoadingState();
    if (_error != null) return ErrorStateView(error: _error!, onRetry: _load);
    if (_events.isEmpty) {
      final l10n = L10n.of(context);
      return EmptyStateView(
        title: l10n.eventListInvitesEmptyTitle,
        message: l10n.eventListInvitesEmptyBody,
        icon: Icons.mail_outline,
      );
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        children: [for (final event in _events) EventTile(event: event)],
      ),
    );
  }
}

/// One event in a list.
class EventTile extends StatelessWidget {
  const EventTile({super.key, required this.event});

  final Event event;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final locale = Localizations.localeOf(context).toLanguageTag();

    return ListTile(
      onTap: () => context.push('/e/${event.id}'),
      leading: Container(
        width: 48,
        height: 48,
        decoration: BoxDecoration(
          color: event.isCancelled ? colors.dangerSubtle : colors.accentSubtle,
          borderRadius: BorderRadius.circular(Radii.md),
        ),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Text(
              _monthShort(event.startsAt, locale),
              style: TextStyle(
                fontSize: 10,
                fontWeight: FontWeight.w700,
                color: event.isCancelled ? colors.danger : colors.accent,
              ),
            ),
            Text(
              '${event.startsAt.toLocal().day}',
              style: TextStyle(
                fontSize: 17,
                fontWeight: FontWeight.w700,
                height: 1.1,
                color: event.isCancelled ? colors.danger : colors.accentText,
              ),
            ),
          ],
        ),
      ),
      title: Row(
        children: [
          Flexible(
            child: Text(
              event.title,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontWeight: FontWeight.w600,
                fontSize: 14,
                decoration: event.isCancelled ? TextDecoration.lineThrough : null,
              ),
            ),
          ),
          if (event.viewerRsvp == 'GOING') ...[
            const SizedBox(width: Space.x6),
            Pill(
              label: l10n.eventsGoing,
              color: colors.success,
              background: colors.successSubtle,
            ),
          ],
        ],
      ),
      subtitle: Text(
        [
          if (event.isCancelled) l10n.eventsCancelled,
          _timeLabel(event.startsAt, locale),
          if (event.online)
            l10n.eventListOnline
          else if (event.locationName != null)
            event.locationName!,
          l10n.eventListGoingCount(compactCount(event.goingCount)),
        ].where((part) => part.isNotEmpty).join(' · '),
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(color: colors.textMuted, fontSize: 12),
      ),
    );
  }

  static String _monthShort(DateTime when, String locale) =>
      DateFormat.MMM(locale).format(when.toLocal()).toUpperCase();

  /// Rendered in the device's local time zone rather than the event's.
  ///
  /// Deliberate: "8pm" means "8pm where you are" to a reader, and the alternative — showing the host's
  /// zone — is the classic way somebody arrives an hour late. The detail screen names the zone.
  static String _timeLabel(DateTime when, String locale) =>
      DateFormat.yMMMd(locale).add_jm().format(when.toLocal());
}
