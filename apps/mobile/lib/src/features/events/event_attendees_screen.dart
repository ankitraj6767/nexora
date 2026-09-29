import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/cursor_page.dart';
import '../../models/event.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// The full attendee roster of an event: filterable by answer, paged by cursor. Host and co-hosts only.
///
/// `GET /events/{id}/attendees` is 404 to anybody else who can see the event, so a non-manager who reaches this
/// screen by a stale link sees the ordinary error state rather than an empty list that implies nobody answered.
/// A filter change starts from the top, because the server binds each cursor to the filter it was issued for.
class EventAttendeesScreen extends StatefulWidget {
  const EventAttendeesScreen({super.key, required this.eventId});

  final String eventId;

  @override
  State<EventAttendeesScreen> createState() => _EventAttendeesScreenState();
}

class _EventAttendeesScreenState extends State<EventAttendeesScreen> {
  /// Null for everyone.
  String? _status;
  CursorPage<EventAttendee>? _page;
  Object? _error;
  bool _loading = true;
  bool _loadingMore = false;
  int _generation = 0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  Future<void> _load() async {
    final generation = ++_generation;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final page = await NexoraScope.of(context).events.roster(widget.eventId, status: _status);
      if (!mounted || generation != _generation) return;
      setState(() {
        _page = page;
        _loading = false;
      });
    } catch (error) {
      if (!mounted || generation != _generation) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _loadMore() async {
    final page = _page;
    if (page == null || !page.hasMore || _loadingMore) return;
    final generation = _generation;
    setState(() => _loadingMore = true);
    try {
      final next = await NexoraScope.of(context)
          .events
          .roster(widget.eventId, status: _status, cursor: page.nextCursor);
      if (!mounted || generation != _generation) return;
      setState(() {
        _page = page.merge(next);
        _loadingMore = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _loadingMore = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  void _filter(String? status) {
    if (status == _status) return;
    setState(() {
      _status = status;
      _page = null;
    });
    _load();
  }

  String _answer(L10n l10n, String rsvp) => switch (rsvp) {
        'GOING' => l10n.eventsGoing,
        'INTERESTED' => l10n.eventsInterested,
        _ => l10n.eventsNotGoing,
      };

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final page = _page;

    final filters = <(String?, String)>[
      (null, l10n.eventAttendeesEveryone),
      ('GOING', l10n.eventsGoing),
      ('INTERESTED', l10n.eventsInterested),
      ('NOT_GOING', l10n.eventsNotGoing),
    ];

    Widget body;
    if (_loading) {
      body = const LoadingState();
    } else if (_error != null) {
      body = ErrorStateView(error: _error!, onRetry: _load);
    } else if (page == null || page.isEmpty) {
      body = EmptyStateView(
        title: l10n.eventAttendeesEmptyTitle,
        message: l10n.eventAttendeesEmptyBody,
        icon: Icons.groups_outlined,
      );
    } else {
      body = RefreshIndicator(
        onRefresh: _load,
        child: NotificationListener<ScrollNotification>(
          onNotification: (notification) {
            if (notification.metrics.extentAfter < 400) _loadMore();
            return false;
          },
          child: ListView.separated(
            itemCount: page.items.length + (page.hasMore ? 1 : 0),
            separatorBuilder: (_, _) => Divider(height: 1, color: colors.border),
            itemBuilder: (context, index) {
              if (index >= page.items.length) {
                return const Padding(
                  padding: EdgeInsets.all(Space.x16),
                  child: Center(
                    child: SizedBox(
                        width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)),
                  ),
                );
              }
              final attendee = page.items[index];
              return ListTile(
                onTap: attendee.handle == null ? null : () => context.push('/u/${attendee.handle}'),
                leading: Avatar(label: attendee.title, seed: attendee.userId),
                title: Text(attendee.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                subtitle: Text(
                  [
                    if (attendee.handle != null) '@${attendee.handle}',
                    if (attendee.respondedAt != null) relativeTimeOf(context, attendee.respondedAt),
                    if (attendee.invited) l10n.eventAttendeesInvited,
                  ].join(' · '),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                ),
                trailing: Text(_answer(l10n, attendee.rsvp),
                    style: TextStyle(color: colors.textMuted, fontSize: 12)),
              );
            },
          ),
        ),
      );
    }

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.eventAttendeesTitle),
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(52),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x8),
            child: Row(
              children: [
                for (final filter in filters) ...[
                  ChoiceChip(
                    label: Text(filter.$2),
                    selected: _status == filter.$1,
                    onSelected: (_) => _filter(filter.$1),
                  ),
                  const SizedBox(width: Space.x8),
                ],
              ],
            ),
          ),
        ),
      ),
      body: body,
    );
  }
}
