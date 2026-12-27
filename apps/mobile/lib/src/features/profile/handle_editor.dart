import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/handle.dart';
import '../../models/profile.dart';
import '../../services/session_controller.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';
import '../../widgets/states.dart';

/// Changing the account's handle: `GET /users/handles/{h}/availability` as the person types, then
/// `PATCH /users/me/handle`.
///
/// The availability check is rate limited (30 an hour) so it is debounced and skipped for anything the
/// local shape check already rules out. The server's answer is shown as it gives it — taken, invalid, your
/// current handle, or a cooldown until a date — with its suggestions as one-tap choices. A change is
/// audited, sends a security alert, and holds the old handle for 30 days, which is said before saving.
class HandleEditor extends StatefulWidget {
  const HandleEditor({
    super.key,
    this.onChanged,
    this.active = true,
    this.scopeCurrent,
    this.onAttempting,
  });

  /// Called after the server accepted a new handle.
  final ValueChanged<HandleChanged>? onChanged;
  final bool active;
  final bool Function()? scopeCurrent;
  final ValueChanged<bool>? onAttempting;

  @override
  State<HandleEditor> createState() => _HandleEditorState();
}

class _HandleEditorState extends State<HandleEditor> {
  final _handle = TextEditingController();
  late final Services _services;
  late final String? _owner;
  late final int _session;
  late int _epoch;
  StreamSubscription<void>? _credentials;
  Timer? _debounce;
  int _seq = 0;
  HandleAvailability? _availability;
  HandleChanged? _confirmed;
  String? _current;
  bool _checking = false,
      _saving = false,
      _preparing = false,
      _attempted = false,
      _review = false,
      _retired = false;
  String? _error;

  String? get _actor =>
      _services.api.hasSession &&
          _services.session.isValidated &&
          _services.session.status == AuthStatus.signedIn
      ? _services.session.profileCacheOwner
      : null;
  bool get _owns =>
      mounted &&
      !_retired &&
      _owner != null &&
      _actor == _owner &&
      _session == _services.api.sessionGeneration &&
      _epoch == _services.api.credentialEpoch;
  bool get _active =>
      _owns && widget.active && (widget.scopeCurrent?.call() ?? true);
  bool _currentOperation(int seq) => _active && seq == _seq;
  bool get _editable =>
      _active && !_saving && !_preparing && !_review && _current != null;
  String get _normalised => normaliseHandleInput(_handle.text);

