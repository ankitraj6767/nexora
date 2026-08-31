import 'package:flutter/material.dart';

import '../../models/settings.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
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
              decoration: const InputDecoration(labelText: 'Password'),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('Cancel'),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(controller.text),
            child: const Text('Continue'),
          ),
        ],
      ),
    );
    controller.dispose();
    return (password == null || password.isEmpty) ? null : password;
  }

  Future<void> _deactivate() async {
    final password = await _askPassword(
      'Deactivate your account?',
      'Your profile and posts stop being visible and every session is signed out. Signing back in '
          'reactivates everything.',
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
    final confirmed = await confirmDestructive(
      context,
      title: 'Delete your account?',
      message: 'After the grace period this cannot be undone. Your posts, comments, messages and media '
          'are deleted or anonymised.',
      confirmLabel: 'Continue',
    );
    if (!confirmed || !mounted) return;

    final password = await _askPassword(
      'Confirm deletion',
      'Enter your password to schedule deletion. You can cancel while the grace period runs.',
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
        showMessage(context, 'Deletion scheduled. You can still cancel it.');
      }
    } catch (error) {
      if (!mounted) return;
      setState(() => _busy = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _cancelDeletion() async {
    setState(() => _busy = true);
    try {
      await NexoraScope.of(context).account.cancelDeletion();
      await _load();
      if (mounted) {
        setState(() => _busy = false);
        showMessage(context, 'Deletion cancelled');
      }
    } catch (error) {
      if (!mounted) return;
      setState(() => _busy = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final pending = _pendingDeletion;

    return Scaffold(
      appBar: AppBar(title: const Text('Deactivate or delete')),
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
                          'Deletion is scheduled',
                          style: TextStyle(fontWeight: FontWeight.w600, color: colors.danger),
                        ),
                        const SizedBox(height: Space.x8),
                        Text(
                          pending.scheduledFor == null
                              ? 'Your account will be deleted after the grace period.'
                              : 'Your account will be deleted on ${shortDate(pending.scheduledFor)}.',
                          style: const TextStyle(fontSize: 13, height: 1.4),
                        ),
                        const SizedBox(height: Space.x12),
                        FilledButton(
                          onPressed: _busy ? null : _cancelDeletion,
                          child: const Text('Cancel deletion'),
                        ),
                      ],
                    ),
                  ),
                SettingsSection(
                  title: 'Take a break',
                  footnote: 'Reversible. Sign back in whenever you want.',
                  children: [
                    ListTile(
                      onTap: _busy ? null : _deactivate,
                      leading: const Icon(Icons.pause_circle_outline),
                      title: const Text('Deactivate account'),
                      subtitle: Text(
                        'Hides your profile and posts, signs out every device',
                        style: TextStyle(color: colors.textMuted, fontSize: 12),
                      ),
                    ),
                  ],
                ),
                if (pending == null)
                  SettingsSection(
                    title: 'Leave for good',
                    footnote: 'Some records are kept where the law requires it, and backups roll off on '
                        'their own schedule. Everything else is deleted or anonymised.',
                    children: [
                      ListTile(
                        onTap: _busy ? null : _delete,
                        leading: Icon(Icons.delete_forever_outlined, color: colors.danger),
                        title: Text('Delete account', style: TextStyle(color: colors.danger)),
                        subtitle: Text(
                          'Scheduled after a grace period, then permanent',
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
