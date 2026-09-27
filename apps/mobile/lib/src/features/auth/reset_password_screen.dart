import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// Completes a password reset with the emailed code.
///
/// On success the app returns to **sign-in** rather than adopting a session, and that is deliberate: the
/// server revokes every existing session when a password changes. A reset that left other devices signed
/// in would not be a reset — the whole point is to lock out whoever prompted it.
class ResetPasswordScreen extends StatefulWidget {
  const ResetPasswordScreen({super.key, this.token});

  /// From a deep link in the reset email, when the app was opened that way.
  final String? token;

  @override
  State<ResetPasswordScreen> createState() => _ResetPasswordScreenState();
}

class _ResetPasswordScreenState extends State<ResetPasswordScreen> {
  final _formKey = GlobalKey<FormState>();
  late final TextEditingController _token = TextEditingController(text: widget.token ?? '');
  final _password = TextEditingController();
  final _confirm = TextEditingController();
  bool _busy = false;
  bool _obscure = true;

  @override
  void dispose() {
    _token.dispose();
    _password.dispose();
    _confirm.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    setState(() => _busy = true);
    try {
      await NexoraScope.of(context).auth.resetPassword(
            token: _token.text.trim(),
            newPassword: _password.text,
          );
      if (!mounted) return;
      context.go('/login');
      showMessage(context, L10n.of(context).resetPasswordChanged);
    } catch (error) {
      if (!mounted) return;
      setState(() => _busy = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);

    return Scaffold(
      appBar: AppBar(title: Text(l10n.resetPasswordTitle)),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(Space.x24),
          child: Form(
            key: _formKey,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  l10n.resetPasswordSignOutHeading,
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                const SizedBox(height: Space.x8),
                Text(
                  l10n.resetPasswordSignOutBody,
                  style: TextStyle(color: colors.textMuted, height: 1.45),
                ),
                const SizedBox(height: Space.x24),
                TextFormField(
                  controller: _token,
                  enabled: !_busy,
                  decoration: InputDecoration(labelText: l10n.resetPasswordCodeLabel),
                  validator: (value) =>
                      (value?.trim().isEmpty ?? true) ? l10n.resetPasswordCodeRequired : null,
                ),
                const SizedBox(height: Space.x16),
                TextFormField(
                  controller: _password,
                  obscureText: _obscure,
                  enabled: !_busy,
                  autofillHints: const [AutofillHints.newPassword],
                  decoration: InputDecoration(
                    labelText: l10n.resetPasswordTitle,
                    suffixIcon: IconButton(
                      onPressed: () => setState(() => _obscure = !_obscure),
                      icon: Icon(_obscure ? Icons.visibility_outlined : Icons.visibility_off_outlined),
                      tooltip: _obscure ? l10n.resetPasswordShow : l10n.resetPasswordHide,
                    ),
                  ),
                  validator: (value) {
                    final text = value ?? '';
                    // A length floor only. The server applies the real policy, including its own
                    // folding rules and breach checks, and duplicating those here would eventually
                    // disagree with it — refusing a password the server would have accepted.
                    if (text.length < 10) return l10n.resetPasswordTooShort;
                    return null;
                  },
                ),
                const SizedBox(height: Space.x16),
                TextFormField(
                  controller: _confirm,
                  obscureText: _obscure,
                  enabled: !_busy,
                  decoration: InputDecoration(labelText: l10n.resetPasswordConfirmLabel),
                  validator: (value) =>
                      value == _password.text ? null : l10n.resetPasswordMismatch,
                ),
                const SizedBox(height: Space.x24),
                FilledButton(
                  onPressed: _busy ? null : _submit,
                  child: _busy
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                        )
                      : Text(l10n.settingsChangePassword),
                ),
                const SizedBox(height: Space.x8),
                TextButton(
                  onPressed: _busy ? null : () => context.go('/login'),
                  child: Text(l10n.oauthSignupBackToSignIn),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