  bool get _canSave {
    final availability = _availability;
    if (!_editable ||
        availability == null ||
        !availability.available ||
        availability.handle != _normalised ||
        _normalised == _current) {
      return false;
    }
    final next = availability.nextChangeAt;
    return next == null || !next.isAfter(DateTime.now());
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _session = _services.api.sessionGeneration;
    _epoch = _services.api.credentialEpoch;
    _services.session.addListener(_sync);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _sync());
    if (_active) _prepare();
  }

  @override
  void didUpdateWidget(HandleEditor oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.active && !widget.active) {
      _reset();
    } else if (!oldWidget.active && widget.active && _active) {
      _prepare();
    }
  }

  void _reset({bool preserveConfirmed = false}) {
    final pending = _attempted && _saving;
    _seq++;
    _debounce?.cancel();
    _handle.clear();
    _current = null;
    _availability = null;
    if (!preserveConfirmed) _confirmed = null;
    _checking = _saving = _preparing = _attempted = _review = false;
    _error = null;
    if (pending) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && !(_attempted && _saving)) {
          widget.onAttempting?.call(false);
        }
      });
    }
  }

  void _sync() {
    if (!mounted || _retired) return;
    if (_actor != _owner || _services.api.sessionGeneration != _session) {
      _reset();
      setState(() => _retired = true);
      return;
    }
    final epoch = _services.api.credentialEpoch;
    if (epoch != _epoch) {
      _epoch = epoch;
      _reset();
      setState(() {});
      if (_active) _prepare();
    }
  }

  @override
  void dispose() {
    _services.session.removeListener(_sync);
    _credentials?.cancel();
    _debounce?.cancel();
    _handle.dispose();
    super.dispose();
  }

  bool _adopt(Profile profile, int seq) =>
      _currentOperation(seq) &&
      _services.session.adoptOwnProfileReceipt(
        profile,
        owner: _owner!,
        generation: _session,
        epoch: _epoch,
      ) &&
      _currentOperation(seq);

  Future<void> _prepare() async {
    if (!_active) return;
    _reset(preserveConfirmed: true);
    final seq = _seq;
    setState(() => _preparing = true);
    try {
      final fresh = await _services.profiles.ownExact(_owner!);
      if (!_currentOperation(seq) ||
          fresh.handle == null ||
          fresh.handle!.isEmpty ||
          !_adopt(fresh, seq)) {
        return;
      }
      final confirmed = _confirmed;
      setState(() {
        _current = fresh.handle;
        _handle.text = fresh.handle!;
        _preparing = false;
        _confirmed = null;
        if (confirmed != null && fresh.handle != confirmed.handle) {
          _error = L10n.of(context).editProfileReviewChanged;
        }
      });
      if (confirmed != null && fresh.handle == confirmed.handle) {
        _complete(confirmed, seq);
      }
    } catch (_) {
      if (_currentOperation(seq)) {
        setState(() {
          _review = true;
          _error = _confirmed == null
              ? L10n.of(context).editProfileReviewChanged
              : L10n.of(context).handleChanged(_confirmed!.handle);
        });
      }
    } finally {
      if (_currentOperation(seq)) setState(() => _preparing = false);
    }
  }

  void _onChanged(String _) {
    if (!_editable) return;
    _debounce?.cancel();
    final value = _normalised, seq = ++_seq;
    setState(() {
      _availability = null;
      _checking = false;
      _error = null;
    });
    if (value == _current || !isCanonicalHandle(value)) return;
    _debounce = Timer(
      const Duration(milliseconds: 600),
      () => _check(value, seq),
    );
  }

  Future<void> _check(String value, int seq) async {
    if (!_currentOperation(seq) || !_editable || _normalised != value) return;
    setState(() => _checking = true);
    try {
      final result = await _services.profiles.handleAvailabilityExact(
        _owner!,
        value,
      );
      if (!_currentOperation(seq) || _normalised != value) return;
      setState(() {
        _availability = result;
        _checking = false;
      });
    } catch (error) {
      if (!_currentOperation(seq) || _normalised != value) return;
      setState(() {
        _checking = false;
        _error = describeError(error);
      });
    }
  }

  void _useSuggestion(String suggestion) {
    if (!_editable || _availability?.suggestions.contains(suggestion) != true) {
      return;
    }
    _handle.text = suggestion;
    _onChanged(suggestion);
  }

  void _complete(HandleChanged changed, int seq) {
    if (!_currentOperation(seq)) return;
    showMessage(context, L10n.of(context).handleChanged(changed.handle));
    widget.onChanged?.call(changed);
  }

  Future<void> _save() async {
    if (!_canSave) return;
    final desired = _normalised,
        previous = _current!,
        owner = _owner!,
        seq = ++_seq,
        l = L10n.of(context);
    _debounce?.cancel();
    setState(() {
      _saving = true;
      _checking = false;
      _error = null;
      _attempted = false;
    });
    try {
      final fresh = await _services.profiles.ownExact(owner);
      if (!_currentOperation(seq)) return;
      if (fresh.handle != previous) {
        if (_adopt(fresh, seq)) {
          setState(() {
            _review = true;
            _error = l.editProfileReviewChanged;
          });
        }
        return;
      }
      _attempted = true;
      widget.onAttempting?.call(true);
      final changed = await _services.profiles.changeHandleExact(
        owner,
        previous,
        desired,
      );
      if (!_currentOperation(seq)) return;
      _confirmed = changed;
      // The Changed receipt confirms the action; an independent exact current
      // profile is required before installing it into the session or moving on.
      final profile = await _services.profiles.ownExact(owner);
      if (!_currentOperation(seq)) return;
      if (profile.handle != desired || !_adopt(profile, seq)) {
        setState(() {
          _review = true;
          _error = l.handleChanged(changed.handle);
        });
        return;
      }
      widget.onAttempting?.call(false);
      setState(() {
        _saving = false;
        _availability = null;
        _current = desired;
        _handle.text = desired;
        _confirmed = null;
      });
      _complete(changed, seq);
    } on ApiException catch (error) {
      if (!_currentOperation(seq)) return;
      setState(() {
        _review = true;
        _error = _confirmed != null
            ? l.handleChanged(_confirmed!.handle)
            : _attempted
            ? (error.status == 422 && error.code == 'CONTACT_CHANGE_TOO_SOON'
                  ? error.message
                  : l.editProfileReviewUnknown)
            : l.editProfileReviewChanged;
      });
    } catch (_) {
      if (!_currentOperation(seq)) return;
      setState(() {
        _review = true;
        _error = _confirmed != null
            ? l.handleChanged(_confirmed!.handle)
            : _attempted
            ? l.editProfileReviewUnknown
            : l.editProfileReviewChanged;
      });
    } finally {
      if (_currentOperation(seq)) {
        if (_attempted) widget.onAttempting?.call(false);
        setState(() => _saving = false);
      }
    }
  }

  String? _status(L10n l10n) {
    final value = _normalised;
    if (value.isEmpty) return null;
    if (value == _current) return l10n.handleCurrent;
    if (!isCanonicalHandle(value)) return l10n.handleRules;
    final availability = _availability;
    if (availability == null) return _checking ? l10n.handleChecking : null;
    final next = availability.nextChangeAt;
    if (next != null && next.isAfter(DateTime.now())) {
      return l10n.handleCooldown(dateTimeOf(context, next));
    }
    if (availability.available) {
      return l10n.handleAvailable(availability.handle);
    }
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
    if (!_owns) {
      return EmptyStateView(
        title: l10n.editProfileScopeUnavailable,
        message: l10n.editProfileScopeUnavailableBody,
      );
    }
    if (!_active) return const SizedBox.shrink();
    if (_preparing) return const LinearProgressIndicator();
    if (_review || _current == null) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (_error != null)
            Text(_error!, style: TextStyle(color: colors.textMuted)),
          OutlinedButton(
            onPressed: _saving ? null : _prepare,
            child: Text(l10n.editProfileReviewCurrent),
          ),
        ],
      );
    }
    final availability = _availability;
    final status = _status(l10n);
    final good = _canSave;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          key: const Key('handle-field'),
          controller: _handle,
          enabled: _editable,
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
                    child: SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    ),
                  )
                : good
                ? Icon(
                    Icons.check_circle,
                    color: colors.success,
                    semanticLabel: l10n.handleAvailableShort,
                  )
                : null,
          ),
        ),
        if (status != null)
          Padding(
            padding: const EdgeInsetsDirectional.only(top: Space.x6),
            child: Semantics(
              liveRegion: true,
              child: Text(
                status,
                style: TextStyle(
                  color: good ? colors.success : colors.textMuted,
                  fontSize: 12,
                ),
              ),
            ),
          ),
        if (availability != null &&
            !availability.available &&
            availability.suggestions.isNotEmpty) ...[
          const SizedBox(height: Space.x8),
          Wrap(
            spacing: Space.x8,
            runSpacing: Space.x4,
            children: [
              for (final suggestion in availability.suggestions.take(5))
                ActionChip(
                  label: Text('@$suggestion'),
                  onPressed: _editable
                      ? () => _useSuggestion(suggestion)
                      : null,
                  materialTapTargetSize: MaterialTapTargetSize.padded,
                ),
            ],
          ),
        ],
        if (_error != null)
          Padding(
            padding: const EdgeInsetsDirectional.only(top: Space.x8),
            child: Semantics(
              liveRegion: true,
              child: Text(_error!, style: TextStyle(color: colors.danger)),
            ),
          ),
        const SizedBox(height: Space.x12),
        Text(
          l10n.handleChangeNote,
          style: TextStyle(color: colors.textSubtle, fontSize: 12, height: 1.4),
        ),
        const SizedBox(height: Space.x16),
        FilledButton(
          key: const Key('handle-save'),
          onPressed: _canSave ? _save : null,
          style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
          child: _saving
              ? const SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(strokeWidth: 2),
                )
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
