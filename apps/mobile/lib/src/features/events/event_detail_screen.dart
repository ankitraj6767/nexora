import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/event.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import 'event_discussion_section.dart';

/// An event, with RSVP.
///
/// The joining link is rendered **from the server's response only**. The server withholds `onlineUrl` from
/// anybody who has not answered `GOING`, so an RSVP change reloads the event rather than flipping local
/// state — a client that kept a link it had already received would leak it after the RSVP was withdrawn.
class EventDetailScreen extends StatefulWidget {
  const EventDetailScreen({super.key, required this.eventId, this.focusDiscussion = false});

  final String eventId;

  /// Scroll to the discussion once the event has loaded — an `EVENT_DISCUSSION` notification opens
  /// `/e/{id}?focus=discussion`, because the entry it is about is there rather than at the top.
  final bool focusDiscussion;

  @override
  State<EventDetailScreen> createState() => _EventDetailScreenState();
}

class _EventDetailScreenState extends State<EventDetailScreen> {
  Event? _event;
  List<EventAttendee> _attendees = const [];
  Object? _error;
  bool _loading = true;
  bool _busy = false;
  final _scroll = ScrollController();
  final _discussionKey = GlobalKey();
  bool _discussionRevealed = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  /// Brings the discussion section into view, once. The list builds lazily, so the section may not exist until
  /// the list has been scrolled towards it: step down a screen at a time until it does, then align it.
  Future<void> _revealDiscussion() async {
    if (!widget.focusDiscussion || _discussionRevealed) return;
    _discussionRevealed = true;
    for (var step = 0; step < 30 && mounted; step++) {
      await WidgetsBinding.instance.endOfFrame;
      if (!mounted) return;
      final section = _discussionKey.currentContext;
      if (section != null && section.mounted) {
        await Scrollable.ensureVisible(section, duration: const Duration(milliseconds: 250));
        return;
      }
      if (!_scroll.hasClients) return;
      final position = _scroll.position;
      if (position.pixels >= position.maxScrollExtent) return;
      _scroll.jumpTo((position.pixels + position.viewportDimension).clamp(0, position.maxScrollExtent));
    }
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
      _revealDiscussion();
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
    // The server requires a reason (it is shown to everybody who answered), so the confirmation asks for one. The
    // earlier plain confirm sent none, and every cancellation from the app was refused with a 400.
    final reason = await showDialog<String>(
      context: context,
      builder: (context) => const _CancelReasonDialog(),
    );
    if (reason == null || !mounted) return;
    setState(() => _busy = true);
    try {
      await NexoraScope.of(context).events.cancel(widget.eventId, reason: reason);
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
    final locale = Localizations.localeOf(context).toLanguageTag();

    return Scaffold(
      appBar: AppBar(
        title: Text(event?.title ?? l10n.eventsTitle),
        actions: [
          if (event != null && event.canManage && event.state == 'SCHEDULED')
            IconButton(
              key: const Key('event-edit'),
              onPressed: _busy
                  ? null
                  : () async {
                      final updated = await context.push<Event>('/e/${event.id}/edit', extra: event);
                      if (updated != null && mounted) setState(() => _event = updated);
                    },
              icon: const Icon(Icons.edit_outlined),
              tooltip: l10n.eventEditTitle,
            ),
          if (event != null && event.canManage && !event.isCancelled)
            IconButton(
              onPressed: _busy ? null : _cancel,
              icon: const Icon(Icons.event_busy_outlined),
              tooltip: l10n.eventDetailCancelEvent,
            ),
        ],
      ),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : event == null
                  ? EmptyStateView(
                      title: l10n.eventDetailUnavailableTitle,
                      message: l10n.eventDetailUnavailableBody,
                      icon: Icons.event_busy_outlined,
                    )
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(
                        controller: _scroll,
                        padding: const EdgeInsets.all(Space.x16),
                        children: [
                          if (event.isCancelled)
                            NoticeBanner(
                              message: event.cancelReason == null
                                  ? l10n.eventDetailCancelledNotice
                                  : l10n.eventDetailCancelledWithReason(event.cancelReason!),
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
                            title: _dateRange(event, locale),
                            subtitle: event.timezone == null
                                ? l10n.eventDetailLocalTime
                                : l10n.eventDetailLocalTimeWithHost(event.timezone!),
                          ),
                          if (event.online)
                            _InfoRow(
                              icon: Icons.videocam_outlined,
                              title: l10n.eventCreateOnline,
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
                                  : l10n.eventDetailApproximateLocation,
                            ),
                          _InfoRow(
                            icon: Icons.people_outline,
                            title: l10n.eventDetailCounts(
                                compactCount(event.goingCount), compactCount(event.interestedCount)),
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
                                        showMessage(context, l10n.eventDetailLinkCopied);
                                      }
                                    },
                                    icon: const Icon(Icons.copy, size: 16),
                                    tooltip: l10n.actionCopyLink,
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
                                  l10n.eventDetailHostedBy(event.hostTitle),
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
                                for (final option in [
                                  ('GOING', l10n.eventsGoing),
                                  ('INTERESTED', l10n.eventsInterested),
                                  ('NOT_GOING', l10n.eventsNotGoing),
                                ])
                                  Expanded(
                                    child: Padding(
                                      padding: const EdgeInsetsDirectional.only(end: Space.x6),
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
                                    'GOING' => l10n.eventsGoing,
                                    'INTERESTED' => l10n.eventsInterested,
                                    _ => l10n.eventsNotGoing,
                                  },
                                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                                ),
                              ),
                            TextButton(
                              key: const Key('event-attendees-all'),
                              onPressed: () => context.push('/e/${event.id}/attendees'),
                              child: Text(l10n.eventAttendeesSeeAll),
                            ),
                          ],
                          const SizedBox(height: Space.x24),
                          EventDiscussionSection(key: _discussionKey, event: event),
                          const SizedBox(height: Space.x32),
                        ],
                      ),
                    ),
    );
  }

  static String _dateRange(Event event, String locale) {
    final start = event.startsAt.toLocal();
    final end = event.endsAt?.toLocal();
    final dateTime = DateFormat.yMMMd(locale).add_jm();
    final startLabel = dateTime.format(start);
    if (end == null) return startLabel;
    final sameDay = start.year == end.year && start.month == end.month && start.day == end.day;
    return sameDay
        ? '$startLabel – ${DateFormat.jm(locale).format(end)}'
        : '$startLabel – ${dateTime.format(end)}';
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

/// Asks for the cancellation reason. Returns the trimmed reason, or null when dismissed.
class _CancelReasonDialog extends StatefulWidget {
  const _CancelReasonDialog();

  @override
  State<_CancelReasonDialog> createState() => _CancelReasonDialogState();
}

class _CancelReasonDialogState extends State<_CancelReasonDialog> {
  final _reason = TextEditingController();

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final text = _reason.text.trim();
    return AlertDialog(
      title: Text(l10n.eventDetailCancelTitle),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(l10n.eventDetailCancelBody),
          const SizedBox(height: Space.x12),
          TextField(
            key: const Key('event-cancel-reason'),
            controller: _reason,
            autofocus: true,
            maxLength: 500,
            maxLines: 3,
            minLines: 1,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(labelText: l10n.eventCancelReasonLabel),
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l10n.eventDetailKeepEvent),
        ),
        FilledButton(
          onPressed: text.isEmpty ? null : () => Navigator.of(context).pop(text),
          child: Text(l10n.eventDetailCancelEvent),
        ),
      ],
    );
  }
}
