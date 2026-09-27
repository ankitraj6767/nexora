import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../models/auth.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';

enum _Step { number, code, mfa }

/// Sign-in with a texted code.
///
/// Three steps in one widget, for the same reason as [LoginScreen]: the MFA ticket stays in state and
/// never lands in a route argument.
///
///  - **The number.** The server answers the same way whether or not the number belongs to an account, so
///    this always moves on to the code step and says a code was sent *if* the number is registered.
///  - **The code.** Six digits, autofilled from the SMS where the platform offers it.
///  - **The second factor**, when the account has one. A phone code proves possession of a SIM, which is
///    not enough on its own for an account that asked for more.
class PhoneSignInScreen extends StatefulWidget {
  const PhoneSignInScreen({super.key});

  @override
  State<PhoneSignInScreen> createState() => _PhoneSignInScreenState();
}

class _PhoneSignInScreenState extends State<PhoneSignInScreen> {
  final _phone = TextEditingController();
  final _code = TextEditingController();
  final _mfaCode = TextEditingController();

  _Step _step = _Step.number;
  String? _notice;
  String? _mfaTicket;
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _phone.dispose();
    _code.dispose();
    _mfaCode.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function() action) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.fieldMessage('phone') ?? e.fieldMessage('code') ?? e.message);
    } catch (_) {
      if (mounted) setState(() => _error = 'Something went wrong. Please try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _sendCode() async {
    final phone = _phone.text.trim();
    if (!phone.startsWith('+') || phone.replaceAll(RegExp(r'[^0-9]'), '').length < 8) {
      setState(() => _error = 'Enter your full number, starting with + and the country code.');
      return;
    }
    await _run(() async {
      final notice = await NexoraScope.of(context).auth.requestPhoneSignIn(phone);
      if (!mounted) return;
      setState(() {
        _notice = notice;
        _step = _Step.code;
        _code.clear();
      });
    });
  }

  Future<void> _verify() async {
    final code = _code.text.trim();
    if (!RegExp(r'^[0-9]{6}$').hasMatch(code)) {
      setState(() => _error = 'Enter the six-digit code from the text.');
      return;
    }
    final services = NexoraScope.of(context);
    await _run(() async {
      final result = await services.auth.verifyPhoneSignIn(phone: _phone.text.trim(), code: code);
      await _handle(result, services);
    });
  }

  Future<void> _completeMfa() async {
    final ticket = _mfaTicket;
    final code = _mfaCode.text.trim();
    if (ticket == null) return;
    if (code.isEmpty) {
      setState(() => _error = 'Enter the code from your authenticator.');
      return;
    }
    final services = NexoraScope.of(context);
    await _run(() async {
      final result = await services.auth.completeMfa(mfaTicket: ticket, code: code);
      await _handle(result, services);
    });
  }

  Future<void> _handle(LoginResult result, Services services) async {
    if (result.needsMfa) {
      setState(() {
        _mfaTicket = result.mfaTicket;
        _step = _Step.mfa;
      });
      return;
    }
    final tokens = result.tokens;
    if (tokens == null) {
      setState(() => _error = 'Sign-in did not return a usable session. Try again.');
      return;
    }
    // The router leaves the auth routes as soon as the session flips to signed in.
    await services.session.adoptSession(tokens);
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Scaffold(
      appBar: AppBar(title: const Text('Sign in with a text')),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(Space.x24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (_error != null)
                    Container(
                      margin: const EdgeInsets.only(bottom: Space.x16),
                      padding: const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x8),
                      decoration: BoxDecoration(
                        color: colors.dangerSubtle,
                        borderRadius: BorderRadius.circular(Radii.md),
                      ),
                      child: Semantics(
                        liveRegion: true,
                        child: Text(_error!, style: TextStyle(color: colors.danger)),
                      ),
                    ),
                  ...switch (_step) {
                    _Step.number => _numberStep(colors),
                    _Step.code => _codeStep(colors),
                    _Step.mfa => _mfaStep(colors),
                  },
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  List<Widget> _numberStep(NexoraColors colors) => [
        Text(
          'We\u2019ll text a six-digit code to the number on your account.',
          style: TextStyle(color: colors.textMuted),
        ),
        const SizedBox(height: Space.x16),
        TextField(
          controller: _phone,
          decoration: const InputDecoration(labelText: 'Mobile number', hintText: '+91 98765 43210'),
          keyboardType: TextInputType.phone,
          autofillHints: const [AutofillHints.telephoneNumber],
          inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9+ \-]'))],
          textInputAction: TextInputAction.done,
          onSubmitted: (_) => _sendCode(),
          enabled: !_busy,
        ),
        const SizedBox(height: Space.x20),
        FilledButton(
          onPressed: _busy ? null : _sendCode,
          child: Text(_busy ? 'Sending…' : 'Send code'),
        ),
        TextButton(
          onPressed: _busy ? null : () => context.pop(),
          child: const Text('Use email and password instead'),
        ),
      ];

  List<Widget> _codeStep(NexoraColors colors) => [
        Text(
          _notice ?? 'If that number is on an account, a code is on its way.',
          style: TextStyle(color: colors.textMuted),
        ),
        const SizedBox(height: Space.x16),
        TextField(
          controller: _code,
          decoration: const InputDecoration(labelText: 'Code from the text'),
          keyboardType: TextInputType.number,
          autofillHints: const [AutofillHints.oneTimeCode],
          maxLength: 6,
          autofocus: true,
          inputFormatters: [FilteringTextInputFormatter.digitsOnly],
          textInputAction: TextInputAction.done,
          onSubmitted: (_) => _verify(),
          enabled: !_busy,
        ),
        const SizedBox(height: Space.x12),
        FilledButton(
          onPressed: _busy ? null : _verify,
          child: Text(_busy ? 'Checking…' : 'Sign in'),
        ),
        TextButton(
          onPressed: _busy ? null : _sendCode,
          child: const Text('Send a new code'),
        ),
        TextButton(
          onPressed: _busy
              ? null
              : () => setState(() {
                    _step = _Step.number;
                    _error = null;
                  }),
          child: const Text('Use a different number'),
        ),
      ];

  List<Widget> _mfaStep(NexoraColors colors) => [
        Text('Confirm it\u2019s you', style: Theme.of(context).textTheme.titleLarge),
        const SizedBox(height: Space.x8),
        Text(
          'This account has a second factor. Enter the code from your authenticator app, or a recovery code.',
          style: TextStyle(color: colors.textMuted),
        ),
        const SizedBox(height: Space.x16),
        TextField(
          controller: _mfaCode,
          decoration: const InputDecoration(labelText: 'Authentication code'),
          keyboardType: TextInputType.visiblePassword,
          autocorrect: false,
          autofocus: true,
          onSubmitted: (_) => _completeMfa(),
          enabled: !_busy,
        ),
        const SizedBox(height: Space.x20),
        FilledButton(
          onPressed: _busy ? null : _completeMfa,
          child: Text(_busy ? 'Checking…' : 'Verify'),
        ),
      ];
}
