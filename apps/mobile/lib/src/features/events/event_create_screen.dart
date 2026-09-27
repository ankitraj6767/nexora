import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// Creates an event.
///
/// Times are entered in the device's local zone and sent as UTC, with the device zone reported alongside —
/// so an attendee in another country sees the right local time rather than the host's numbers.
///
/// Location is a place *name* rather than coordinates. Coordinates are rounded to about 110 m server-side
/// because "where I will be at 8pm on Friday" is the most sensitive thing this product publishes, and
/// asking for a precise pin on a phone would invite exactly that precision.
class EventCreateScreen extends StatefulWidget {
  const EventCreateScreen({super.key});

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
    final l10n = L10n.of(context);
    setState(() => _saving = true);
    try {
      final event = await NexoraScope.of(context).events.create(
            title: _title.text.trim(),
            startsAt: _startsAt,
            endsAt: _endsAt,
            description: _description.text.trim().isEmpty ? null : _description.text.trim(),
            visibility: _visibility,
            online: _online,
            onlineUrl: _online && _onlineUrl.text.trim().isNotEmpty
                ? _onlineUrl.text.trim()
                : null,
            locationName: !_online && _location.text.trim().isNotEmpty
                ? _location.text.trim()
                : null,
            // The device's own zone, so the server can render the host's intent for other viewers.
            timezone: DateTime.now().timeZoneName,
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

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final locale = Localizations.localeOf(context).toLanguageTag();

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.eventsCreate),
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
                  : Text(l10n.communityCreateSubmit),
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
