import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/cursor_page.dart';
import '../../models/event.dart';
import '../../services/services.dart';
import '../../services/community_service.dart';
import '../../services/session_controller.dart';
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
  String? _status;
  CursorPage<EventAttendee>? _page;
  Object? _error, _pageError;
  bool _loading = true, _loadingMore = false, _restartRequired = false;
  int _generation = 0;
  final _seenCursors = <String>{};
  final _origins = <String, String?>{};
  Event? _event;
  bool _changing = false, _review = false, _selfRemoved = false;
  ValueNotifier<bool> _retired = ValueNotifier(false);
  final _oldSignals = <ValueNotifier<bool>>[];
  static final _uuid = RegExp(
    r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
  );

  late final Services _services;
  String? _owner;
  late String _target;
  late int _epoch, _session;
  StreamSubscription<void>? _credentials;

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
  bool _current(int generation, String target, String? filter) =>
      _ownsScope &&
      _generation == generation &&
      _target == target &&
      _status == filter;

  void _retire() {
    _generation++;
    _retired.value = true;
    _oldSignals.add(_retired);
    _retired = ValueNotifier(false);
  }

  bool _standing(Event event) =>
      _owner != null && EventService.validCohostStanding(event, _owner!);
  bool _host(Event event) => _standing(event) && event.hostId == _owner;
  String _selectedLabel(EventAttendee row) => [
    if (row.displayName?.trim().isNotEmpty == true) row.displayName!.trim(),
    if (row.handle?.trim().isNotEmpty == true) '@${row.handle!.trim()}',
  ].join(' · ');
  bool _visible(EventAttendee row) =>
      _uuid.hasMatch(row.userId) &&
      (row.handle?.trim().isNotEmpty == true ||
          row.displayName?.trim().isNotEmpty == true);
  bool _canAdd(Event event, EventAttendee row) =>
      _host(event) &&
      _visible(row) &&
      row.userId != _owner &&
      event.state == 'SCHEDULED' &&
      event.cohostIds.length < 20 &&
      !event.cohostIds.contains(row.userId) &&
      const {'GOING', 'INTERESTED'}.contains(row.rsvp);
  bool _canRemove(Event event, EventAttendee row) =>
      _host(event) &&
      _visible(row) &&
      row.userId != _owner &&
      event.cohostIds.contains(row.userId);
  bool _canStepDown(Event event) =>
      _standing(event) &&
      event.hostId != _owner &&
      event.cohostIds.contains(_owner) &&
      _uuid.hasMatch(_owner!);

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
  void didUpdateWidget(EventAttendeesScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.eventId != widget.eventId) _sync();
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
    _retire();
    setState(() {
      _owner = owner;
      _epoch = epoch;
      _session = session;
      _target = target;
      _status = null;
      _page = null;
      _error = null;
      _pageError = null;
      _loading = false;
      _loadingMore = false;
      _restartRequired = false;
      _seenCursors.clear();
      _origins.clear();
      _event = null;
      _changing = false;
      _review = false;
      _selfRemoved = false;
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
    super.dispose();
  }

  Future<void> _load({bool fromReview = false}) async {
    if (!_ownsScope || (_changing && !fromReview)) return;
    if (_restartRequired) {
      await _restartPage();
      return;
    }
    _retire();
    final generation = _generation, target = _target, filter = _status;
    setState(() {
      _loading = true;
      _loadingMore = false;
      _error = null;
      _pageError = null;
      _restartRequired = false;
      _page = null;
      _seenCursors.clear();
      _origins.clear();
      _event = null;
      _changing = false;
      _review = false;
      _selfRemoved = false;
    });
    try {
      final page = await _services.events.rosterExact(target, status: filter);
      if (!_current(generation, target, filter)) return;
      setState(() {
        _page = page;
        for (final row in page.items) {
          _origins[row.userId] = null;
        }
        if (page.nextCursor != null) _seenCursors.add(page.nextCursor!);
        _loading = false;
      });
      unawaited(_loadStanding(generation, target, filter));
    } catch (error) {
      if (!_current(generation, target, filter)) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _loadMore({bool explicit = false}) async {
    final page = _page;
    if (!_ownsScope ||
        page == null ||
        !page.hasMore ||
        _loadingMore ||
        _loading ||
        _restartRequired ||
        _changing ||
        _review ||
        (_pageError != null && !explicit)) {
      return;
    }
    final generation = _generation, target = _target, filter = _status;
    setState(() {
      _loadingMore = true;
      _pageError = null;
    });
    try {
      final next = await _services.events.rosterExact(
        target,
        status: filter,
        cursor: page.nextCursor,
      );
      if (!_current(generation, target, filter) || !identical(page, _page)) {
        return;
      }
      if (next.nextCursor != null && _seenCursors.contains(next.nextCursor)) {
        throw const FormatException('Roster continuation repeated');
      }
      final ids = page.items.map((item) => item.userId).toSet();
      final additions = next.items.where((row) => ids.add(row.userId)).toList();
      setState(() {
        for (final row in additions) {
          _origins[row.userId] = page.nextCursor;
        }
        _page = CursorPage(
          items: [...page.items, ...additions],
          nextCursor: next.nextCursor,
          totalCount: next.totalCount,
        );
        if (next.nextCursor != null) _seenCursors.add(next.nextCursor!);
        _loadingMore = false;
      });
    } catch (error) {
      if (!_current(generation, target, filter)) return;
      if (error is ApiException && (error.isForbidden || error.isNotFound)) {
        _retire();
        setState(() {
          _page = null;
          _event = null;
          _error = error;
          _origins.clear();
          _seenCursors.clear();
          _loadingMore = false;
          _restartRequired = false;
        });
      } else {
        setState(() {
          _loadingMore = false;
          _pageError = error;
          if (error is ApiException &&
              error.status == 400 &&
              error.code == 'INVALID_CURSOR') {
            _restartRequired = true;
            _page = CursorPage(
              items: page.items,
              nextCursor: null,
              totalCount: page.totalCount,
            );
          }
        });
      }
    }
  }

  /// A rejected continuation is never sent again. Keep already visible
  /// rows while the user explicitly checks this same filter from the start.
  Future<void> _restartPage() async {
    if (!_ownsScope ||
        !_restartRequired ||
        _page == null ||
        _loadingMore ||
        _loading ||
        _changing ||
        _review ||
        _selfRemoved) {
      return;
    }
    _retire();
    final generation = _generation, target = _target, filter = _status;
    setState(() => _loadingMore = true);
    try {
      final page = await _services.events.rosterExact(target, status: filter);
      if (!_current(generation, target, filter)) return;
      setState(() {
        _page = page;
        _origins.clear();
        for (final row in page.items) {
          _origins[row.userId] = null;
        }
        _seenCursors.clear();
        if (page.nextCursor != null) _seenCursors.add(page.nextCursor!);
        _event = null;
        _restartRequired = false;
        _pageError = null;
        _loadingMore = false;
      });
      unawaited(_loadStanding(generation, target, filter));
    } catch (error) {
      if (!_current(generation, target, filter)) return;
      if (error is ApiException && (error.isForbidden || error.isNotFound)) {
        // Definitive loss of roster visibility still retires all rows.
        _retire();
        setState(() {
          _page = null;
          _event = null;
          _error = error;
          _origins.clear();
          _seenCursors.clear();
          _restartRequired = false;
          _pageError = null;
          _loadingMore = false;
        });
      } else {
        setState(() {
          _pageError = error;
          _loadingMore = false;
        });
      }
    }
  }

  void _filter(String? status) {
    if (!_ownsScope ||
        status == _status ||
        _changing ||
        _review ||
        _selfRemoved) {
      return;
    }
    setState(() {
      _status = status;
      _restartRequired = false;
    });
    _load();
  }

  Future<void> _loadStanding(
    int generation,
    String target,
    String? filter,
  ) async {
    try {
      final event = await _services.events.byIdExact(target);
      if (!_current(generation, target, filter) || _changing) return;
      if (!event.canManage) {
        _retire();
        setState(() {
          _page = null;
          _event = null;
          _selfRemoved = true;
          _restartRequired = false;
          _origins.clear();
          _seenCursors.clear();
          _loadingMore = false;
        });
      } else if (_standing(event)) {
        setState(() => _event = event);
      }
    } catch (error) {
      // The roster endpoint independently authorizes its current successful
      // read, but a later definitive denial must retire that projection.
      if (_current(generation, target, filter) &&
          error is ApiException &&
          (error.isForbidden || error.isNotFound)) {
        _retire();
        setState(() {
          _page = null;
          _event = null;
          _error = error;
          _origins.clear();
          _seenCursors.clear();
          _loadingMore = false;
          _restartRequired = false;
        });
      }
    }
  }

  // A current roster row is the UI witness for a host action, not proof
  // that the backend will grant a role. Self-removal uses exact own standing.
  Future<void> _change(
    Event event,
    EventAttendee? row, {
    required bool add,
  }) async {
    final generation = _generation,
        target = _target,
        filter = _status,
        actor = _owner;
    final self = row == null;
    final userId = self ? actor : row.userId;
    bool current() =>
        _current(generation, target, filter) &&
        identical(event, _event) &&
        !_changing &&
        !_review &&
        !_selfRemoved &&
        (self || !_restartRequired) &&
        (self
            ? _canStepDown(event)
            : (_page?.items.contains(row) == true &&
                  _origins.containsKey(row.userId) &&
                  (add ? _canAdd(event, row) : _canRemove(event, row))));
    if (actor == null || userId == null || !current()) return;
    final origin = self ? null : _origins[userId], signal = _retired;
    final l = L10n.of(context);
    final confirmed = await showDialog<bool>(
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
            title: Text(
              self
                  ? l.eventCohostStepDown
                  : add
                  ? l.eventCohostAdd
                  : l.eventCohostRemove,
            ),
            content: Text(
              self
                  ? l.eventCohostStepDownConfirm
                  : '${_selectedLabel(row)}\n\n${add ? l.eventCohostAddConfirm : l.eventCohostRemoveConfirm}',
            ),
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
    if (confirmed != true || !current()) return;
    _retire();
    final attempt = _generation;
    setState(() {
      _changing = true;
      _page = null;
      _event = null;
      _error = null;
      _pageError = null;
      _restartRequired = false;
      _origins.clear();
      _seenCursors.clear();
      _loadingMore = false;
    });
    bool active() => _current(attempt, target, filter) && _changing;
    try {
      final fresh = await _services.events.byIdExact(target);
      if (!active()) return;
      if (self) {
        if (!_canStepDown(fresh)) {
          throw const FormatException('Current own co-host standing changed');
        }
      } else {
        if (!_host(fresh) || fresh.cohostIds.contains(userId) == add) {
          throw const FormatException('Current co-host standing changed');
        }
        final page = await _services.events.rosterExact(
          target,
          status: filter,
          cursor: origin,
        );
        if (!active()) return;
        final selected = page.items
            .where((entry) => entry.userId == userId)
            .toList();
        if (selected.length != 1 ||
            selected.single.handle != row.handle ||
            selected.single.displayName != row.displayName ||
            selected.single.rsvp != row.rsvp ||
            !(add
                ? _canAdd(fresh, selected.single)
                : _canRemove(fresh, selected.single))) {
          throw const FormatException('Current selected attendee changed');
        }
      }
      final receipt = await _services.events.changeCohostExact(
        fresh,
        actor: actor,
        userId: userId,
        add: add,
      );
      if (!mounted || !active()) return;
      setState(() {
        _changing = false;
        _selfRemoved = self && !receipt.canManage;
      });
      if (_selfRemoved) {
        return;
      }
      showMessage(
        context,
        add
            ? L10n.of(context).eventCohostAdded
            : L10n.of(context).eventCohostRemoved,
      );
      await _load();
    } catch (_) {
      if (active()) {
        setState(() {
          _changing = false;
          _review = true;
        });
      }
    }
  }

  Future<void> _reviewCurrent() async {
    if (!_ownsScope || _changing || !_review) return;
    _retire();
    final generation = _generation, target = _target, filter = _status;
    setState(() => _changing = true);
    try {
      final event = await _services.events.byIdExact(target);
      if (!_current(generation, target, filter)) return;
      if (!event.canManage) {
        // No roster read after authority was lost, even if the public shell
        // remains readable. Review the event itself instead.
        setState(() {
          _changing = false;
          _review = false;
          _selfRemoved = true;
        });
        return;
      }
      await _load(fromReview: true);
    } catch (_) {
      if (_current(generation, target, filter)) {
        setState(() => _changing = false);
      }
    }
  }

  Widget _continuation(L10n l10n) {
    if (_restartRequired && !_loadingMore) {
      return Padding(
        padding: const EdgeInsets.all(Space.x16),
        child: Column(
          children: [
            Text(describeError(_pageError!), textAlign: TextAlign.center),
            TextButton.icon(
              key: const Key('event-roster-reload'),
              onPressed: _restartPage,
              icon: const Icon(Icons.refresh),
              label: Text(l10n.communityOwnPendingRefresh),
            ),
          ],
        ),
      );
    }
    if (_loadingMore || _pageError != null) {
      return PaginationFooter(
        isLoading: _loadingMore,
        error: _pageError,
        onRetry: () => _loadMore(explicit: true),
        hasMore: true,
      );
    }
    return Center(
      child: TextButton(
        onPressed: () => _loadMore(explicit: true),
        child: Text(l10n.ownListLoadMore),
      ),
    );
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
    final page = _page, event = _event;
    final generation = _generation, target = _target, filter = _status;
    bool current() => _current(generation, target, filter);

    final filters = <(String?, String)>[
      (null, l10n.eventAttendeesEveryone),
      ('GOING', l10n.eventsGoing),
      ('INTERESTED', l10n.eventsInterested),
      ('NOT_GOING', l10n.eventsNotGoing),
    ];

    Widget body;
    if (!_ownsScope) {
      body = EmptyStateView(
        title: l10n.eventDetailUnavailableTitle,
        message: l10n.eventDetailUnavailableBody,
        icon: Icons.groups_outlined,
      );
    } else if (_changing) {
      body = const LoadingState();
    } else if (_selfRemoved) {
      body = EmptyStateView(
        title: l10n.eventCohostNoRosterTitle,
        message: l10n.eventCohostNoRosterBody,
        action: FilledButton(
          onPressed: () {
            if (current()) {
              if (context.canPop()) {
                context.pop(true);
              } else {
                context.go('/e/$target');
              }
            }
          },
          child: Text(l10n.eventCohostBackToEvent),
        ),
      );
    } else if (_review) {
      body = EmptyStateView(
        title: l10n.eventDetailReviewTitle,
        message: l10n.eventDetailReviewBody,
        action: FilledButton(
          onPressed: _reviewCurrent,
          child: Text(l10n.eventDetailReviewCurrent),
        ),
      );
    } else if (_loading) {
      body = const LoadingState();
    } else if (_error != null) {
      body = ErrorStateView(error: _error!, onRetry: _load);
    } else if (page == null ||
        (page.isEmpty && !page.hasMore && !_restartRequired)) {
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
            if (current() && notification.metrics.extentAfter < 400) {
              _loadMore();
            }
            return false;
          },
          child: ListView.separated(
            physics: const AlwaysScrollableScrollPhysics(),
            itemCount:
                page.items.length + (page.hasMore || _restartRequired ? 1 : 0),
            separatorBuilder: (_, _) =>
                Divider(height: 1, color: colors.border),
            itemBuilder: (context, index) {
              if (!current()) return const SizedBox.shrink();
              if (index >= page.items.length) return _continuation(l10n);
              final attendee = page.items[index];
              return ListTile(
                onTap: attendee.handle == null
                    ? null
                    : () {
                        if (current()) context.push('/u/${attendee.handle}');
                      },
                leading: Avatar(label: attendee.title, seed: attendee.userId),
                title: Text(
                  attendee.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
                subtitle: Text(
                  [
                    if (attendee.handle != null) '@${attendee.handle}',
                    if (attendee.respondedAt != null)
                      relativeTimeOf(context, attendee.respondedAt),
                    if (attendee.invited) l10n.eventAttendeesInvited,
                    if (event?.cohostIds.contains(attendee.userId) == true)
                      l10n.eventCohostRoleLabel,
                    if (event != null &&
                        (_canAdd(event, attendee) ||
                            _canRemove(event, attendee)))
                      _answer(l10n, attendee.rsvp),
                  ].join(' · '),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                ),
                trailing:
                    event != null &&
                        !_restartRequired &&
                        (_canAdd(event, attendee) ||
                            _canRemove(event, attendee))
                    ? PopupMenuButton<bool>(
                        key: ValueKey('event-cohost-menu-${attendee.userId}'),
                        onSelected: (add) {
                          if (current()) _change(event, attendee, add: add);
                        },
                        itemBuilder: (context) => [
                          if (_canAdd(event, attendee))
                            PopupMenuItem(
                              value: true,
                              child: Text(l10n.eventCohostAdd),
                            ),
                          if (_canRemove(event, attendee))
                            PopupMenuItem(
                              value: false,
                              child: Text(l10n.eventCohostRemove),
                            ),
                        ],
                      )
                    : Text(
                        _answer(l10n, attendee.rsvp),
                        style: TextStyle(color: colors.textMuted, fontSize: 12),
                      ),
              );
            },
          ),
        ),
      );
    }

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.eventAttendeesTitle),
        actions: [
          if (event != null && _canStepDown(event) && !_changing && !_review)
            IconButton(
              key: const Key('event-cohost-step-down'),
              tooltip: l10n.eventCohostStepDown,
              onPressed: () => _change(event, null, add: false),
              icon: const Icon(Icons.person_remove_outlined),
            ),
        ],
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(52),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(
              horizontal: Space.x12,
              vertical: Space.x8,
            ),
            child: Row(
              children: [
                for (final filter in filters) ...[
                  ChoiceChip(
                    label: Text(filter.$2),
                    selected: _status == filter.$1,
                    onSelected:
                        !_ownsScope || _changing || _review || _selfRemoved
                        ? null
                        : (_) => _filter(filter.$1),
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
