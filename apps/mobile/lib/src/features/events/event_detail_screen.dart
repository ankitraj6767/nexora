import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../core/api_exception.dart';
import '../../core/system_share.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/event.dart';
import '../../services/services.dart';
import '../../services/community_service.dart';
import '../../services/session_controller.dart';
import '../../theme/brand.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../util/event_calendar.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../../widgets/user_picker.dart';
import 'event_discussion_section.dart';

/// An event, with RSVP.
///
/// The joining link is rendered **from the server's response only**. The server withholds `onlineUrl` from
/// anybody who has not answered `GOING`, so an RSVP change reloads the event rather than flipping local
/// state — a client that kept a link it had already received would leak it after the RSVP was withdrawn.
class EventDetailScreen extends StatefulWidget {
  const EventDetailScreen({
    super.key,
    required this.eventId,
    this.focusDiscussion = false,
  });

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
  bool _loading = true, _busy = false, _review = false, _copying = false;
  bool _linkReady = false, _rosterFailed = false, _inviteUnknown = false;
  bool _calendarBusy = false, _calendarReview = false;
  final _scroll = ScrollController();
  var _discussionKey = GlobalKey();
  bool _discussionRevealed = false;
  late final Services _services;
  String? _owner;
  late String _target;
  late int _epoch, _session;
  int _generation = 0;
  StreamSubscription<void>? _credentials;
  ValueNotifier<bool> _retired = ValueNotifier(false);
  final List<ValueNotifier<bool>> _oldSignals = [];

