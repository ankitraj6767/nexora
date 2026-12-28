import 'dart:async';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/account_deletion_receipt.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// Deactivation and deletion.
///
/// Both on one screen because the choice between them is the decision being made, and separating them
/// makes people pick the irreversible one without knowing the reversible one exists.
///
/// Deletion runs through a **grace period**, and a pending deletion can be withdrawn from here. That is
/// stated up front rather than buried, because the whole point of a grace period is that the person knows
/// they have one.
class DeleteAccountScreen extends StatefulWidget {
  const DeleteAccountScreen({super.key});

  @override
  State<DeleteAccountScreen> createState() => _DeleteAccountScreenState();
}

enum _DeletionSubmission {
  ready,
  scheduled,
  unconfirmed,
  deactivationUnconfirmed,
  retired,
}

class _DeleteAccountScreenState extends State<DeleteAccountScreen> {
  OwnDeletionRequest? _pendingDeletion;
  bool _statusKnown = false, _cancelReview = false;
  Route<dynamic>? _dialog;
  NavigatorState? _dialogNavigator;
  late final int _originGeneration;
  bool _loading = true;
  bool _busy = false;
  _DeletionSubmission _submission = _DeletionSubmission.ready;
  late final Services _services;
  late final int _originEpoch;
  late final String? _originActor;
  late final StreamSubscription<void> _epochChanges;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _originEpoch = _services.api.credentialEpoch;
    _originActor = _services.session.profileCacheOwner;
    _originGeneration = _services.api.sessionGeneration;
    _services.session.addListener(_retireScope);
    _epochChanges = _services.api.credentialEpochChanges.listen(
      (_) => _retireScope(),
    );
    if (_ownsScope) {
      _load();
    } else {
      _submission = _DeletionSubmission.retired;
      _loading = false;
    }
  }

  @override
  void dispose() {
    _services.session.removeListener(_retireScope);
    unawaited(_epochChanges.cancel());
    _retireDialog();
    super.dispose();
  }

  bool get _ownsScope =>
      _originActor != null &&
      _services.session.isValidated &&
      _services.session.profileCacheOwner == _originActor &&
      _services.api.sessionGeneration == _originGeneration &&
      _services.api.hasSession &&
      _services.api.credentialEpoch == _originEpoch;

  void _retireScope() {
    if (!mounted || _ownsScope || _submission == _DeletionSubmission.retired) {
      return;
    }
    _retireDialog();
    setState(() {
      _submission = _DeletionSubmission.retired;
      _pendingDeletion = null;
      _loading = false;
      _busy = false;
    });
  }

  Future<void> _load() async {
    if (!mounted || !_ownsScope) return;
    setState(() {
      _loading = true;
      _statusKnown = false;
      _pendingDeletion = null;
    });
    final status = await _services.account.ownDeletionStatus();
    if (!mounted || !_ownsScope) return;
    setState(() {
      _pendingDeletion = status?.request;
      _statusKnown = status != null;
      if (_statusKnown) _cancelReview = false;
      _loading = false;
    });
  }

  void _retireDialog() {
    final route = _dialog, navigator = _dialogNavigator;
    _dialog = null;
    _dialogNavigator = null;
    if (route == null || navigator == null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (navigator.mounted && route.isActive) navigator.removeRoute(route);
    });
  }

  Future<T?> _showScopedDialog<T>(WidgetBuilder builder) async {
    if (!_ownsScope || _dialog != null) return null;
    final navigator = Navigator.of(context, rootNavigator: true);
    final route = DialogRoute<T>(
      context: context,
      themes: InheritedTheme.capture(from: context, to: navigator.context),
      builder: (ctx) => _ownsScope ? builder(ctx) : const SizedBox.shrink(),
    );
    _dialog = route;
    _dialogNavigator = navigator;
    final result = await navigator.push(route);
    if (_dialog == route) {
      _dialog = null;
      _dialogNavigator = null;
    }
    return mounted && _ownsScope ? result : null;
  }

  Future<String?> _askPassword(String title, String explanation) async {
    final l10n = L10n.of(context);
    var entered = '';
    final password = await _showScopedDialog<String>(
      (context) => AlertDialog(
        title: Text(title),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              explanation,
              style: const TextStyle(fontSize: 13, height: 1.4),
            ),
            const SizedBox(height: Space.x12),
            TextField(
              onChanged: (value) => entered = value,
              obscureText: true,
              autofocus: true,
              decoration: InputDecoration(labelText: l10n.authPassword),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: Text(l10n.actionCancel),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(entered),
            child: Text(l10n.deleteAccountScreenContinue),
          ),
        ],
      ),
    );
    entered = '';
    return (password == null || password.isEmpty) ? null : password;
  }

  Future<void> _deactivate() async {
    if (_busy ||
        !_ownsScope ||
        !_statusKnown ||
        _pendingDeletion != null ||
        _submission != _DeletionSubmission.ready) {
      return;
    }
    final l10n = L10n.of(context);
    setState(() => _busy = true);
    try {
      final confirmed = await _showScopedDialog<bool>(
        (ctx) => AlertDialog(
          title: Text(l10n.deleteAccountScreenDeactivateTitle),
          content: Text(l10n.deleteAccountScreenDeactivateBody),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(false),
              child: Text(l10n.actionCancel),
            ),
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(_ownsScope),
              child: Text(l10n.settingsDeactivate),
            ),
          ],
        ),
      );
      if (confirmed != true || !mounted || !_ownsScope) return;
      final received = await _services.account.deactivate();
      if (!mounted || !_ownsScope) return;
      if (!received) {
        setState(
          () => _submission = _DeletionSubmission.deactivationUnconfirmed,
        );
        return;
      }
      await _services.session.retireConfirmedDeactivation(
        owner: _originActor!,
        generation: _originGeneration,
        epoch: _originEpoch,
      );
    } finally {
      if (mounted && _ownsScope) setState(() => _busy = false);
    }
  }

  Future<void> _showPasswordRecoveryHelp() async {
    if (_busy ||
        !_ownsScope ||
        !_statusKnown ||
        _submission != _DeletionSubmission.ready ||
        _pendingDeletion != null) {
      return;
    }
    final l10n = L10n.of(context);
    await _showScopedDialog<void>(
      (context) => AlertDialog(
        scrollable: true,
        title: Text(l10n.deleteAccountScreenRecoveryHelp),
        content: Text(l10n.deleteAccountScreenRecoveryInstructions),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: Text(l10n.actionClose),
          ),
        ],
      ),
    );
  }

  Future<void> _delete() async {
    if (_busy ||
        !_ownsScope ||
        !_statusKnown ||
        _submission != _DeletionSubmission.ready) {
      return;
    }
    final l10n = L10n.of(context);
    setState(() => _busy = true);
    try {
      final colors = context.colors;
      final confirmed = await _showScopedDialog<bool>(
        (ctx) => AlertDialog(
          title: Text(l10n.deleteAccountScreenDeleteTitle),
          content: Text(l10n.deleteAccountScreenDeleteBody),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(false),
              child: Text(l10n.actionCancel),
            ),
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(_ownsScope),
              style: TextButton.styleFrom(foregroundColor: colors.danger),
              child: Text(l10n.deleteAccountScreenContinue),
            ),
          ],
        ),
      );
      if (confirmed != true || !mounted || !_ownsScope) return;
      final password = await _askPassword(
        l10n.deleteAccountScreenConfirmTitle,
        l10n.deleteAccountScreenConfirmBody,
      );
      if (password == null || !mounted || !_ownsScope) return;

      final receipt = await _services.account.requestDeletion(
        password: password,
      );
      if (!mounted || !_ownsScope) return;
      setState(() {
        _submission = receipt == null
            ? _DeletionSubmission.unconfirmed
            : _DeletionSubmission.scheduled;
      });
    } catch (error) {
      if (!mounted || !_ownsScope) return;
      // The service throws only local validation or an exact native pre-write refusal.
      showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted && _ownsScope) setState(() => _busy = false);
    }
  }

  Widget _receiptView(BuildContext context, _DeletionSubmission submission) {
    final l10n = L10n.of(context);
    final message = switch (submission) {
      _DeletionSubmission.scheduled => l10n.deleteAccountScreenScheduled,
      _DeletionSubmission.unconfirmed =>
        l10n.deleteAccountScreenSubmissionUnconfirmed,
      _DeletionSubmission.deactivationUnconfirmed =>
        l10n.deleteAccountScreenDeactivateUnconfirmed,
      _ => l10n.deleteAccountScreenSessionChanged,
    };
    return ListView(
      padding: const EdgeInsets.all(Space.x16),
      children: [
        Text(message),
        if (submission != _DeletionSubmission.retired) ...[
          const SizedBox(height: Space.x12),
          Text(l10n.deleteAccountScreenReopenAfterSignIn),
        ],
      ],
    );
  }

  Future<void> _cancelDeletion() async {
    final pending = _pendingDeletion;
    if (_busy ||
        !_ownsScope ||
        !_statusKnown ||
        _submission != _DeletionSubmission.ready ||
        pending == null ||
        !pending.cancellable) {
      return;
    }
    final l10n = L10n.of(context);
    setState(() => _busy = true);
    try {
      final latest = await _services.account.ownDeletionStatus();
      if (!mounted || !_ownsScope) return;
      if (latest?.request != pending || latest?.request?.cancellable != true) {
        setState(() {
          _pendingDeletion = null;
          _statusKnown = false;
          _cancelReview = true;
        });
        return;
      }
      final confirmed = await _services.account.cancelDeletion();
      if (!mounted || !_ownsScope) return;
      if (!confirmed) {
        setState(() {
          _pendingDeletion = null;
          _statusKnown = false;
          _cancelReview = true;
        });
        return;
      }
      // Exact204 confirms the action, not that a subsequent status read
      // succeeded or that another device cannot change the current state.
      await _load();
      if (mounted && _ownsScope) {
        showMessage(context, l10n.deleteAccountScreenCancelled);
      }
    } finally {
      if (mounted && _ownsScope) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final pending = _pendingDeletion;
    final submission = _ownsScope ? _submission : _DeletionSubmission.retired;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.deleteAccountScreenTitle)),
      body: submission != _DeletionSubmission.ready
          ? _receiptView(context, submission)
          : _loading
          ? const LoadingState()
          : !_statusKnown
          ? EmptyStateView(
              title: l10n.deleteAccountScreenTitle,
              message: _cancelReview
                  ? l10n.deleteAccountScreenCancelUnconfirmed
                  : l10n.deleteAccountScreenStatusUnavailable,
              action: OutlinedButton(
                onPressed: _busy ? null : _load,
                child: Text(l10n.actionRetry),
              ),
            )
          : ListView(
              children: [
                if (pending != null)
                  Container(
                    margin: const EdgeInsets.all(Space.x16),
                    padding: const EdgeInsets.all(Space.x16),
                    decoration: BoxDecoration(
                      color: colors.dangerSubtle,
                      borderRadius: BorderRadius.circular(Radii.lg),
                      border: Border.all(
                        color: colors.danger.withValues(alpha: 0.4),
                      ),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          l10n.deleteAccountScreenPendingTitle,
                          style: TextStyle(
                            fontWeight: FontWeight.w600,
                            color: colors.danger,
                          ),
                        ),
                        const SizedBox(height: Space.x8),
                        Text(
                          pending.effectiveAt == null
                              ? l10n.deleteAccountScreenPendingNoDate
                              : l10n.deleteAccountScreenPendingOn(
                                  DateFormat.yMMMd(
                                    Localizations.localeOf(
                                      context,
                                    ).toLanguageTag(),
                                  ).format(pending.effectiveAt!.toLocal()),
                                ),
                          style: const TextStyle(fontSize: 13, height: 1.4),
                        ),
                        const SizedBox(height: Space.x12),
                        if (pending.cancellable)
                          FilledButton(
                            onPressed: _busy ? null : _cancelDeletion,
                            child: Text(l10n.deleteAccountScreenCancelDeletion),
                          )
                        else
                          Text(l10n.deleteAccountScreenCancelUnavailable),
                      ],
                    ),
                  ),
                SettingsSection(
                  title: l10n.deleteAccountScreenBreakTitle,
                  footnote: l10n.deleteAccountScreenBreakFootnote,
                  children: [
                    Material(
                      type: MaterialType.transparency,
                      child: ListTile(
                        onTap: _busy || pending != null ? null : _deactivate,
                        leading: const Icon(Icons.pause_circle_outline),
                        title: Text(l10n.settingsDeactivate),
                        subtitle: Text(
                          l10n.deleteAccountScreenDeactivateSubtitle,
                          style: TextStyle(
                            color: colors.textMuted,
                            fontSize: 12,
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
                if (pending == null)
                  SettingsSection(
                    title: l10n.deleteAccountScreenLeaveTitle,
                    footnote: l10n.deleteAccountScreenLeaveFootnote,
                    children: [
                      Material(
                        type: MaterialType.transparency,
                        child: ListTile(
                          onTap: _busy ? null : _delete,
                          leading: Icon(
                            Icons.delete_forever_outlined,
                            color: colors.danger,
                          ),
                          title: Text(
                            l10n.settingsDelete,
                            style: TextStyle(color: colors.danger),
                          ),
                          subtitle: Text(
                            l10n.deleteAccountScreenDeleteSubtitle,
                            style: TextStyle(
                              color: colors.textMuted,
                              fontSize: 12,
                            ),
                          ),
                        ),
                      ),
                      Align(
                        alignment: AlignmentDirectional.centerStart,
                        child: TextButton(
                          onPressed: _busy ? null : _showPasswordRecoveryHelp,
                          child: Text(l10n.deleteAccountScreenRecoveryHelp),
                        ),
                      ),
                    ],
                  ),
                if (_busy)
                  const Padding(
                    padding: EdgeInsets.all(Space.x24),
                    child: Center(child: CircularProgressIndicator()),
                  ),
                const SizedBox(height: Space.x32),
              ],
            ),
    );
  }
}
