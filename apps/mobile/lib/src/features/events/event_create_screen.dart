import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/event.dart';
import '../../services/services.dart';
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
  const EventCreateScreen({super.key, this.existing, this.communityId, this.communityName});

  /// The event to edit, or null to create one.
  final Event? existing;

  /// Creating inside a community (`/events/new?community=<id>`, as the web links it): the event is created with
  /// `COMMUNITY` visibility and this `communityId`, which the server requires together — it refuses either one
  /// without the other, and refuses a non-member.
  final String? communityId;

  /// Shown so the host can see where the event is going. Display only; may be null on a deep link.
  final String? communityName;

  @override
  State<EventCreateScreen> createState() => _EventCreateScreenState();
}

class _EventCreateScreenState extends State<EventCreateScreen> {
  final _formKey = GlobalKey<FormState>();
  final _title = TextEditingController();
  final _description = TextEditingController();
  final _location = TextEditingController();
  final _onlineUrl = TextEditingController();

  DateTime _startsAt = DateTime.now().add(const Duration(days: 1, hours: 1));
  DateTime? _endsAt;
  bool _online = false;
  String _visibility = 'PUBLIC';
  bool _saving = false;

  bool get _editing => widget.existing != null;

  @override
  void initState() {
    super.initState();
    if (widget.existing == null && widget.communityId != null) _visibility = 'COMMUNITY';
    final event = widget.existing;
    if (event != null) {
      _title.text = event.title;
      _description.text = event.description ?? '';
      _location.text = event.locationName ?? '';
      _onlineUrl.text = event.onlineUrl ?? '';
      _startsAt = event.startsAt.toLocal();
      _endsAt = event.endsAt?.toLocal();
      _online = event.online;
      _visibility = event.visibility;
    }
  }

  @override
  void dispose() {
    _title.dispose();
    _description.dispose();
    _location.dispose();
    _onlineUrl.dispose();
    super.dispose();
  }

  Future<void> _pickDateTime({required bool isStart}) async {
    final initial = isStart ? _startsAt : (_endsAt ?? _startsAt.add(const Duration(hours: 1)));
    final date = await showDatePicker(
      context: context,
      initialDate: initial,
      firstDate: DateTime.now().subtract(const Duration(days: 1)),
      lastDate: DateTime.now().add(const Duration(days: 730)),
    );
    if (date == null || !mounted) return;
    final time = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(initial),
    );
    if (time == null || !mounted) return;