  String? get _actor =>
      _services.api.hasSession &&
          _services.session.isValidated &&
          _services.session.status == AuthStatus.signedIn
      ? _services.session.profileCacheOwner
      : null;
  bool get _ownsScope =>
      mounted &&
      _owner != null &&
      _owner == _actor &&
      _epoch == _services.api.credentialEpoch &&
      _session == _services.api.sessionGeneration &&
      _target == widget.eventId;
  bool _current(int generation, String target) =>
      _ownsScope && _generation == generation && _target == target;
  bool _selected(Event event, int generation) =>
      _current(generation, event.id) &&
      identical(event, _event) &&
      !_review &&
      !_loading;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _epoch = _services.api.credentialEpoch;
    _session = _services.api.sessionGeneration;
    _target = widget.eventId;
    _services.session.addListener(_sync);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _sync());
    _load();
  }

  @override
  void didUpdateWidget(EventDetailScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.eventId != widget.eventId) _sync();
  }

  void _retireProjection() {
    _generation++;
    _retired.value = true;
    _oldSignals.add(_retired);
    _retired = ValueNotifier(false);
    _discussionKey = GlobalKey();
  }

  void _sync() {
    if (!mounted) return;
    final owner = _actor,
        epoch = _services.api.credentialEpoch,
        session = _services.api.sessionGeneration,
        target = widget.eventId;
    if (owner == _owner &&
        epoch == _epoch &&
        session == _session &&
        target == _target) {
      return;
    }
    _retireProjection();
    setState(() {
      _owner = owner;
      _epoch = epoch;
      _session = session;
      _target = target;
      _event = null;
      _attendees = const [];
      _error = null;
      _loading = false;
      _busy = false;
      _review = false;
      _inviteUnknown = false;
      _copying = false;
      _calendarBusy = false;
      _calendarReview = false;
      _linkReady = false;
      _rosterFailed = false;
      _discussionRevealed = false;
    });
    if (owner != null) _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_sync);
    _credentials?.cancel();
    _retired.value = true;
    _retired.dispose();
    for (final signal in _oldSignals) {
      signal.dispose();
    }
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _revealDiscussion(int generation, String target) async {
    if (!widget.focusDiscussion ||
        _discussionRevealed ||
        !_current(generation, target)) {
      return;
    }
    _discussionRevealed = true;
    for (var step = 0; step < 30 && _current(generation, target); step++) {
      await WidgetsBinding.instance.endOfFrame;
      if (!_current(generation, target)) return;
      final section = _discussionKey.currentContext;
      if (section != null && section.mounted) {
        await Scrollable.ensureVisible(
          section,
          duration: const Duration(milliseconds: 250),
        );
        return;
      }
      if (!_scroll.hasClients) return;
      final position = _scroll.position;
      if (position.pixels >= position.maxScrollExtent) return;
      _scroll.jumpTo(
        (position.pixels + position.viewportDimension).clamp(
          0,
          position.maxScrollExtent,
        ),
      );
    }
  }

  void _retireSensitive() {
    _calendarBusy = false;
    _calendarReview = false;
    _linkReady = false;
    _copying = false;
    _attendees = const [];
    _rosterFailed = false;
  }

  Future<void> _load({bool internal = false}) async {
    if (!_ownsScope || (_busy && !internal)) return;
    _retireProjection();
    final generation = _generation, target = _target;
    setState(() {
      _event = null;
      _loading = true;
      _error = null;
      _busy = false;
      _review = false;
      _inviteUnknown = false;
      _retireSensitive();
    });
    try {
      final event = await _services.events.byIdExact(target);
      if (!_current(generation, target)) return;
      _adopt(event, generation);
    } catch (error) {
      if (!_current(generation, target)) return;
      setState(() {
        _event = null;
        _error = error;
        _loading = false;
      });
    }
  }

  void _adopt(Event event, int generation) {
    if (!_current(generation, event.id)) return;
    setState(() {
      _event = event;
      _loading = false;
      _busy = false;
      _review = false;
      _inviteUnknown = false;
      _error = null;
      _linkReady = true;
      _copying = false;
      _calendarBusy = false;
      _calendarReview = false;
      _attendees = const [];
      _rosterFailed = false;
    });
    unawaited(_loadRoster(event, generation));
    unawaited(_revealDiscussion(generation, event.id));
  }

  Future<void> _loadRoster(Event event, int generation) async {
    if (!_selected(event, generation) || !event.canManage) return;
    try {
      final page = await _services.events.rosterExact(event.id);
      if (!_selected(event, generation)) return;
      setState(() => _attendees = page.items);
    } catch (_) {
      if (_selected(event, generation)) {
        setState(() {
          _attendees = const [];
          _rosterFailed = true;
        });
      }
    }
  }

  void _unconfirmed(int generation, String target, {bool invitation = false}) {
    if (!_current(generation, target)) return;
    setState(() {
      _event = null;
      _loading = false;
      _busy = false;
      _error = null;
      _review = true;
      _inviteUnknown = invitation;
      _retireSensitive();
    });
  }

  int _beginChange() {
    _retireProjection();
    setState(() {
      _busy = true;
      _review = false;
      _inviteUnknown = false;
      _retireSensitive();
    });
    return _generation;
  }

  Future<void> _rsvp(Event selected, String response, int generation) async {
    if (!_selected(selected, generation) ||
        _busy ||
        selected.state != 'SCHEDULED' ||
        selected.viewerRsvp == response) {
      return;
    }
    final attempt = _beginChange();
    try {
      final event = await _services.events.rsvp(selected.id, response);
      if (!_current(attempt, selected.id)) return;
      _adopt(event, attempt);
    } catch (_) {
      _unconfirmed(attempt, selected.id);
    }
  }

  Future<void> _cancel(Event selected, int generation) async {
    if (!_selected(selected, generation) ||
        _busy ||
        !selected.canManage ||
        selected.state != 'SCHEDULED') {
      return;
    }
    final signal = _retired;
    final reason = await showDialog<String>(
      context: context,
      builder: (context) => ValueListenableBuilder<bool>(
        valueListenable: signal,
        builder: (context, retired, _) {
          if (retired || !_selected(selected, generation)) {
            return AlertDialog(
              title: Text(L10n.of(context).eventDetailUnavailableTitle),
              actions: [
                TextButton(
                  onPressed: () => Navigator.of(context).pop(),
                  child: Text(L10n.of(context).eventDetailKeepEvent),
                ),
              ],
            );
          }
          return const _CancelReasonDialog();
        },
      ),
    );
    if (reason == null || !_selected(selected, generation) || _busy) return;
    final attempt = _beginChange();
    try {
      final event = await _services.events.cancel(selected.id, reason: reason);
      if (!_current(attempt, selected.id)) return;
      _adopt(event, attempt);
    } catch (_) {
      _unconfirmed(attempt, selected.id);
    }
  }

  Future<void> _openRoster(Event event, int generation) async {
    if (!_selected(event, generation) || _busy || !event.canManage) return;
    final attempt = _beginChange();
    try {
      await context.push('/e/${event.id}/attendees');
      if (_current(attempt, event.id)) await _load(internal: true);
    } catch (_) {
      _unconfirmed(attempt, event.id);
    }
  }

  bool _canInvite(Event event) =>
      _owner != null &&
      event.state == 'SCHEDULED' &&
      EventService.validCohostStanding(event, _owner!);
  bool _sameInviteContext(Event old, Event current) =>
      old.id == current.id &&
      old.hostId == current.hostId &&
      old.title == current.title &&
      old.visibility == current.visibility &&
      old.communityId == current.communityId &&
      old.pageId == current.pageId &&
      old.startsAt == current.startsAt &&
      old.endsAt == current.endsAt &&
      old.timezone == current.timezone &&
      old.online == current.online &&
      old.locationName == current.locationName;

  Future<void> _invite(Event event, int generation) async {
    final actor = _owner;
    bool current() =>
        _selected(event, generation) &&
        !_busy &&
        _canInvite(event) &&
        _owner == actor;
    if (actor == null || !current()) return;
    final l = L10n.of(context), signal = _retired;
    final person = await showUserPicker(
      context,
      title: l.eventInviteChoose,
      excludeUserId: actor,
      scopeCurrent: current,
      scopeRetired: signal,
      exactLoader: (q) => _services.discovery.suggestUsersExact(q),
    );
    if (person == null ||
        !mounted ||
        !current() ||
        person.kind != 'USER' ||
        person.id == actor ||
        person.handle == null ||
        person.handle!.trim().isEmpty) {
      return;
    }
    final label = person.title == '@${person.handle}'
        ? person.title
        : '${person.title} · @${person.handle}';
    final confirm = await showDialog<bool>(
      context: context,
      builder: (context) => ValueListenableBuilder<bool>(
        valueListenable: signal,
        builder: (context, retired, _) {
          if (retired || !current()) {
            return AlertDialog(
              title: Text(L10n.of(context).eventDetailUnavailableTitle),
              actions: [
                TextButton(
                  onPressed: () => Navigator.of(context).pop(false),
                  child: Text(L10n.of(context).actionCancel),
                ),
              ],
            );
          }
          return AlertDialog(
            title: Text(l.eventInviteConfirmTitle),
            content: Text('$label\n\n${l.eventInviteConfirmBody}'),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(context).pop(false),
                child: Text(l.actionCancel),
              ),
              FilledButton(
                onPressed: () => Navigator.of(context).pop(true),
                child: Text(l.actionConfirm),
              ),
            ],
          );
        },
      ),
    );
    if (confirm != true || !current()) return;
    final attempt = _beginChange();
    var attempted = false;
    try {
      final fresh = await _services.events.byIdExact(event.id);
      if (!mounted || !_current(attempt, event.id)) return;
      if (!_canInvite(fresh) || !_sameInviteContext(event, fresh)) {
        _adopt(fresh, attempt);
        showMessage(
          context,
          L10n.of(context).eventInviteContextChanged,
          isError: true,
        );
        return;
      }
      attempted = true;
      final receipt = await _services.events.inviteOneExact(
        fresh,
        actor: actor,
        inviteeId: person.id,
      );
      if (!mounted || !_current(attempt, event.id)) return;
      // Counts only. A skip is not evidence of the invitee's settings or
      // whether they already had an invitation.
      showMessage(
        context,
        receipt.invited == 1
            ? L10n.of(context).eventInviteSent
            : L10n.of(context).eventInviteSkipped,
      );
      await _load(internal: true);
    } catch (_) {
      _unconfirmed(attempt, event.id, invitation: attempted);
    }
  }

  Future<void> _copyLink(Event selected, int generation) async {
    if (!_selected(selected, generation) ||
        _busy ||
        _copying ||
        !_linkReady ||
        !selected.hasJoinLink) {
      return;
    }
    setState(() => _copying = true);
    try {
      final event = await _services.events.byIdExact(selected.id);
      if (!mounted || !_selected(selected, generation) || _busy) return;
      if (!event.hasJoinLink ||
          event.onlineUrl != selected.onlineUrl ||
          event.canManage != selected.canManage ||
          event.viewerRsvp != selected.viewerRsvp) {
        _retireProjection();
        _adopt(event, _generation);
        showMessage(context, L10n.of(context).eventDetailLinkChanged);
        return;
      }
      try {
        await Clipboard.setData(ClipboardData(text: event.onlineUrl!));
        if (mounted && _selected(selected, generation) && !_busy) {
          showMessage(context, L10n.of(context).eventDetailLinkCopied);
        }
      } catch (_) {
        if (mounted && _selected(selected, generation) && !_busy) {
          showMessage(
            context,
            L10n.of(context).eventDetailLinkCopyFailed,
            isError: true,
          );
        }
      }
    } catch (_) {
      if (_selected(selected, generation)) {
        _retireProjection();
        _unconfirmed(_generation, selected.id);
      }
    } finally {
      if (_selected(selected, generation)) setState(() => _copying = false);
    }
  }

  Future<void> _shareCalendar(
    Event selected,
    int generation,
    BuildContext anchor,
  ) async {
    bool current() =>
        mounted &&
        _selected(selected, generation) &&
        !_busy &&
        (ModalRoute.isCurrentOf(context) ?? false);
    DateTime now() => DateTime.now().toUtc();
    if (!current() ||
        _calendarBusy ||
        _calendarReview ||
        !PublicEventCalendarSnapshot.canOffer(selected, now())) {
      return;
    }
    setState(() => _calendarBusy = true);
    try {
      final snapshot = await _services.events.publicCalendarExact(
        selected.id,
        productName: Brand.name,
        now: now,
      );
      if (!current()) return;
      if (snapshot == null || !snapshot.matches(selected, now())) {
        setState(() => _calendarReview = true);
        if (mounted) {
          showMessage(
            context,
            L10n.of(context).eventCalendarChanged,
            isError: true,
          );
        }
        return;
      }
      // The tap and current visible route are the only handoff authority.
      // A dismissed/offstage button or retired selection cannot launch it.
      if (!anchor.mounted) return;
      final origin = SystemShare.originOf(anchor);
      if (origin == null || !current() || !snapshot.startsAt.isAfter(now())) {
        return;
      }
      final outcome = await SystemShare.shareCalendarFile(
        snapshot.bytes,
        origin: origin,
      );
      if (mounted && current() && outcome == SystemShareOutcome.unavailable) {
        showMessage(
          context,
          L10n.of(context).eventCalendarShareUnavailable,
          isError: true,
        );
      }
      // A platform handoff is not evidence of a calendar import. Dismissal
      // and success do not produce a fabricated calendar receipt.
    } catch (error) {
      if (!current()) return;
      if (error is ApiException && (error.isForbidden || error.isNotFound)) {
        _retireProjection();
        _unconfirmed(_generation, selected.id);
        return;
      }
      if (mounted) {
        showMessage(
          context,
          L10n.of(context).eventCalendarShareUnavailable,
          isError: true,
        );
      }
    } finally {
      if (_selected(selected, generation)) {
        setState(() => _calendarBusy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final event = _ownsScope ? _event : null;
    final generation = _generation;
    final linkReady =
        event != null && _linkReady && !_busy && event.hasJoinLink;
    final locale = Localizations.localeOf(context).toLanguageTag();

    return Scaffold(
      appBar: AppBar(
        title: Text(event?.title ?? l10n.eventsTitle),
        actions: [
          if (event != null && _canInvite(event) && !_review)
            IconButton(
              key: const Key('event-invite'),
              onPressed: _busy ? null : () => _invite(event, generation),
              icon: const Icon(Icons.person_add_alt_outlined),
              tooltip: l10n.eventInviteAction,
            ),
          if (event != null &&
              event.canManage &&
              event.state == 'SCHEDULED' &&
              !_review)
            IconButton(
              key: const Key('event-edit'),
              onPressed: _busy
                  ? null
                  : () async {
                      if (!_selected(event, generation)) return;
                      final owner = _owner, session = _session;
                      final updated = await context.push<Event>(
                        '/e/${event.id}/edit',
                      );
                      // Never adopt the editor's old projection. Same owner
                      // and target may still reread after a routine refresh.
                      if (updated != null &&
                          _ownsScope &&
                          owner == _owner &&
                          session == _session &&
                          event.id == _target) {
                        await _load();
                      }
                    },
              icon: const Icon(Icons.edit_outlined),
              tooltip: l10n.eventEditTitle,
            ),
          if (event != null &&
              event.canManage &&
              event.state == 'SCHEDULED' &&
              !_review)
            IconButton(
              onPressed: _busy ? null : () => _cancel(event, generation),
              icon: const Icon(Icons.event_busy_outlined),
              tooltip: l10n.eventDetailCancelEvent,
            ),
        ],
      ),
      body: !_ownsScope
          ? EmptyStateView(
              title: l10n.eventDetailUnavailableTitle,
              message: l10n.eventDetailUnavailableBody,
              icon: Icons.event_busy_outlined,
            )
          : _review
          ? EmptyStateView(
              title: _inviteUnknown
                  ? l10n.eventInviteReviewTitle
                  : l10n.eventDetailReviewTitle,
              message: _inviteUnknown
                  ? l10n.eventInviteReviewBody
                  : l10n.eventDetailReviewBody,
              icon: Icons.info_outline,
              action: FilledButton(
                onPressed: _load,
                child: Text(l10n.eventDetailReviewCurrent),
              ),
            )
          : _loading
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
                  if (_busy) const LinearProgressIndicator(),
                  if (event.isCancelled)
                    NoticeBanner(
                      message: event.cancelReason == null
                          ? l10n.eventDetailCancelledNotice
                          : l10n.eventDetailCancelledWithReason(
                              event.cancelReason!,
                            ),
                      icon: Icons.event_busy_outlined,
                      tone: NoticeTone.danger,
                    ),
                  Text(
                    event.title,
                    style: const TextStyle(
                      fontSize: 22,
                      fontWeight: FontWeight.w700,
                      height: 1.25,
                    ),
                  ),
                  const SizedBox(height: Space.x12),
                  _InfoRow(
                    icon: Icons.schedule,
                    title: _dateRange(event, locale),
                    subtitle: event.timezone == null
                        ? l10n.eventDetailLocalTime
                        : l10n.eventDetailLocalTimeWithHost(event.timezone!),
                  ),
                  if (PublicEventCalendarSnapshot.canOffer(
                    event,
                    DateTime.now().toUtc(),
                  )) ...[
                    const SizedBox(height: Space.x8),
                    if (_calendarReview)
                      Text(l10n.eventCalendarChanged)
                    else
                      Builder(
                        builder: (anchor) => OutlinedButton.icon(
                          key: const Key('event-calendar-share'),
                          onPressed: _busy || _calendarBusy
                              ? null
                              : () => _shareCalendar(event, generation, anchor),
                          icon: const Icon(Icons.event_available_outlined),
                          label: Text(l10n.eventCalendarShare),
                        ),
                      ),
                    Text(
                      l10n.eventCalendarSnapshot,
                      style: TextStyle(color: colors.textMuted, fontSize: 12),
                    ),
                    const SizedBox(height: Space.x8),
                  ],
                  if (event.online)
                    _InfoRow(
                      icon: Icons.videocam_outlined,
                      title: l10n.eventCreateOnline,
                      subtitle: linkReady
                          ? null
                          : (event.onlineUrl != null ||
                                event.state != 'SCHEDULED' ||
                                _busy)
                          ? l10n.eventDetailLinkUnavailable
                          : l10n.eventsJoinLinkGated,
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
                      compactCount(event.goingCount),
                      compactCount(event.interestedCount),
                    ),
                  ),
                  if (linkReady) ...[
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
                              style: TextStyle(
                                fontSize: 12,
                                color: colors.success,
                              ),
                            ),
                          ),
                          IconButton(
                            onPressed: _copying
                                ? null
                                : () => _copyLink(event, generation),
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
                        onTap: () {
                          if (_selected(event, generation)) {
                            context.push(
                              '/u/${event.hostHandle ?? event.hostId}',
                            );
                          }
                        },
                        child: Avatar(
                          label: event.hostTitle,
                          seed: event.hostId,
                          size: 32,
                        ),
                      ),
                      const SizedBox(width: Space.x8),
                      Expanded(
                        child: Text(
                          l10n.eventDetailHostedBy(event.hostTitle),
                          style: TextStyle(
                            color: colors.textMuted,
                            fontSize: 13,
                          ),
                        ),
                      ),
                    ],
                  ),
                  if (event.description != null &&
                      event.description!.isNotEmpty) ...[
                    const SizedBox(height: Space.x16),
                    Text(
                      event.description!,
                      style: const TextStyle(fontSize: 14, height: 1.5),
                    ),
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
                              padding: const EdgeInsetsDirectional.only(
                                end: Space.x6,
                              ),
                              child: event.viewerRsvp == option.$1
                                  ? FilledButton(
                                      onPressed: _busy
                                          ? null
                                          : () => _rsvp(
                                              event,
                                              option.$1,
                                              generation,
                                            ),
                                      style: FilledButton.styleFrom(
                                        textStyle: const TextStyle(
                                          fontSize: 13,
                                        ),
                                      ),
                                      child: Text(option.$2),
                                    )
                                  : OutlinedButton(
                                      onPressed: _busy
                                          ? null
                                          : () => _rsvp(
                                              event,
                                              option.$1,
                                              generation,
                                            ),
                                      style: OutlinedButton.styleFrom(
                                        textStyle: const TextStyle(
                                          fontSize: 13,
                                        ),
                                      ),
                                      child: Text(option.$2),
                                    ),
                            ),
                          ),
                      ],
                    ),
                  if (event.canManage && !_busy) ...[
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
                    if (_rosterFailed) Text(l10n.eventDetailRosterUnavailable),
                    for (final attendee in _attendees.take(20))
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        dense: true,
                        onTap: () {
                          if (_selected(event, generation)) {
                            context.push(
                              '/u/${attendee.handle ?? attendee.userId}',
                            );
                          }
                        },
                        leading: Avatar(
                          label: attendee.title,
                          seed: attendee.userId,
                          size: 32,
                        ),
                        title: Text(
                          attendee.title,
                          style: const TextStyle(fontSize: 14),
                        ),
                        trailing: Text(
                          switch (attendee.rsvp) {
                            'GOING' => l10n.eventsGoing,
                            'INTERESTED' => l10n.eventsInterested,
                            _ => l10n.eventsNotGoing,
                          },
                          style: TextStyle(
                            color: colors.textMuted,
                            fontSize: 12,
                          ),
                        ),
                      ),
                    TextButton(
                      key: const Key('event-attendees-all'),
                      onPressed: () => _openRoster(event, generation),
                      child: Text(l10n.eventAttendeesSeeAll),
                    ),
                  ],
                  const SizedBox(height: Space.x24),
                  if (!_busy)
                    EventDiscussionSection(
                      key: _discussionKey,
                      event: event,
                      scopeCurrent: () =>
                          _selected(event, generation) && !_busy,
                      scopeRetired: _retired,
                    ),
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
    final sameDay =
        start.year == end.year &&
        start.month == end.month &&
        start.day == end.day;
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
                Text(
                  title,
                  style: const TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w500,
                  ),
                ),
                if (subtitle != null)
                  Text(
                    subtitle!,
                    style: TextStyle(
                      color: colors.textSubtle,
                      fontSize: 12,
                      height: 1.35,
                    ),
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
          onPressed: text.isEmpty
              ? null
              : () => Navigator.of(context).pop(text),
          child: Text(l10n.eventDetailCancelEvent),
        ),
      ],
    );
  }
}
