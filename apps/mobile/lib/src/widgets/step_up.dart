import 'package:flutter/material.dart';

import '../core/api_exception.dart';
import '../services/services.dart';
import '../theme/tokens.dart';

/// Runs [action]; if the server answers `STEP_UP_REQUIRED`, asks for the second factor, re-asserts it
/// (`POST /auth/step-up`) and runs [action] once more.
///
/// Nothing here decides locally whether a step-up is needed. The window lives on the session server-side
/// (15 minutes), and asking the server is the only way to know whether it is still open — a client-side
/// timer would disagree with it at the edges. Returns null when the person cancels the prompt.
Future<T?> withStepUp<T>(BuildContext context, Future<T> Function() action) async {
  try {
    return await action();
  } on ApiException catch (e) {
    if (!e.needsStepUp || !context.mounted) rethrow;
  }
  final confirmed = await promptStepUp(context);
  if (!confirmed) return null;
  return action();
}

/// Asks for an authenticator or recovery code and opens the step-up window. True once it is open.
Future<bool> promptStepUp(BuildContext context) async {
  final result = await showDialog<bool>(
    context: context,
    builder: (context) => const _StepUpDialog(),
  );
  return result ?? false;
}

class _StepUpDialog extends StatefulWidget {
  const _StepUpDialog();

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
    final code = _code.text.replaceAll(RegExp(r'\s'), '');
    if (code.length < 6) {
      setState(() => _error = 'Enter the code from your authenticator app, or a recovery code.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await NexoraScope.of(context).auth.stepUp(code);
      if (mounted) Navigator.of(context).pop(true);
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (_) {
      if (mounted) setState(() => _error = 'That code could not be checked.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Confirm it\u2019s you'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text(
            'This change needs a fresh code from your authenticator app, or a recovery code.',
            style: TextStyle(fontSize: 13, height: 1.4),
          ),
          const SizedBox(height: Space.x12),
          TextField(
            controller: _code,
            autofocus: true,
            autocorrect: false,
            keyboardType: TextInputType.visiblePassword,
            autofillHints: const [AutofillHints.oneTimeCode],
            decoration: InputDecoration(labelText: 'Code', errorText: _error),
            onSubmitted: (_) => _submit(),
            enabled: !_busy,
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: _busy ? null : () => Navigator.of(context).pop(false),
          child: const Text('Cancel'),
        ),
        TextButton(onPressed: _busy ? null : _submit, child: const Text('Confirm')),
      ],
    );
  }
}
