import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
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

class _DeleteAccountScreenState extends State<DeleteAccountScreen> {
  DataRequest? _pendingDeletion;
  bool _loading = true;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final requests = await NexoraScope.of(context).account.dataRequests();
      if (!mounted) return;
      setState(() {
        _pendingDeletion = requests
            .where((request) =>
                request.kind == 'DELETION' &&
                request.status != 'FAILED' &&
                request.status != 'EXPIRED')
            .firstOrNull;
        _loading = false;
      });
    } catch (_) {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<String?> _askPassword(String title, String explanation) async {
    final l10n = L10n.of(context);
    final controller = TextEditingController();
    final password = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(explanation, style: const TextStyle(fontSize: 13, height: 1.4)),
            const SizedBox(height: Space.x12),
            TextField(
              controller: controller,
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
            onPressed: () => Navigator.of(context).pop(controller.text),
            child: Text(l10n.deleteAccountScreenContinue),
          ),
        ],
      ),
    );
    controller.dispose();
    return (password == null || password.isEmpty) ? null : password;
  }

  Future<void> _deactivate() async {
    final l10n = L10n.of(context);
    final password = await _askPassword(
      l10n.deleteAccountScreenDeactivateTitle,
      l10n.deleteAccountScreenDeactivateBody,
    );
    if (password == null || !mounted) return;

    setState(() => _busy = true);
    final services = NexoraScope.of(context);
    try {
      await services.account.deactivate(password: password);
      // Deactivation revokes sessions server-side, so the local session is already dead — signing out
      // locally is what stops the app retrying with a token that will never work again.
      await services.session.signOut();
    } catch (error) {
      if (!mounted) return;
      setState(() => _busy = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _delete() async {
    final l10n = L10n.of(context);
    final confirmed = await confirmDestructive(
      context,
      title: l10n.deleteAccountScreenDeleteTitle,
      message: l10n.deleteAccountScreenDeleteBody,
      confirmLabel: l10n.deleteAccountScreenContinue,
      cancelLabel: l10n.actionCancel,
    );
    if (!confirmed || !mounted) return;

    final password = await _askPassword(
      l10n.deleteAccountScreenConfirmTitle,
      l10n.deleteAccountScreenConfirmBody,
    );
    if (password == null || !mounted) return;

    setState(() => _busy = true);
    final services = NexoraScope.of(context);
    try {
      await services.account.requestDeletion(password: password);
      if (!mounted) return;
      await _load();
      if (mounted) {
        setState(() => _busy = false);
        showMessage(context, l10n.deleteAccountScreenScheduled);
      }
    } catch (error) {
      if (!mounted) return;
      setState(() => _busy = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _cancelDeletion() async {
    final l10n = L10n.of(context);
    setState(() => _busy = true);
    try {
      await NexoraScope.of(context).account.cancelDeletion();
      await _load();
      if (mounted) {
        setState(() => _busy = false);
        showMessage(context, l10n.deleteAccountScreenCancelled);
      }
    } catch (error) {
      if (!mounted) return;
      setState(() => _busy = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final pending = _pendingDeletion;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.deleteAccountScreenTitle)),
      body: _loading
          ? const LoadingState()
          : ListView(
              children: [
                if (pending != null)
                  Container(
                    margin: const EdgeInsets.all(Space.x16),
                    padding: const EdgeInsets.all(Space.x16),
                    decoration: BoxDecoration(
                      color: colors.dangerSubtle,
                      borderRadius: BorderRadius.circular(Radii.lg),
                      border: Border.all(color: colors.danger.withValues(alpha: 0.4)),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          l10n.deleteAccountScreenPendingTitle,
                          style: TextStyle(fontWeight: FontWeight.w600, color: colors.danger),
                        ),
                        const SizedBox(height: Space.x8),
                        Text(
                          pending.scheduledFor == null
                              ? l10n.deleteAccountScreenPendingNoDate
                              : l10n.deleteAccountScreenPendingOn(
                                  DateFormat.yMMMd(Localizations.localeOf(context).toLanguageTag())
                                      .format(pending.scheduledFor!.toLocal()),
                                ),
                          style: const TextStyle(fontSize: 13, height: 1.4),
                        ),
                        const SizedBox(height: Space.x12),
                        FilledButton(
                          onPressed: _busy ? null : _cancelDeletion,
                          child: Text(l10n.deleteAccountScreenCancelDeletion),
                        ),
                      ],
                    ),
                  ),
                SettingsSection(
                  title: l10n.deleteAccountScreenBreakTitle,
                  footnote: l10n.deleteAccountScreenBreakFootnote,
                  children: [
                    ListTile(
                      onTap: _busy ? null : _deactivate,
                      leading: const Icon(Icons.pause_circle_outline),
                      title: Text(l10n.settingsDeactivate),
                      subtitle: Text(
                        l10n.deleteAccountScreenDeactivateSubtitle,
                        style: TextStyle(color: colors.textMuted, fontSize: 12),
                      ),
                    ),
                  ],
                ),
                if (pending == null)
                  SettingsSection(
                    title: l10n.deleteAccountScreenLeaveTitle,
                    footnote: l10n.deleteAccountScreenLeaveFootnote,
                    children: [
                      ListTile(
                        onTap: _busy ? null : _delete,
                        leading: Icon(Icons.delete_forever_outlined, color: colors.danger),
                        title: Text(l10n.settingsDelete, style: TextStyle(color: colors.danger)),
                        subtitle: Text(
                          l10n.deleteAccountScreenDeleteSubtitle,
                          style: TextStyle(color: colors.textMuted, fontSize: 12),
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