    final combined = DateTime(date.year, date.month, date.day, time.hour, time.minute);
    setState(() {
      if (isStart) {
        _startsAt = combined;
        // Keeping an end before the start would be rejected server-side; nudging it is friendlier than a
        // validation error the user has to go and fix.
        if (_endsAt != null && !_endsAt!.isAfter(combined)) {
          _endsAt = combined.add(const Duration(hours: 1));
        }
      } else {
        _endsAt = combined;
      }
    });
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    if (_editing) return _submitEdit();
    final l10n = L10n.of(context);
    setState(() => _saving = true);
    try {
      final event = await NexoraScope.of(context).events.create(
            title: _title.text.trim(),
            startsAt: _startsAt,
            endsAt: _endsAt,
            description: _description.text.trim().isEmpty ? null : _description.text.trim(),
            visibility: _visibility,
            communityId: _editing ? null : widget.communityId,
            online: _online,
            onlineUrl: _online && _onlineUrl.text.trim().isNotEmpty
                ? _onlineUrl.text.trim()
                : null,
            locationName: !_online && _location.text.trim().isNotEmpty
                ? _location.text.trim()
                : null,
            // The device's offset at the start, so other viewers see the host's intent. See eventZoneOffset.
            timezone: eventZoneOffset(_startsAt),
          );
      if (!mounted) return;
      context.pushReplacement('/e/${event.id}');
      showMessage(context, l10n.eventCreateCreated);
    } catch (error) {
      if (!mounted) return;
      setState(() => _saving = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _submitEdit() async {
    final event = widget.existing!;
    final l10n = L10n.of(context);
    final title = _title.text.trim();
    final description = _description.text.trim();
    final location = _location.text.trim();
    final onlineUrl = _onlineUrl.text.trim();
    final changes = <String, Object?>{};
    if (title != event.title) changes['title'] = title;
    // An empty string clears the description server-side (trimmed to null); an absent key means "leave it".
    if (description != (event.description ?? '').trim()) changes['description'] = description;
    final startChanged = !_startsAt.isAtSameMomentAs(event.startsAt.toLocal());
    final endChanged =
        _endsAt?.millisecondsSinceEpoch != event.endsAt?.toLocal().millisecondsSinceEpoch;
    if (startChanged || endChanged) {
      // Rescheduling takes the pair together, so a moved start keeps (or clears) its end deliberately.
      changes['startsAt'] = _startsAt.toUtc().toIso8601String();
      changes['endsAt'] = _endsAt?.toUtc().toIso8601String();
      changes['timezone'] = eventZoneOffset(_startsAt);
    }
    final venueChanged = _online != event.online ||
        (_online ? onlineUrl != (event.onlineUrl ?? '') : location != (event.locationName ?? ''));
    if (venueChanged) {
      changes['relocate'] = true;
      changes['online'] = _online;
      if (_online && onlineUrl.isNotEmpty) changes['onlineUrl'] = onlineUrl;
      if (!_online && location.isNotEmpty) changes['locationName'] = location;
    }
    if (_visibility != event.visibility) changes['visibility'] = _visibility;
    if (changes.isEmpty) {
      context.pop();
      return;
    }
    setState(() => _saving = true);
    try {
      final updated = await NexoraScope.of(context).events.update(event.id, changes);
      if (!mounted) return;
      showMessage(context, l10n.eventEditSaved);
      context.pop(updated);
    } catch (error) {
      if (!mounted) return;
      setState(() => _saving = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final locale = Localizations.localeOf(context).toLanguageTag();
    // Visibility is editable only among the three this form offers. A COMMUNITY or PRIVATE event keeps its audience
    // here, because changing it needs the container or guest list those modes depend on.
    final inCommunity = !_editing && widget.communityId != null;
    final visibilityEditable =
        !inCommunity && (!_editing || const {'PUBLIC', 'FOLLOWERS', 'FRIENDS'}.contains(_visibility));

    return Scaffold(
      appBar: AppBar(
        title: Text(_editing ? l10n.eventEditTitle : l10n.eventsCreate),
        actions: [
          Padding(
            padding: const EdgeInsets.all(Space.x8),
            child: FilledButton(
              onPressed: _saving ? null : _submit,
              style: FilledButton.styleFrom(minimumSize: const Size(64, 36)),
              child: _saving
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                    )
                  : Text(_editing ? l10n.eventEditSave : l10n.communityCreateSubmit),
            ),
          ),
        ],
      ),
      body: Form(
        key: _formKey,
        child: ListView(
          padding: const EdgeInsets.all(Space.x16),
          children: [
            TextFormField(
              controller: _title,
              maxLength: 120,
              enabled: !_saving,
              textCapitalization: TextCapitalization.sentences,
              decoration: InputDecoration(labelText: l10n.eventCreateTitleLabel, counterText: ''),
              validator: (value) =>
                  (value?.trim().isEmpty ?? true) ? l10n.eventCreateTitleRequired : null,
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
              onTap: _saving ? null : () => _pickDateTime(isStart: true),
            ),
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.schedule_outlined),
              title: Text(l10n.eventCreateEnds),
              subtitle: Text(
                _endsAt == null ? l10n.communitySettingsNotSet : _format(_endsAt!, locale),
                style: TextStyle(color: colors.textMuted, fontSize: 12),
              ),
              trailing: _endsAt == null
                  ? const Icon(Icons.add, size: 18)
                  : IconButton(
                      onPressed: () => setState(() => _endsAt = null),
                      icon: const Icon(Icons.close, size: 18),
                      tooltip: l10n.eventCreateClear,
                    ),
              onTap: _saving ? null : () => _pickDateTime(isStart: false),
            ),
            const Divider(height: Space.x24),
            SwitchListTile(
              value: _online,
              onChanged: _saving ? null : (value) => setState(() => _online = value),
              title: Text(l10n.eventCreateOnline),
              contentPadding: EdgeInsets.zero,
            ),
            if (_online)
              TextFormField(
                controller: _onlineUrl,
                enabled: !_saving,
                keyboardType: TextInputType.url,
                decoration: InputDecoration(
                  labelText: l10n.eventsJoinLink,
                  helperText: l10n.eventCreateJoinLinkHelper,
                ),
                validator: (value) {
                  final text = value?.trim() ?? '';
                  if (text.isEmpty) return null;
                  final uri = Uri.tryParse(text);
                  if (uri == null || !uri.hasScheme) return l10n.eventCreateLinkInvalid;
                  return null;
                },
              )
            else
              TextFormField(
                controller: _location,
                maxLength: 160,
                enabled: !_saving,
                decoration: InputDecoration(labelText: l10n.eventCreateWhere, counterText: ''),
              ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _description,
              maxLines: 4,
              maxLength: 2000,
              enabled: !_saving,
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
                    Icon(Icons.groups_outlined, size: 18, color: colors.textMuted),
                    const SizedBox(width: Space.x8),
                    Expanded(
                      child: Text(
                        widget.communityName == null || widget.communityName!.isEmpty
                            ? l10n.eventCreateInCommunity
                            : l10n.eventCreateInNamedCommunity(widget.communityName!),
                        style: TextStyle(color: colors.textMuted, fontSize: 13, height: 1.4),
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
            // Only the three that need no extra picker. COMMUNITY needs a container and PRIVATE needs an
            // invite list, so offering them here would produce an event nobody can be added to.
            RadioGroup<String>(
              groupValue: _visibility,
              onChanged: (value) {
                if (_saving) return;
                setState(() => _visibility = value ?? _visibility);
              },
              child: Column(
                children: [
                  for (final option in [
                    ('PUBLIC', l10n.communitySettingsVisibilityPublic, l10n.eventCreatePublicBody),
                    ('FOLLOWERS', l10n.profileFollowers, l10n.eventCreateFollowersBody),
                    ('FRIENDS', l10n.profileFriends, l10n.eventCreateFriendsBody),
                  ])
                    RadioListTile<String>(
                      value: option.$1,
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
              style: TextStyle(color: colors.textSubtle, fontSize: 12, height: 1.4),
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

/// `/e/:id/edit` reached without the event in hand (a deep link, a restored route): fetches it, then shows the
/// edit form. Someone who cannot manage it, or an event that is no longer scheduled, gets a notice rather than a
/// form whose save would be refused.
class EventEditLoader extends StatefulWidget {
  const EventEditLoader({super.key, required this.eventId});

  final String eventId;

  @override
  State<EventEditLoader> createState() => _EventEditLoaderState();
}

class _EventEditLoaderState extends State<EventEditLoader> {
  Future<Event>? _event;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _event ??= NexoraScope.of(context).events.byId(widget.eventId);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return FutureBuilder<Event>(
      future: _event,
      builder: (context, snapshot) {
        final event = snapshot.data;
        if (snapshot.hasError) {
          return Scaffold(
            appBar: AppBar(title: Text(l10n.eventEditTitle)),
            body: ErrorStateView(
              error: snapshot.error!,
              onRetry: () => setState(
                  () => _event = NexoraScope.of(context).events.byId(widget.eventId)),
            ),
          );
        }
        if (event == null) {
          return Scaffold(appBar: AppBar(title: Text(l10n.eventEditTitle)), body: const LoadingState());
        }
        if (!event.canManage || event.state != 'SCHEDULED') {
          return Scaffold(
            appBar: AppBar(title: Text(l10n.eventEditTitle)),
            body: EmptyStateView(
              title: l10n.eventDetailUnavailableTitle,
              message: l10n.eventDetailUnavailableBody,
              icon: Icons.event_busy_outlined,
            ),
          );
        }
        return EventCreateScreen(existing: event);
      },
    );
  }
}
