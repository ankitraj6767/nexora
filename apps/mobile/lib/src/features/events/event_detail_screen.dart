import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/event.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// An event, with RSVP.
///
/// The joining link is rendered **from the server's response only**. The server withholds `onlineUrl` from
/// anybody who has not answered `GOING`, so an RSVP change reloads the event rather than flipping local
/// state — a client that kept a link it had already received would leak it after the RSVP was withdrawn.
class EventDetailScreen extends StatefulWidget {
  const EventDetailScreen({super.key, required this.eventId});

  final String eventId;

  @override
  State<EventDetailScreen> createState() => _EventDetailScreenState();
}

class _EventDetailScreenState extends State<EventDetailScreen> {
  Event? _event;
  List<EventAttendee> _attendees = const [];
  Object? _error;
  bool _loading = true;
  bool _busy = false;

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
    final services = NexoraScope.of(context);
    try {
      final event = await services.events.byId(widget.eventId);
      final attendees =
          await services.events.attendees(widget.eventId).catchError((_) => <EventAttendee>[]);
      if (!mounted) return;
      setState(() {
        _event = event;
        _attendees = attendees;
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

  Future<void> _rsvp(String response) async {
    setState(() => _busy = true);
    try {
      // The reloaded event replaces local state wholesale, which is what makes the joining link appear and
      // disappear correctly.
      final event = await NexoraScope.of(context).events.rsvp(widget.eventId, response);
      if (!mounted) return;
      setState(() {
        _event = event;
        _busy = false;
      });
      final attendees = await NexoraScope.of(context)
          .events
          .attendees(widget.eventId)
          .catchError((_) => _attendees);
      if (mounted) setState(() => _attendees = attendees);
    } catch (error) {
      if (!mounted) return;
      setState(() => _busy = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _cancel() async {
    final ok = await confirmDestructive(
      context,
      title: 'Cancel this event?',
      message: 'Everybody who answered will see it as cancelled. This cannot be undone.',
      confirmLabel: 'Cancel event',
    );
    if (!ok || !mounted) return;
    setState(() => _busy = true);
    try {
      await NexoraScope.of(context).events.cancel(widget.eventId);
      await _load();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final event = _event;

    return Scaffold(
      appBar: AppBar(
        title: Text(event?.title ?? l10n.eventsTitle),
        actions: [
          if (event != null && event.canManage && !event.isCancelled)
            IconButton(
              onPressed: _busy ? null : _cancel,
              icon: const Icon(Icons.event_busy_outlined),
              tooltip: 'Cancel event',
            ),
        ],
      ),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : event == null
                  ? const EmptyStateView(
                      title: 'Event unavailable',
                      message: 'It may have been removed, or you may not have access to it.',
                      icon: Icons.event_busy_outlined,
                    )
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(
                        padding: const EdgeInsets.all(Space.x16),
                        children: [
                          if (event.isCancelled)
                            NoticeBanner(
                              message: event.cancelReason == null
                                  ? 'This event was cancelled.'
                                  : 'Cancelled: ${event.cancelReason}',
                              icon: Icons.event_busy_outlined,
                              tone: NoticeTone.danger,
                            ),
                          Text(
                            event.title,
                            style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700, height: 1.25),
                          ),
                          const SizedBox(height: Space.x12),
                          _InfoRow(
                            icon: Icons.schedule,
                            title: _dateRange(event),
                            subtitle: event.timezone == null
                                ? 'Shown in your local time'
                                : 'Shown in your local time · host time zone ${event.timezone}',
                          ),
                          if (event.online)
                            _InfoRow(
                              icon: Icons.videocam_outlined,
                              title: 'Online event',
                              subtitle: event.hasJoinLink ? null : l10n.eventsJoinLinkGated,
                            )
                          else if (event.locationName != null)
                            _InfoRow(
                              icon: Icons.place_outlined,
                              title: event.locationName!,
                              subtitle: event.locationLat == null
                                  ? null
                                  // Rounded server-side to about 110 m, and the UI says so rather than
                                  // implying a precise pin.
                                  : 'Approximate location',
                            ),
                          _InfoRow(
                            icon: Icons.people_outline,
                            title: '${compactCount(event.goingCount)} going · '
                                '${compactCount(event.interestedCount)} interested',
                          ),
                          if (event.hasJoinLink) ...[
                            const SizedBox(height: Space.x8),
                            Container(
                              padding: const EdgeInsets.all(Space.x12),
                              decoration: BoxDecoration(
                                color: colors.successSubtle,
                                borderRadius: BorderRadius.circular(Radii.md),
                              ),
                              child: Row(
                                children: [
                                  Icon(Icons.link, size: 16, color: colors.success),
                                  const SizedBox(width: Space.x8),
                                  Expanded(
                                    child: Text(
                                      event.onlineUrl!,
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(fontSize: 12, color: colors.success),
                                    ),
                                  ),
                                  IconButton(
                                    onPressed: () async {
                                      await Clipboard.setData(
                                          ClipboardData(text: event.onlineUrl!));
                                      if (context.mounted) {
                                        showMessage(context, 'Joining link copied');
                                      }
                                    },
                                    icon: const Icon(Icons.copy, size: 16),
                                    tooltip: 'Copy link',
                                  ),
                                ],
                              ),
                            ),
                          ],
                          const SizedBox(height: Space.x16),
                          Row(
                            children: [
                              GestureDetector(
                                onTap: () =>
                                    context.push('/u/${event.hostHandle ?? event.hostId}'),
                                child: Avatar(
                                    label: event.hostTitle, seed: event.hostId, size: 32),
                              ),
                              const SizedBox(width: Space.x8),
                              Expanded(
                                child: Text(
                                  'Hosted by ${event.hostTitle}',
                                  style: TextStyle(color: colors.textMuted, fontSize: 13),
                                ),
                              ),
                            ],
                          ),
                          if (event.description != null && event.description!.isNotEmpty) ...[
                            const SizedBox(height: Space.x16),
                            Text(event.description!,
                                style: const TextStyle(fontSize: 14, height: 1.5)),
                          ],
                          const SizedBox(height: Space.x24),
                          if (!event.isCancelled && !event.hasEnded)
                            Row(
                              children: [
                                for (final option in const [
                                  ('GOING', 'Going'),
                                  ('INTERESTED', 'Interested'),
                                  ('NOT_GOING', 'Can\u2019t go'),
                                ])
                                  Expanded(
                                    child: Padding(
                                      padding: const EdgeInsets.only(right: Space.x6),
                                      child: event.viewerRsvp == option.$1
                                          ? FilledButton(
                                              onPressed: _busy ? null : () => _rsvp(option.$1),
                                              style: FilledButton.styleFrom(
                                                textStyle: const TextStyle(fontSize: 13),
                                              ),
                                              child: Text(option.$2),
                                            )
                                          : OutlinedButton(
                                              onPressed: _busy ? null : () => _rsvp(option.$1),
                                              style: OutlinedButton.styleFrom(
                                                textStyle: const TextStyle(fontSize: 13),
                                              ),
                                              child: Text(option.$2),
                                            ),
                                    ),
                                  ),
                              ],
                            ),
                          if (_attendees.isNotEmpty) ...[
                            const SizedBox(height: Space.x24),
                            Text(
                              l10n.eventsAttendees,
                              style: TextStyle(
                                color: colors.textSubtle,
                                fontSize: 11,
                                fontWeight: FontWeight.w600,
                                letterSpacing: 0.6,
                              ),
                            ),
                            const SizedBox(height: Space.x8),
                            for (final attendee in _attendees.take(20))
                              ListTile(
                                contentPadding: EdgeInsets.zero,
                                dense: true,
                                onTap: () =>
                                    context.push('/u/${attendee.handle ?? attendee.userId}'),
                                leading:
                                    Avatar(label: attendee.title, seed: attendee.userId, size: 32),
                                title: Text(attendee.title, style: const TextStyle(fontSize: 14)),
                                trailing: Text(
                                  switch (attendee.rsvp) {
                                    'GOING' => 'Going',
                                    'INTERESTED' => 'Interested',
                                    _ => 'Can\u2019t go',
                                  },
                                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                                ),
                              ),
                          ],
                          const SizedBox(height: Space.x32),
                        ],
                      ),
                    ),
    );
  }

  static String _dateRange(Event event) {
    final start = event.startsAt.toLocal();
    final end = event.endsAt?.toLocal();
    final startLabel = '${shortDate(start)}, ${_time(start)}';
    if (end == null) return startLabel;
    final sameDay = start.year == end.year && start.month == end.month && start.day == end.day;
    return sameDay
        ? '$startLabel – ${_time(end)}'
        : '$startLabel – ${shortDate(end)}, ${_time(end)}';
  }

  static String _time(DateTime when) {
    final hour = when.hour % 12 == 0 ? 12 : when.hour % 12;
    final minute = when.minute.toString().padLeft(2, '0');
    return '$hour:$minute${when.hour < 12 ? 'am' : 'pm'}';
  }
}

class _InfoRow extends StatelessWidget {
  const _InfoRow({required this.icon, required this.title, this.subtitle});

  final IconData icon;
  final String title;
  final String? subtitle;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Padding(
      padding: const EdgeInsets.only(bottom: Space.x12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 18, color: colors.textMuted),
          const SizedBox(width: Space.x12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w500)),
                if (subtitle != null)
                  Text(
                    subtitle!,
                    style: TextStyle(color: colors.textSubtle, fontSize: 12, height: 1.35),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
