import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart' show DateFormat;

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/event.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/states.dart';

/// Events: discover, yours, and invitations.
class EventsScreen extends StatefulWidget {
  const EventsScreen({super.key, this.initialTab = 0})
    : assert(initialTab >= 0 && initialTab < 3);
  final int initialTab;

  @override
  State<EventsScreen> createState() => _EventsScreenState();
}

class _EventsScreenState extends State<EventsScreen> {
  late final Services _services;
  String? _owner;
  late int _epoch, _session;
  int _generation = 0, _dateRevision = 0;
  DateTimeRange? _range;
  bool _pickerOpen = false;
  bool _visible = true, _remountPending = false;
  StreamSubscription<void>? _credentials;
  final _firstRequests = <int, int>{}, _activeChains = <int, int>{};
  final _cursors = <int, Set<String>>{}, _ids = <int, Set<String>>{};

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
      _session == _services.api.sessionGeneration;
  bool _current(int generation) => _ownsScope && generation == _generation;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _epoch = _services.api.credentialEpoch;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_sync);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _sync());
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _visible =
        TickerMode.valuesOf(context).enabled &&
        (ModalRoute.isCurrentOf(context) ?? true);
  }

  void _sync() {
    if (!mounted) return;
    final owner = _actor,
        epoch = _services.api.credentialEpoch,
        session = _services.api.sessionGeneration;
    if (owner == _owner && epoch == _epoch && session == _session) return;
    setState(() {
      _owner = owner;
      _epoch = epoch;
      _session = session;
      _generation++;
      _remountPending = true;
      _range = null;
      _dateRevision++;
      _firstRequests.clear();
      _activeChains.clear();
      _cursors.clear();
      _ids.clear();
    });
  }

  @override
  void dispose() {
    _services.session.removeListener(_sync);
    _credentials?.cancel();
    super.dispose();
  }

  static String _dateLiteral(DateTime day) =>
      '${day.year.toString().padLeft(4, '0')}-${day.month.toString().padLeft(2, '0')}-${day.day.toString().padLeft(2, '0')}';

  bool _currentTab(int generation, int tab, int revision) =>
      _current(generation) && (tab != 0 || revision == _dateRevision);

  void _applyRange(DateTimeRange? range, int generation, int revision) {
    if (!_currentTab(generation, 0, revision) ||
        ModalRoute.isCurrentOf(context) == false) {
      return;
    }
    if (_range == range) return;
    setState(() {
      _range = range;
      _dateRevision++;
      _firstRequests.remove(0);
      _activeChains.remove(0);
      _cursors.remove(0);
      _ids.remove(0);
    });
  }

  Future<void> _chooseRange(int generation, int revision) async {
    if (!_currentTab(generation, 0, revision) ||
        _pickerOpen ||
        ModalRoute.isCurrentOf(context) == false) {
      return;
    }
    _pickerOpen = true;
    try {
      final l = L10n.of(context);
      final utc = DateTime.now().toUtc();
      final result = await showDateRangePicker(
        context: context,
        firstDate: DateTime(1, 1, 1),
        lastDate: DateTime(9999, 12, 31),
        currentDate: DateTime(utc.year, utc.month, utc.day),
        initialDateRange: _range,
        initialEntryMode: DatePickerEntryMode.input,
        helpText: l.eventDateRangeTitle,
        confirmText: l.eventDateRangeApply,
        saveText: l.eventDateRangeApply,
        cancelText: l.actionCancel,
      );
      if (result == null || !mounted || !_currentTab(generation, 0, revision)) {
        return;
      }
      _applyRange(result, generation, revision);
    } finally {
      _pickerOpen = false;
    }
  }

  Widget _dateHeader(
    BuildContext context,
    L10n l,
    int generation,
    int revision,
    DateTimeRange? range,
  ) => Padding(
    padding: const EdgeInsetsDirectional.fromSTEB(
      Space.x16,
      Space.x8,
      Space.x16,
      Space.x8,
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          l.eventDateRangeBody,
          style: Theme.of(context).textTheme.bodySmall,
        ),
        Wrap(
          spacing: Space.x8,
          runSpacing: Space.x4,
          children: [
            OutlinedButton.icon(
              key: const Key('event-date-range'),
              onPressed: () => _chooseRange(generation, revision),
              icon: const Icon(Icons.date_range_outlined),
              label: Text(l.eventDateRangeButton),
            ),
            if (range != null)
              TextButton(
                key: const Key('event-date-clear'),
                onPressed: () => _applyRange(null, generation, revision),
                child: Text(l.eventDateRangeClear),
              ),
          ],
        ),
        if (range != null)
          Text(
            '${_dateLiteral(range.start)} – ${_dateLiteral(range.end)}',
            textDirection: TextDirection.ltr,
          ),
      ],
    ),
  );

  Future<PageResult<Event>> _loadPage(
    int tab,
    Object? rawCursor,
    int generation,
    String owner,
    int revision,
    DateTimeRange? range,
  ) async {
    if (!_currentTab(generation, tab, revision) ||
        (rawCursor != null && rawCursor is! String)) {
      throw StateError('Event list scope retired');
    }
    final cursor = rawCursor as String?;
    final first = cursor == null;
    final chain = first ? (_firstRequests[tab] ?? 0) + 1 : _activeChains[tab];
    if (chain == null) {
      throw StateError('Event page has no current cursor chain');
    }
    if (first) _firstRequests[tab] = chain;
    final page = switch (tab) {
      0 =>
        range == null
            ? await _services.events.discover(cursor: cursor)
            : await _services.events.discoverByDate(
                from: _dateLiteral(range.start),
                through: _dateLiteral(range.end),
                cursor: cursor,
              ),
      1 => await _services.events.mine(owner: owner, cursor: cursor),
      _ => await _services.events.invitations(cursor: cursor),
    };
    if (!_currentTab(generation, tab, revision) ||
        (first ? _firstRequests[tab] != chain : _activeChains[tab] != chain)) {
      throw StateError('Event list scope retired');
    }
    if (first) {
      _activeChains[tab] = chain;
      _cursors[tab] = <String>{};
      _ids[tab] = <String>{};
    }
    final cursors = _cursors[tab]!, ids = _ids[tab]!;
    final next = page.nextCursor;
    if (next != null && !cursors.add(next)) {
      throw const FormatException('Event continuation repeated');
    }
    return PageResult(
      page.items.where((event) => ids.add(event.id)).toList(),
      nextCursor: next,
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context),
        generation = _generation,
        owner = _owner,
        revision = _dateRevision,
        range = _range;
    bool current() => _current(generation);
    final mayMount = current() && (!_remountPending || _visible);
    if (mayMount) _remountPending = false;
    Widget tab(int index) {
      final (title, message, icon) = switch (index) {
        0 => (
          l10n.eventListEmptyTitle,
          range == null ? l10n.eventListEmptyBody : l10n.eventDateRangeEmpty,
          Icons.event_outlined,
        ),
        1 => (
          l10n.eventListMineEmptyTitle,
          l10n.eventListMineEmptyBody,
          Icons.event_available_outlined,
        ),
        _ => (
          l10n.eventListInvitesEmptyTitle,
          l10n.eventListInvitesEmptyBody,
          Icons.mail_outline,
        ),
      };
      return PagedListView<Event>(
        key: ValueKey((generation, index, index == 0 ? revision : 0)),
        loader: (cursor) =>
            _loadPage(index, cursor, generation, owner!, revision, range),
        header: index == 0
            ? _dateHeader(context, l10n, generation, revision, range)
            : Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(
                  Space.x16,
                  Space.x12,
                  Space.x16,
                  Space.x4,
                ),
                child: Text(
                  l10n.eventListCurrentViewNote,
                  style: TextStyle(
                    color: context.colors.textMuted,
                    fontSize: 12,
                  ),
                ),
              ),
        scrollHeader: index == 0,
        restartPageOnError: index == 0 && range != null
            ? (error) =>
                  error is ApiException &&
                  error.status == 400 &&
                  error.code == 'INVALID_CURSOR'
            : null,
        restartPageLabel: l10n.eventDateRangeReload,
        emptyTitle: title,
        emptyMessage: message,
        emptyIcon: icon,
        emptyContinuationLabel: l10n.ownListLoadMore,
        emptyAction: index == 1
            ? FilledButton(
                onPressed: () {
                  if (current()) context.push('/events/new');
                },
                child: Text(l10n.eventsCreate),
              )
            : null,
        itemBuilder: (context, event, _) =>
            _currentTab(generation, index, revision)
            ? EventTile(
                key: ValueKey(event.id),
                event: event,
                scopeCurrent: () => _currentTab(generation, index, revision),
              )
            : const SizedBox.shrink(),
      );
    }

    return DefaultTabController(
      key: ValueKey((_owner, _session, widget.initialTab)),
      length: 3,
      initialIndex: widget.initialTab,
      child: Scaffold(
        appBar: AppBar(
          title: Text(l10n.eventsTitle),
          actions: [
            IconButton(
              onPressed: current()
                  ? () {
                      if (current()) context.push('/events/new');
                    }
                  : null,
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
        body: !mayMount
            ? const SizedBox.shrink()
            : TabBarView(
                key: ValueKey(generation),
                children: [tab(0), tab(1), tab(2)],
              ),
      ),
    );
  }
}

/// One event in a list.
class EventTile extends StatelessWidget {
  const EventTile({super.key, required this.event, this.scopeCurrent});

  final Event event;
  final bool Function()? scopeCurrent;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final locale = Localizations.localeOf(context).toLanguageTag();

    return ListTile(
      onTap: () {
        if (scopeCurrent?.call() ?? true) context.push('/e/${event.id}');
      },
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
                decoration: event.isCancelled
                    ? TextDecoration.lineThrough
                    : null,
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
          if (event.hasEnded) l10n.eventListCompleted,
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
