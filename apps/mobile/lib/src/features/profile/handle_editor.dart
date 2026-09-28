import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/handle.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';
import '../../widgets/states.dart';

/// Registration's handle rule, checked locally so an obviously invalid handle costs no rate-limited request.
final RegExp _handleShape = RegExp(r'^[A-Za-z0-9._]{3,24}$');

/// Changing the account's handle: `GET /users/handles/{h}/availability` as the person types, then
/// `PATCH /users/me/handle`.
///
/// The availability check is rate limited (30 an hour) so it is debounced and skipped for anything the
/// local shape check already rules out. The server's answer is shown as it gives it — taken, invalid, your
/// current handle, or a cooldown until a date — with its suggestions as one-tap choices. A change is
/// audited, sends a security alert, and holds the old handle for 30 days, which is said before saving.
class HandleEditor extends StatefulWidget {
  const HandleEditor({super.key, this.onChanged});

  /// Called after the server accepted a new handle.
  final ValueChanged<HandleChanged>? onChanged;

  @override
  State<HandleEditor> createState() => _HandleEditorState();
}

class _HandleEditorState extends State<HandleEditor> {
  late final TextEditingController _handle;
  Timer? _debounce;
  int _seq = 0;
  HandleAvailability? _availability;
  bool _checking = false;
  bool _saving = false;
  String? _error;

  String get _current => NexoraScope.of(context).session.me?.handle ?? '';

  /// Whether the typed handle has been confirmed free and differs from the current one.
  bool get _canSave {
    final availability = _availability;
    if (_saving || availability == null || !availability.available) return false;
    if (availability.handle != _normalised) return false;
    final next = availability.nextChangeAt;
    // Inside the cooldown the server answers 422; the date is shown instead of a button that must fail.
    return next == null || !next.isAfter(DateTime.now());
  }

  String get _normalised => _handle.text.trim().replaceFirst(RegExp(r'^@'), '').toLowerCase();

  @override
  void initState() {
    super.initState();
    _handle = TextEditingController(text: NexoraScope.of(context).session.me?.handle ?? '');
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _handle.dispose();
    super.dispose();
  }

  void _onChanged(String _) {
    _debounce?.cancel();
    final value = _normalised;
    setState(() {
      _availability = null;
      _error = null;
    });
    if (value.isEmpty || value == _current.toLowerCase() || !_handleShape.hasMatch(value)) return;
    _debounce = Timer(const Duration(milliseconds: 600), () => _check(value));
  }

  Future<void> _check(String value) async {
    final seq = ++_seq;
    setState(() => _checking = true);
    try {
      final result = await NexoraScope.of(context).profiles.handleAvailability(value);
      if (!mounted || seq != _seq) return;
      setState(() {
        _availability = result;
        _checking = false;
      });
    } catch (error) {
      if (!mounted || seq != _seq) return;
      setState(() {
        _checking = false;
        _error = describeError(error);
      });
    }
  }

  void _useSuggestion(String suggestion) {
    _handle.text = suggestion;
    _onChanged(suggestion);
  }

  Future<void> _save() async {
    if (!_canSave) return;
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final changed = await services.profiles.changeHandle(_normalised);
      await services.session.refreshProfile();
      if (!mounted) return;
      setState(() {
        _saving = false;
        _availability = null;
      });
      showMessage(context, l10n.handleChanged(changed.handle));
      widget.onChanged?.call(changed);
    } on ApiException catch (error) {
      // The server's words: a cooldown (CONTACT_CHANGE_TOO_SOON), a race with somebody else, a rate limit.
      if (!mounted) return;
      setState(() {
        _saving = false;
        _error = error.message;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _error = describeError(error);
      });
    }
  }

  String? _status(L10n l10n) {
    final value = _normalised;
    if (value.isEmpty) return null;
    if (value == _current.toLowerCase()) return l10n.handleCurrent;
    if (!_handleShape.hasMatch(value)) return l10n.handleRules;
    final availability = _availability;
    if (availability == null) return _checking ? l10n.handleChecking : null;
    final next = availability.nextChangeAt;
    if (next != null && next.isAfter(DateTime.now())) {
      return l10n.handleCooldown(dateTimeOf(context, next));
    }
    if (availability.available) return l10n.handleAvailable(availability.handle);
    return switch (availability.reason) {
      'TAKEN' => l10n.handleTaken,
      'CURRENT' => l10n.handleCurrent,
      _ => l10n.handleRules,
    };
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final availability = _availability;
    final status = _status(l10n);
    final good = _canSave;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          key: const Key('handle-field'),
          controller: _handle,
          enabled: !_saving,
          autocorrect: false,
          enableSuggestions: false,
          maxLength: 24,
          onChanged: _onChanged,
          decoration: InputDecoration(
            labelText: l10n.handleLabel,
            prefixText: '@',
            counterText: '',
            suffixIcon: _checking
                ? const Padding(
                    padding: EdgeInsets.all(Space.x12),
                    child: SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
                  )
                : good
                    ? Icon(Icons.check_circle, color: colors.success, semanticLabel: l10n.handleAvailableShort)
                    : null,
          ),
        ),
        if (status != null)
          Padding(
            padding: const EdgeInsetsDirectional.only(top: Space.x6),
            child: Semantics(
              liveRegion: true,
              child: Text(status, style: TextStyle(color: good ? colors.success : colors.textMuted, fontSize: 12)),
            ),
          ),
        if (availability != null && !availability.available && availability.suggestions.isNotEmpty) ...[
          const SizedBox(height: Space.x8),
          Wrap(
            spacing: Space.x8,
            runSpacing: Space.x4,
            children: [
              for (final suggestion in availability.suggestions.take(5))
                ActionChip(
                  label: Text('@$suggestion'),
                  onPressed: _saving ? null : () => _useSuggestion(suggestion),
                  materialTapTargetSize: MaterialTapTargetSize.padded,
                ),
            ],
          ),
        ],
        if (_error != null)
          Padding(
            padding: const EdgeInsetsDirectional.only(top: Space.x8),
            child: Semantics(liveRegion: true, child: Text(_error!, style: TextStyle(color: colors.danger))),
          ),
        const SizedBox(height: Space.x12),
        Text(l10n.handleChangeNote, style: TextStyle(color: colors.textSubtle, fontSize: 12, height: 1.4)),
        const SizedBox(height: Space.x16),
        FilledButton(
          key: const Key('handle-save'),
          onPressed: _canSave ? _save : null,
          style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
          child: _saving
              ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
              : Text(l10n.handleSave),
        ),
      ],
    );
  }
}

/// `/settings/username`: the handle editor on its own screen, reached from Edit profile.
class HandleScreen extends StatelessWidget {
  const HandleScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.handleTitle)),
      body: ListView(
        padding: const EdgeInsetsDirectional.all(Space.x16),
        children: [
          HandleEditor(onChanged: (_) => Navigator.of(context).maybePop()),
        ],
      ),
    );
  }
}
