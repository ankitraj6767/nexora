import 'dart:async';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/event.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/states.dart';

/// Creates an event, or — given [existing] — edits one the viewer hosts or co-hosts.
///
/// In edit mode only what changed is sent: `PATCH /events/{id}` treats a missing field as "leave it", and the
/// server only notifies attendees about a *material* change (time or venue). A venue change is sent whole with
/// `relocate: true`, because relocating replaces the venue rather than merging into it.
///
/// Times are entered in the device's local zone and sent as UTC, with the device zone reported alongside —
/// so an attendee in another country sees the right local time rather than the host's numbers.
///
/// Location is a place *name* rather than coordinates. Coordinates are rounded to about 110 m server-side
/// because "where I will be at 8pm on Friday" is the most sensitive thing this product publishes, and
/// asking for a precise pin on a phone would invite exactly that precision.
class EventCreateScreen extends StatefulWidget {
  const EventCreateScreen({super.key, this.eventId, this.communityId});

  /// The selected route identity, never a prior Event containing gated fields.
  final String? eventId;

  /// Creating in a current authorized community.
  final String? communityId;

  @override
  State<EventCreateScreen> createState() => _EventCreateScreenState();
}

class _EventCreateScreenState extends State<EventCreateScreen> {
  final _formKey = GlobalKey<FormState>();
  final _formScroll = ScrollController();
  final _title = TextEditingController();
  final _description = TextEditingController();
  final _location = TextEditingController();
  final _onlineUrl = TextEditingController();
  DateTime _startsAt = DateTime.now().add(const Duration(days: 1, hours: 1));
  DateTime? _endsAt;
  bool _online = false;
  String _visibility = 'PUBLIC';
  bool _saving = false,
      _confirming = false,
      _loading = true,
      _retired = false,
      _reviewOnly = false,
      _draftChanged = false;
  Object? _loadError;
  late final Services _services;
  String? _owner, _communityName, _attemptId;
  Event? _baseline;
  late int _epoch, _session;
  int _operation = 0;
  StreamSubscription<void>? _credentials;
  final _scopeRevision = ValueNotifier<int>(0);

  bool get _editing => widget.eventId != null;
  String get _contextId => _editing
      ? 'edit:${widget.eventId}'
      : 'create:${widget.communityId ?? 'personal'}';
  String? get _actor =>
      _services.api.hasSession &&
          _services.session.isValidated &&
          _services.session.status == AuthStatus.signedIn
      ? _services.session.profileCacheOwner
      : null;
  bool get _ownsScope =>
      mounted &&
      !_retired &&
      _owner != null &&
      _owner == _actor &&
      _epoch == _services.api.credentialEpoch &&
      _session == _services.api.sessionGeneration;
  bool get _disabled =>
      _confirming || _saving || _loading || _reviewOnly || !_ownsScope;
  bool _current(int operation) => _ownsScope && operation == _operation;
  static const _editableVisibilities = {
    'PUBLIC',
    'FOLLOWERS',
    'FRIENDS',
    'PRIVATE',
  };
  bool get _visibilityEditable {
    if (!_editing) return widget.communityId == null;
    final event = _baseline;
    return event != null &&
        event.communityId == null &&
        _editableVisibilities.contains(event.visibility);
  }

