import 'dart:async';

import 'package:flutter/material.dart';

import '../core/api_exception.dart';
import '../l10n/generated/app_localizations.dart';
import '../services/services.dart';
import '../services/session_controller.dart';
import '../theme/tokens.dart';

/// A sensitive UI action is valid only for the session that opened it.
class SensitiveActionScope {
  SensitiveActionScope(this.services)
      : actor = services.session.profileCacheOwner,
        session = services.api.sessionGeneration,
        epoch = services.api.credentialEpoch;

  final Services services;
  final String? actor;
  final int session;
  final int epoch;

  bool _retired = false;

  bool get current {
    if (_retired) return false;
    _retired = actor == null ||
        actor != services.session.profileCacheOwner ||
        session != services.api.sessionGeneration ||
        epoch != services.api.credentialEpoch ||
        services.session.status != AuthStatus.signedIn ||
        !services.session.isValidated || !services.api.hasSession;
    return !_retired;
  }
}

/// Removes secrets and inputs from an already-open dialog when its session retires.
class ScopedSensitiveContent extends StatefulWidget {
  const ScopedSensitiveContent({
    super.key, required this.scope, required this.child, required this.retired,
  });
  final SensitiveActionScope scope;
  final Widget child;
  final Widget retired;

  @override
  State<ScopedSensitiveContent> createState() => _ScopedSensitiveContentState();
}

class _ScopedSensitiveContentState extends State<ScopedSensitiveContent> {
  StreamSubscription<void>? _epochChanges;

  @override
  void initState() {
    super.initState();
    widget.scope.services.session.addListener(_changed);
    _epochChanges = widget.scope.services.api.credentialEpochChanges.listen((_) => _changed());
  }

  void _changed() {
    if (!widget.scope.current && mounted) setState(() {});
  }

  @override
  void dispose() {
    widget.scope.services.session.removeListener(_changed);
    _epochChanges?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.scope.current ? widget.child : widget.retired;
}

/// Runs [action]; if the server answers `STEP_UP_REQUIRED`, asks for the second factor, re-asserts it
/// (`POST /auth/step-up`) and runs [action] once more.
///
/// Nothing here decides locally whether a step-up is needed. The window lives on the session server-side
/// (15 minutes), and asking the server is the only way to know whether it is still open — a client-side
/// timer would disagree with it at the edges. Returns null when the person cancels the prompt.
Future<T?> withStepUp<T>(BuildContext context, Future<T> Function() action) async {
  final scope = SensitiveActionScope(NexoraScope.of(context));
  if (!scope.current) return null;
  try {
    final result = await action();
    return scope.current ? result : null;
  } on ApiException catch (e) {
    if (!scope.current) return null;
    if (!e.needsStepUp || !context.mounted) rethrow;
  }
  if (!context.mounted || !scope.current) return null;
  final confirmed = await _promptStepUp(context, scope);
  if (!confirmed || !scope.current) return null;
  final result = await action();
  return scope.current ? result : null;
}

/// Asks for an authenticator or recovery code and opens the step-up window. True once it is open.
Future<bool> promptStepUp(BuildContext context) =>
    _promptStepUp(context, SensitiveActionScope(NexoraScope.of(context)));

Future<bool> _promptStepUp(BuildContext context, SensitiveActionScope scope) async {
  if (!scope.current) return false;
  final result = await showDialog<bool>(
    context: context,
    builder: (context) => ScopedSensitiveContent(
      scope: scope,
      retired: AlertDialog(
        content: Text(L10n.of(context).stateErrorGeneric),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: Text(L10n.of(context).actionCancel),
          ),
        ],
      ),
      child: _StepUpDialog(scope: scope),
    ),
  );
  return scope.current && result == true;
}

class _StepUpDialog extends StatefulWidget {
  const _StepUpDialog({required this.scope});
  final SensitiveActionScope scope;

  @override
  State<_StepUpDialog> createState() => _StepUpDialogState();
}

class _StepUpDialogState extends State<_StepUpDialog> {
  final _code = TextEditingController();
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!widget.scope.current) return;
    final l10n = L10n.of(context);
    final code = _code.text.replaceAll(RegExp(r'\s'), '');
    if (code.length < 6) {
      setState(() => _error = l10n.stepUpCodeTooShort);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.scope.services.auth.stepUp(code);
      if (mounted && widget.scope.current) Navigator.of(context).pop(true);
    } on ApiException catch (e) {
      if (mounted && widget.scope.current) setState(() => _error = e.message);
    } catch (_) {
      if (mounted && widget.scope.current) setState(() => _error = l10n.stepUpCheckFailed);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return AlertDialog(
      title: Text(l10n.loginScreenConfirmItsYou),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            l10n.stepUpBody,
            style: const TextStyle(fontSize: 13, height: 1.4),
          ),
          const SizedBox(height: Space.x12),
          TextField(
            controller: _code,
            autofocus: true,
            autocorrect: false,
            keyboardType: TextInputType.visiblePassword,
            autofillHints: const [AutofillHints.oneTimeCode],
            decoration: InputDecoration(labelText: l10n.stepUpCodeLabel, errorText: _error),
            onSubmitted: (_) => _submit(),
            enabled: !_busy,
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: _busy ? null : () => Navigator.of(context).pop(false),
          child: Text(l10n.actionCancel),
        ),
        TextButton(onPressed: _busy ? null : _submit, child: Text(l10n.actionConfirm)),
      ],
    );
  }
}
