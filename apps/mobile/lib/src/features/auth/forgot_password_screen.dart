import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// Starts a password reset.
///
/// The confirmation is **identical whether or not the address has an account**, and the screen commits to
/// that by showing the same success panel in both cases. Anything else — a "no such account" error, a
/// different delay — turns this form into an account-enumeration oracle, which is the exact reason the
/// server answers uniformly.
class ForgotPasswordScreen extends StatefulWidget {
  const ForgotPasswordScreen({super.key});

  @override
  State<ForgotPasswordScreen> createState() => _ForgotPasswordScreenState();
}

class _ForgotPasswordScreenState extends State<ForgotPasswordScreen> {
  final _email = TextEditingController();
  final _formKey = GlobalKey<FormState>();
  bool _busy = false;
  bool _sent = false;

  @override
  void dispose() {
    _email.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    setState(() => _busy = true);
    try {
      await NexoraScope.of(context).auth.forgotPassword(_email.text.trim());
      if (!mounted) return;
      setState(() {
        _sent = true;
        _busy = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _busy = false);
      // A genuine transport failure is still worth reporting — the user needs to know the request did
      // not leave the device. That is distinguishable from a rejected address without leaking anything.
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.authForgotPassword)),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(Space.x24),
          child: _sent
              ? Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const SizedBox(height: Space.x32),
                    Icon(Icons.mark_email_read_outlined, size: 44, color: colors.accent),
                    const SizedBox(height: Space.x20),
                    Text(
                      'Check your email',
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.titleLarge,
                    ),
                    const SizedBox(height: Space.x8),
                    Text(
                      l10n.authResetSent,
                      textAlign: TextAlign.center,
                      style: TextStyle(color: colors.textMuted, height: 1.45),
                    ),
                    const SizedBox(height: Space.x24),
                    FilledButton(
                      onPressed: () => context.go('/reset-password'),
                      child: const Text('I have a reset code'),
                    ),
                    const SizedBox(height: Space.x8),
                    TextButton(
                      onPressed: () => context.go('/login'),
                      child: Text(l10n.authSignIn),
                    ),
                  ],
                )
              : Form(
                  key: _formKey,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      const SizedBox(height: Space.x16),
                      Text(
                        'Reset your password',
                        style: Theme.of(context).textTheme.titleLarge,
                      ),
                      const SizedBox(height: Space.x8),
                      Text(
                        'Enter the email address on your account and we\u2019ll send a reset code.',
                        style: TextStyle(color: colors.textMuted, height: 1.45),
                      ),
                      const SizedBox(height: Space.x24),
                      TextFormField(
                        controller: _email,
                        keyboardType: TextInputType.emailAddress,
                        autofillHints: const [AutofillHints.email],
                        enabled: !_busy,
                        decoration: const InputDecoration(labelText: 'Email'),
                        validator: (value) {
                          final text = value?.trim() ?? '';
                          if (text.isEmpty) return 'Enter your email address.';
                          if (!text.contains('@')) return 'That doesn\u2019t look like an email address.';
                          return null;
                        },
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
                            : const Text('Send reset code'),
                      ),
                    ],
                  ),
                ),
        ),
      ),
    );
  }
}