  @override
  void didUpdateWidget(EventCreateScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.eventId == widget.eventId &&
        oldWidget.communityId == widget.communityId) {
      return;
    }
    _operation++;
    _scopeRevision.value++;
    _resetFields();
    setState(() {
      _baseline = null;
      _attemptId = null;
      _communityName = null;
      _loadError = null;
      _saving = false;
      _confirming = false;
      _reviewOnly = false;
      _draftChanged = false;
      _loading = _ownsScope;
    });
    if (_ownsScope) _initialize();
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _epoch = _services.api.credentialEpoch;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_sync);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _sync());
    _resetFields();
    _initialize();
  }

  void _resetFields() {
    _title.clear();
    _description.clear();
    _location.clear();
    _onlineUrl.clear();
    _startsAt = DateTime.now().add(const Duration(days: 1, hours: 1));
    _endsAt = null;
    _online = false;
    _visibility = widget.communityId == null ? 'PUBLIC' : 'COMMUNITY';
  }

  void _sync() {
    if (!mounted || _retired) return;
    final owner = _actor,
        epoch = _services.api.credentialEpoch,
        session = _services.api.sessionGeneration;
    if (_owner == null && owner != null) {
      _owner = owner;
      _epoch = epoch;
      _session = session;
      _initialize();
      return;
    }
    if (owner != _owner || session != _session) {
      _operation++;
      _scopeRevision.value++;
      _resetFields();
      setState(() {
        _retired = true;
        _saving = false;
        _confirming = false;
        _loading = false;
        _reviewOnly = false;
        _attemptId = null;
        _baseline = null;
        _communityName = null;
        _loadError = null;
      });
      return;
    }
    if (epoch == _epoch) return;
    _epoch = epoch;
    _operation++;
    _scopeRevision.value++;
    final attempted = _saving;
    setState(() {
      _saving = false;
      _confirming = false;
      if (attempted) _reviewOnly = true;
    });
    if (_editing || attempted || widget.communityId != null) {
      _initialize(preserveDraft: true);
    }
  }

  @override
  void dispose() {
    _services.session.removeListener(_sync);
    _credentials?.cancel();
    _scopeRevision.value++;
    _scopeRevision.dispose();
    _formScroll.dispose();
    _title.dispose();
    _description.dispose();
    _location.dispose();
    _onlineUrl.dispose();
    super.dispose();
  }

  static bool _sameTime(DateTime? a, DateTime? b) =>
      a == null ? b == null : b != null && a.isAtSameMomentAs(b);
  static bool _sameBaseline(Event a, Event b) =>
      a.id == b.id &&
      a.hostId == b.hostId &&
      a.title == b.title &&
      a.description == b.description &&
      _sameTime(a.startsAt, b.startsAt) &&
      _sameTime(a.endsAt, b.endsAt) &&
      a.timezone == b.timezone &&
      a.online == b.online &&
      a.onlineUrl == b.onlineUrl &&
      a.locationName == b.locationName &&
      a.visibility == b.visibility &&
      a.communityId == b.communityId &&
      a.pageId == b.pageId &&
      b.canManage &&
      b.state == 'SCHEDULED';

  void _populate(Event event) {
    _title.text = event.title;
    _description.text = event.description ?? '';
    _location.text = event.locationName ?? '';
    _onlineUrl.text = event.onlineUrl ?? '';
    _startsAt = event.startsAt.toLocal();
    _endsAt = event.endsAt?.toLocal();
    _online = event.online;
    _visibility = event.visibility;
  }

  void _overlay(Map<String, dynamic> payload) {
    if (payload.containsKey('title')) _title.text = payload['title'] as String;
    if (payload.containsKey('description')) {
      _description.text = payload['description'] as String? ?? '';
    }
    if (payload.containsKey('startsAt')) {
      _startsAt = DateTime.parse(payload['startsAt'] as String).toLocal();
    }
    if (payload.containsKey('endsAt')) {
      _endsAt = payload['endsAt'] == null
          ? null
          : DateTime.parse(payload['endsAt'] as String).toLocal();
    }
    if (payload.containsKey('online')) _online = payload['online'] as bool;
    if (!_editing || payload['relocate'] == true) {
      _onlineUrl.text = payload['onlineUrl'] as String? ?? '';
      _location.text = payload['locationName'] as String? ?? '';
    }
    if (payload.containsKey('visibility')) {
      _visibility = payload['visibility'] as String;
    }
  }

  Future<void> _initialize({bool preserveDraft = false}) async {
    if (!_ownsScope) return;
    final operation = ++_operation, owner = _owner!;
    setState(() {
      _loading = true;
      _loadError = null;
    });
    try {
      // Read only the current owner's local marker. Its payload is not painted
      // until the actual edit/community authorization is freshly confirmed.
      final review = await _services.store.readEventReview(
        _contextId,
        viewerId: owner,
      );
      if (!_current(operation)) return;
      _attemptId = review?['attemptId'] as String?;
      if (review != null) _reviewOnly = true;
      Event? fresh;
      String? community;
      if (_editing) {
        fresh = await _services.events.byIdExact(widget.eventId!);
        if (!_current(operation)) return;
        if (!fresh.canManage || fresh.state != 'SCHEDULED') {
          throw StateError('Event not currently editable');
        }
      } else if (widget.communityId != null) {
        community = await _services.events.eventCommunityName(
          widget.communityId!,
        );
        if (!_current(operation)) return;
      }
      final changed =
          preserveDraft &&
          fresh != null &&
          _baseline != null &&
          !_sameBaseline(_baseline!, fresh);
      if (!preserveDraft || review != null) {
        _resetFields();
        if (fresh != null) _populate(fresh);
      } else if (fresh != null && _baseline == null) {
        _populate(fresh);
      }
      if (review != null) _overlay(review['payload'] as Map<String, dynamic>);
      setState(() {
        _baseline = fresh;
        _communityName = community;
        _attemptId = review?['attemptId'] as String?;
        _reviewOnly = review != null || changed;
        _draftChanged = changed && review == null;
        _loading = false;
      });
      if (_reviewOnly) _revealReview(operation);
    } catch (error) {
      if (!_current(operation)) return;
      setState(() {
        _loadError = error;
        _loading = false;
      });
    }
  }

  void _revealReview(int operation) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_current(operation) && _reviewOnly && _formScroll.hasClients) {
        _formScroll.jumpTo(0);
      }
    });
  }

  Future<void> _pickDateTime({required bool isStart}) async {
    if (_disabled) return;
    final operation = _operation;
    final initial = isStart
        ? _startsAt
        : (_endsAt ?? _startsAt.add(const Duration(hours: 1)));
    final now = DateTime.now();
    final first = initial.isBefore(now.subtract(const Duration(days: 1)))
        ? initial
        : now.subtract(const Duration(days: 1));
    final last = now.add(const Duration(days: 730));
    final date = await showDatePicker(
      context: context,
      initialDate: initial,
      firstDate: first,
      lastDate: initial.isAfter(last) ? initial : last,
    );
    if (date == null || !mounted || !_current(operation) || _disabled) return;
    final time = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(initial),
    );
    if (time == null || !_current(operation) || _disabled) return;
    final combined = DateTime(
      date.year,
      date.month,
      date.day,
      time.hour,
      time.minute,
    );
    setState(() {
      if (isStart) {
        _startsAt = combined;
        if (_endsAt != null && !_endsAt!.isAfter(combined)) {
          _endsAt = combined.add(const Duration(hours: 1));
        }
      } else {
        _endsAt = combined;
      }
    });
  }

  String? _trim(String text) => text.trim().isEmpty ? null : text.trim();
  Map<String, Object?> _createPayload() => <String, Object?>{
    'title': _title.text.trim(),
    'startsAt': _startsAt.toUtc().toIso8601String(),
    'endsAt': _endsAt?.toUtc().toIso8601String(),
    'description': _trim(_description.text),
    'visibility': _visibility,
    'online': _online,
    'onlineUrl': _online ? _trim(_onlineUrl.text) : null,
    'locationName': _online ? null : _trim(_location.text),
    'timezone': eventZoneOffset(_startsAt),
    'communityId': widget.communityId,
  };

  Map<String, Object?> _editPayload(Event event) {
    final title = _title.text.trim(),
        description = _description.text.trim(),
        location = _location.text.trim(),
        onlineUrl = _onlineUrl.text.trim();
    final changes = <String, Object?>{};
    if (title != event.title) changes['title'] = title;
    if (description != (event.description ?? '').trim()) {
      changes['description'] = description;
    }
    if (!_sameTime(_startsAt, event.startsAt) ||
        !_sameTime(_endsAt, event.endsAt)) {
      changes['startsAt'] = _startsAt.toUtc().toIso8601String();
      changes['endsAt'] = _endsAt?.toUtc().toIso8601String();
      changes['timezone'] = eventZoneOffset(_startsAt);
    }
    if (_online != event.online ||
        (_online
            ? onlineUrl != (event.onlineUrl ?? '')
            : location != (event.locationName ?? ''))) {
      changes['relocate'] = true;
      changes['online'] = _online;
      if (_online) {
        changes['onlineUrl'] = onlineUrl;
      } else if (location.isNotEmpty) {
        changes['locationName'] = location;
      }
    }
    if (_visibility != event.visibility) changes['visibility'] = _visibility;
    return changes;
  }

  Future<bool> _confirmPrivateWidening(int operation) async {
    if (!_current(operation) || !_confirming) return false;
    final revision = _scopeRevision.value, l = L10n.of(context);
    final accepted = await showDialog<bool>(
      context: context,
      builder: (context) => ValueListenableBuilder<int>(
        valueListenable: _scopeRevision,
        builder: (context, currentRevision, _) {
          if (currentRevision != revision ||
              !_current(operation) ||
              !_confirming) {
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
            title: Text(l.eventPrivateWidenTitle),
            content: Text(l.eventPrivateWidenBody),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(context).pop(false),
                child: Text(l.actionCancel),
              ),
              FilledButton(
                onPressed: () => Navigator.of(context).pop(true),
                child: Text(l.eventPrivateWidenConfirm),
              ),
            ],
          );
        },
      ),
    );
    return accepted == true && _current(operation) && _confirming;
  }

  Future<Event?> _currentVisibilityBaseline(
    Event previous,
    int operation,
  ) async {
    try {
      final fresh = await _services.events.byIdExact(previous.id);
      if (!_current(operation)) return null;
      if (!fresh.canManage || fresh.state != 'SCHEDULED') {
        throw StateError('Event not currently editable');
      }
      if (!_sameBaseline(previous, fresh)) {
        // Current authorized event changed. Keep ordinary draft text locked
        // for review, but retire the old gated joining link.
        setState(() {
          _baseline = fresh;
          _onlineUrl.text = fresh.onlineUrl ?? '';
          _saving = false;
          _reviewOnly = true;
          _draftChanged = true;
        });
        _revealReview(operation);
        return null;
      }
      return fresh;
    } catch (error) {
      if (_current(operation)) {
        _resetFields();
        setState(() {
          _baseline = null;
          _saving = false;
          _loading = false;
          _loadError = error;
        });
      }
      return null;
    }
  }

  Future<void> _submit() async {
    if (_disabled || !(_formKey.currentState?.validate() ?? false)) return;
    final l10n = L10n.of(context), baseline = _baseline;
    if (_title.text.trim().length > 160 ||
        _description.text.trim().length > 5000 ||
        (!_online && _location.text.trim().length > 200)) {
      showMessage(context, l10n.eventCreateTextLimit, isError: true);
      return;
    }
    if (_editing && baseline == null) return;
    final payload = Map<String, Object?>.unmodifiable(
      _editing ? _editPayload(baseline!) : _createPayload(),
    );
    if (payload.isEmpty) {
      context.pop();
      return;
    }
    if (_editing &&
        payload.containsKey('visibility') &&
        (!_visibilityEditable ||
            !_editableVisibilities.contains(payload['visibility']))) {
      showMessage(context, l10n.eventDetailUnavailableBody, isError: true);
      return;
    }
    final now = DateTime.now();
    if (payload.containsKey('startsAt') &&
        (_startsAt.isBefore(now.subtract(const Duration(minutes: 5))) ||
            _startsAt.isAfter(now.add(const Duration(days: 730))) ||
            (_endsAt != null && !_endsAt!.isAfter(_startsAt)))) {
      showMessage(context, l10n.eventCreateTimeInvalid, isError: true);
      return;
    }
    final operation = ++_operation,
        owner = _owner!,
        contextId = _contextId,
        storageGeneration = _services.store.privatePageGeneration,
        attempt =
            'event-${DateTime.now().microsecondsSinceEpoch.toRadixString(36)}-${Random.secure().nextInt(1 << 32).toRadixString(36)}-${Random.secure().nextInt(1 << 32).toRadixString(36)}';
    final widening =
        _editing &&
        payload.containsKey('visibility') &&
        baseline?.visibility == 'PRIVATE' &&
        payload['visibility'] != 'PRIVATE';
    setState(() {
      _confirming = widening;
      _saving = !widening;
    });
    var mutationBaseline = baseline;
    if (_editing && payload.containsKey('visibility')) {
      if (widening) {
        final accepted = await _confirmPrivateWidening(operation);
        if (!_current(operation)) return;
        setState(() {
          _confirming = false;
          _saving = accepted;
        });
        if (!accepted) return;
      }
      if (!_current(operation)) return;
      mutationBaseline = await _currentVisibilityBaseline(baseline!, operation);
      if (mutationBaseline == null || !_current(operation)) return;
    }
    bool reserved;
    try {
      reserved = await _services.store.reserveEventReview(
        contextId,
        attempt,
        payload,
        viewerId: owner,
        generation: storageGeneration,
      );
    } catch (_) {
      if (mounted && _current(operation)) {
        setState(() => _saving = false);
        showMessage(context, l10n.eventEditorDraftUnavailable, isError: true);
      }
      return;
    }
    if (!_current(operation)) {
      if (reserved) {
        // No dispatch occurred. Only the exact local token may be cleared.
        await _services.store
            .clearEventReview(
              contextId,
              attempt,
              viewerId: owner,
              generation: storageGeneration,
            )
            .catchError((_) => false);
      }
      return;
    }
    if (!reserved) {
      setState(() => _saving = false);
      await _initialize(preserveDraft: true);
      if (mounted && _ownsScope && !_reviewOnly && _loadError == null) {
        showMessage(context, l10n.eventEditorDraftUnavailable, isError: true);
      }
      return;
    }
    _attemptId = attempt;
    try {
      final event = _editing
          ? await _services.events.update(mutationBaseline!, payload)
          : await _services.events.create(payload, owner: owner);
      if (!mounted || !_current(operation)) return;
      // Current exact receipt known. Queue local cleanup and deliver it
      // synchronously in this scope; no asynchronous navigation gap.
      unawaited(
        _services.store
            .clearEventReview(
              contextId,
              attempt,
              viewerId: owner,
              generation: storageGeneration,
            )
            .then<void>((_) {})
            .catchError((_) {}),
      );
      showMessage(
        context,
        _editing ? l10n.eventEditSaved : l10n.eventCreateCreated,
      );
      if (_editing) {
        context.pop(event);
      } else {
        context.pushReplacement('/e/${event.id}');
      }
    } catch (_) {
      if (!_current(operation)) return;
      setState(() {
        _saving = false;
        _reviewOnly = true;
        _draftChanged = false;
      });
      _revealReview(operation);
    }
  }

  void _openReview() {
    if (!_ownsScope || !_reviewOnly || _saving) return;
    if (_editing) {
      context.push('/e/${widget.eventId}');
    } else {
      context.push('/events?tab=mine');
    }
  }

  Future<void> _discardReview() async {
    if (!_ownsScope || !_reviewOnly || _saving) return;
    final operation = _operation,
        owner = _owner!,
        contextId = _contextId,
        attempt = _attemptId,
        generation = _services.store.privatePageGeneration,
        l10n = L10n.of(context);
    final confirmed = await confirmDestructive(
      context,
      title: l10n.eventEditorDiscardReview,
      message: l10n.eventEditorDiscardReviewBody,
      confirmLabel: l10n.eventEditorDiscardReview,
    );
    if (!confirmed || !mounted || !_current(operation)) return;
    if (attempt != null) {
      bool cleared = false;
      try {
        cleared = await _services.store.clearEventReview(
          contextId,
          attempt,
          viewerId: owner,
          generation: generation,
        );
      } catch (_) {}
      if (!mounted || !_current(operation)) return;
      if (!cleared) {
        showMessage(context, l10n.stateErrorGeneric, isError: true);
        return;
      }
    }
    _attemptId = null;
    _reviewOnly = false;
    await _initialize();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final locale = Localizations.localeOf(context).toLanguageTag();
    // COMMUNITY always keeps its exact container; the personal PRIVATE
    // option uses the current native invitation flow after saving.
    final inCommunity = !_editing && widget.communityId != null;
    final visibilityEditable = _visibilityEditable;

    return Scaffold(
      appBar: AppBar(
        title: Text(_editing ? l10n.eventEditTitle : l10n.eventsCreate),
        actions: [
          Padding(
            padding: const EdgeInsets.all(Space.x8),
            child: FilledButton(
              onPressed: _disabled || _loadError != null ? null : _submit,
              style: FilledButton.styleFrom(minimumSize: const Size(64, 36)),
              child: _saving
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : Text(
                      _editing
                          ? l10n.eventEditSave
                          : l10n.communityCreateSubmit,
                    ),
            ),
          ),
        ],
      ),
      body: !_ownsScope
          ? EmptyStateView(
              title: l10n.eventDetailUnavailableTitle,
              message: l10n.deleteAccountScreenSessionChanged,
              icon: Icons.event_busy_outlined,
            )
          : _loading
          ? const LoadingState()
          : _loadError != null
          ? Column(
              children: [
                Expanded(
                  child: ErrorStateView(
                    error: _loadError!,
                    onRetry: () => _initialize(preserveDraft: true),
                  ),
                ),
                if (_attemptId != null && _reviewOnly)
                  TextButton(
                    onPressed: _discardReview,
                    child: Text(l10n.eventEditorDiscardReview),
                  ),
              ],
            )
          : Form(
              key: _formKey,
              child: ListView(
                controller: _formScroll,
                padding: const EdgeInsets.all(Space.x16),
                children: [
                  if (_reviewOnly) ...[
                    NoticeBanner(
                      message: _draftChanged
                          ? l10n.eventEditorChanged
                          : l10n.eventEditorReviewRequired,
                      icon: Icons.info_outline,
                      tone: NoticeTone.warning,
                    ),
                    Wrap(
                      spacing: Space.x8,
                      children: [
                        TextButton(
                          onPressed: _openReview,
                          child: Text(l10n.eventEditorReviewServer),
                        ),
                        TextButton(
                          onPressed: _discardReview,
                          child: Text(l10n.eventEditorDiscardReview),
                        ),
                      ],
                    ),
                  ],
                  TextFormField(
                    controller: _title,
                    maxLength: 160,
                    enabled: !_disabled,
                    textCapitalization: TextCapitalization.sentences,
                    decoration: InputDecoration(
                      labelText: l10n.eventCreateTitleLabel,
                      counterText: '',
                    ),
                    validator: (value) => (value?.trim().isEmpty ?? true)
                        ? l10n.eventCreateTitleRequired
                        : null,
                  ),
                  const SizedBox(height: Space.x16),
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    leading: const Icon(Icons.schedule),
                    title: Text(l10n.eventCreateStarts),
                    subtitle: Text(
                      _format(_startsAt, locale),
                      style: TextStyle(color: colors.textMuted, fontSize: 12),
                    ),
                    trailing: const Icon(Icons.edit_outlined, size: 18),
                    onTap: _disabled
                        ? null
                        : () => _pickDateTime(isStart: true),
                  ),
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    leading: const Icon(Icons.schedule_outlined),
                    title: Text(l10n.eventCreateEnds),
                    subtitle: Text(
                      _endsAt == null
                          ? l10n.communitySettingsNotSet
                          : _format(_endsAt!, locale),
                      style: TextStyle(color: colors.textMuted, fontSize: 12),
                    ),
                    trailing: _endsAt == null
                        ? const Icon(Icons.add, size: 18)
                        : IconButton(
                            onPressed: _disabled
                                ? null
                                : () => setState(() => _endsAt = null),
                            icon: const Icon(Icons.close, size: 18),
                            tooltip: l10n.eventCreateClear,
                          ),
                    onTap: _disabled
                        ? null
                        : () => _pickDateTime(isStart: false),
                  ),
                  const Divider(height: Space.x24),
                  SwitchListTile(
                    value: _online,
                    onChanged: _disabled
                        ? null
                        : (value) => setState(() => _online = value),
                    title: Text(l10n.eventCreateOnline),
                    contentPadding: EdgeInsets.zero,
                  ),
                  if (_online)
                    TextFormField(
                      key: const Key('event-online-join-link'),
                      controller: _onlineUrl,
                      enabled: !_disabled,
                      keyboardType: TextInputType.url,
                      maxLength: 500,
                      decoration: InputDecoration(
                        labelText: l10n.eventsJoinLink,
                        helperText: l10n.eventCreateJoinLinkHelper,
                      ),
                      validator: (value) {
                        final text = value?.trim() ?? '';
                        return Event.safeOnlineUrl(text)
                            ? null
                            : l10n.eventCreateLinkInvalid;
                      },
                    )
                  else
                    TextFormField(
                      controller: _location,
                      maxLength: 200,
                      enabled: !_disabled,
                      decoration: InputDecoration(
                        labelText: l10n.eventCreateWhere,
                        counterText: '',
                      ),
                    ),
                  const SizedBox(height: Space.x16),
                  TextFormField(
                    controller: _description,
                    maxLines: 4,
                    maxLength: 5000,
                    enabled: !_disabled,
                    textCapitalization: TextCapitalization.sentences,
                    decoration: InputDecoration(
                      labelText: l10n.eventCreateDetails,
                      alignLabelWithHint: true,
                    ),
                  ),
                  const SizedBox(height: Space.x16),
                  if (inCommunity)
                    Container(
                      key: const Key('event-create-community'),
                      padding: const EdgeInsets.all(Space.x12),
                      decoration: BoxDecoration(
                        color: colors.surfaceSunken,
                        borderRadius: BorderRadius.circular(Radii.md),
                      ),
                      child: Row(
                        children: [
                          Icon(
                            Icons.groups_outlined,
                            size: 18,
                            color: colors.textMuted,
                          ),
                          const SizedBox(width: Space.x8),
                          Expanded(
                            child: Text(
                              _communityName == null || _communityName!.isEmpty
                                  ? l10n.eventCreateInCommunity
                                  : l10n.eventCreateInNamedCommunity(
                                      _communityName!,
                                    ),
                              style: TextStyle(
                                color: colors.textMuted,
                                fontSize: 13,
                                height: 1.4,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  if (visibilityEditable) ...[
                    Text(
                      l10n.communitySettingsVisibility,
                      style: TextStyle(
                        color: colors.textSubtle,
                        fontSize: 11,
                        fontWeight: FontWeight.w600,
                        letterSpacing: 0.6,
                      ),
                    ),
                    // The invitation list belongs to the confirmed event, not
                    // this draft. Creating or editing PRIVATE never sends invites.
                    RadioGroup<String>(
                      groupValue: _visibility,
                      onChanged: (value) {
                        if (_disabled) return;
                        setState(() => _visibility = value ?? _visibility);
                      },
                      child: Column(
                        children: [
                          for (final option in [
                            (
                              'PUBLIC',
                              l10n.communitySettingsVisibilityPublic,
                              l10n.eventCreatePublicBody,
                            ),
                            (
                              'FOLLOWERS',
                              l10n.profileFollowers,
                              l10n.eventCreateFollowersBody,
                            ),
                            (
                              'FRIENDS',
                              l10n.profileFriends,
                              l10n.eventCreateFriendsBody,
                            ),
                            (
                              'PRIVATE',
                              l10n.communitySettingsVisibilityPrivate,
                              l10n.eventCreatePrivateBody,
                            ),
                          ])
                            RadioListTile<String>(
                              value: option.$1,
                              enabled: !_disabled,
                              title: Text(option.$2),
                              subtitle: Text(option.$3),
                              contentPadding: EdgeInsets.zero,
                              dense: true,
                            ),
                        ],
                      ),
                    ),
                  ],
                  const SizedBox(height: Space.x24),
                  Text(
                    l10n.eventCreateTimezoneNote(DateTime.now().timeZoneName),
                    style: TextStyle(
                      color: colors.textSubtle,
                      fontSize: 12,
                      height: 1.4,
                    ),
                  ),
                ],
              ),
            ),
    );
  }

  /// Date and time in the viewer's locale, e.g. "31 Aug 2026, 8:00 PM".
  static String _format(DateTime when, String locale) =>
      DateFormat.yMMMd(locale).add_jm().format(when);
}

/// Deep links carry only the selected event identifier. The form reads the
/// current manager projection before exposing any gated edit field.
class EventEditLoader extends StatelessWidget {
  const EventEditLoader({super.key, required this.eventId});
  final String eventId;
  @override
  Widget build(BuildContext context) =>
      EventCreateScreen(key: ValueKey(eventId), eventId: eventId);
}
