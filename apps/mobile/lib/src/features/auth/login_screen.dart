import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../models/auth.dart';
import '../../services/services.dart';
import '../../services/social_sign_in.dart';
import '../../theme/brand.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';

/// Sign-in, with the second-factor step inline.
///
/// One screen rather than a route per step, so the single-use, device-bound MFA ticket never lands in
/// a route argument that survives a rebuild — it stays in this widget's state for exactly as long as
/// it is valid. Mirrors the web `LoginForm`.
class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _identifier = TextEditingController();
  final _password = TextEditingController();
  final _code = TextEditingController();

  String? _mfaTicket;
  String? _error;
  bool _busy = false;

  bool _configRequested = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_configRequested) return;
    _configRequested = true;
    // The provider and phone buttons depend on server capabilities, which the start-up load may not have
    // fetched yet on a cold start straight to sign-in.
    final config = NexoraScope.of(context).config;
    if (!config.isLoaded) {
      config.ensureLoaded().then((_) {
        if (mounted) setState(() {});
      });
    }
  }

  /// Google or Apple: nonce from the server, the platform sheet, then the ID token back to the server.
  Future<void> _providerSignIn(String provider) async {
    final services = NexoraScope.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final nonce = await services.auth.oauthNonce(provider);
      final credential = await services.providers.credential(provider, nonce);
      if (credential == null) return; // Dismissed: not an error.
      final result = await services.auth.oauthSignIn(
        provider: provider,
        idToken: credential.idToken,
        nonce: nonce,
        name: credential.name,
      );
      if (result.needsSignup) {
        if (!mounted) return;
        context.push('/oauth/signup', extra: result.signup);
        return;
      }
      await _handleResult(result, services);
    } on ApiException catch (e) {
      // OAUTH_LINK_REQUIRED carries its own explanation: the address already has a Nexora account, which
      // is never linked on the strength of an email match. Sign in with the password, then connect the
      // provider from Security settings.
      setState(() => _error = e.message);
    } catch (_) {
      setState(() => _error = 'That sign-in did not complete. Please try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  void dispose() {
    _identifier.dispose();
    _password.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _submitPassword() async {
    final identifier = _identifier.text.trim();
    final password = _password.text; // not trimmed: whitespace can be part of a password
    if (identifier.isEmpty || password.isEmpty) {
      setState(() => _error = 'Enter your email or username and your password.');
      return;
    }

    final services = NexoraScope.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });

    try {
      final result = await services.auth.login(identifier: identifier, password: password);
      await _handleResult(result, services);
    } on ApiException catch (e) {
      setState(() => _error = e.message);
    } catch (_) {
      setState(() => _error = 'Something went wrong. Please try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _submitMfa() async {
    final code = _code.text.trim();
    final ticket = _mfaTicket;
    if (ticket == null) return;
    if (code.isEmpty) {
      setState(() => _error = 'Enter the code from your authenticator.');
      return;
    }

    final services = NexoraScope.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });

    try {
      final result = await services.auth.completeMfa(mfaTicket: ticket, code: code);
      await _handleResult(result, services);
    } on ApiException catch (e) {
      setState(() => _error = e.message);
    } catch (_) {
      setState(() => _error = 'Something went wrong. Please try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _handleResult(LoginResult result, Services services) async {
    if (result.needsMfa) {
      setState(() => _mfaTicket = result.mfaTicket);
      return;
    }
    final tokens = result.tokens;
    if (tokens == null) {
      setState(() => _error = 'Sign-in did not return a usable session. Try again.');
      return;
    }
    // adoptSession drives the SessionController, which flips the root to the signed-in shell.
    await services.session.adoptSession(tokens);
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final onMfa = _mfaTicket != null;

    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(Space.x24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    Brand.name,
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                          fontWeight: FontWeight.w700,
                          color: colors.accent,
                        ),
                  ),
                  const SizedBox(height: Space.x8),
                  Text(
                    Brand.tagline,
                    textAlign: TextAlign.center,
                    style: TextStyle(color: colors.textMuted),
                  ),
                  const SizedBox(height: Space.x32),
                  if (_error != null) _ErrorBanner(_error!),
                  if (onMfa) ..._mfaFields() else ..._passwordFields(),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  List<Widget> _passwordFields() {
    return [
      Text('Sign in', style: Theme.of(context).textTheme.titleLarge),
      const SizedBox(height: Space.x16),
      TextField(
        controller: _identifier,
        decoration: const InputDecoration(labelText: 'Email or username'),
        keyboardType: TextInputType.emailAddress,
        autocorrect: false,
        textInputAction: TextInputAction.next,
        enabled: !_busy,
      ),
      const SizedBox(height: Space.x12),
      TextField(
        controller: _password,
        decoration: const InputDecoration(labelText: 'Password'),
        obscureText: true,
        textInputAction: TextInputAction.done,
        onSubmitted: (_) => _submitPassword(),
        enabled: !_busy,
      ),
      const SizedBox(height: Space.x20),
      FilledButton(
        onPressed: _busy ? null : _submitPassword,
        child: _busy
            ? const _ButtonSpinner()
            : const Text('Continue'),
      ),
      ..._alternativeSignIns(),
      const SizedBox(height: Space.x8),
      // `AuthService.forgotPassword` existed from the start and nothing called it, so there was no way
      // to recover an account from the mobile app at all. Brief §72 lists account recovery as launch
      // scope, which makes a missing entry point a launch blocker rather than a polish item.
      TextButton(
        onPressed: _busy ? null : () => context.push('/forgot-password'),
        child: const Text('Forgot password?'),
      ),
      const SizedBox(height: Space.x8),
      TextButton(
        onPressed: _busy ? null : () => context.push('/register'),
        child: const Text('Create an account'),
      ),
      TextButton(
        onPressed: _busy ? null : () => context.push('/verify'),
        child: const Text('I have a verification code'),
      ),
    ];
  }

  /// Only what this build and this server can both complete. A button for an unconfigured provider would
  /// be one that always fails.
  List<Widget> _alternativeSignIns() {
    final config = NexoraScope.of(context).config.config;
    final google = SocialSignIn.googleAvailable(config);
    final apple = SocialSignIn.appleAvailable(config);
    final phone = config.capability('phoneSignIn');
    if (!google && !apple && !phone) return const [];
    return [
      const SizedBox(height: Space.x16),
      Row(
        children: [
          const Expanded(child: Divider()),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: Space.x8),
            child: Text('or', style: TextStyle(color: context.colors.textSubtle)),
          ),
          const Expanded(child: Divider()),
        ],
      ),
      const SizedBox(height: Space.x16),
      if (apple) ...[
        OutlinedButton.icon(
          onPressed: _busy ? null : () => _providerSignIn('apple'),
          icon: const Icon(Icons.apple),
          label: const Text('Continue with Apple'),
        ),
        const SizedBox(height: Space.x8),
      ],
      if (google) ...[
        OutlinedButton.icon(
          onPressed: _busy ? null : () => _providerSignIn('google'),
          icon: const Icon(Icons.g_mobiledata, size: 28),
          label: const Text('Continue with Google'),
        ),
        const SizedBox(height: Space.x8),
      ],
      if (phone)
        OutlinedButton.icon(
          onPressed: _busy ? null : () => context.push('/login/phone'),
          icon: const Icon(Icons.sms_outlined),
          label: const Text('Sign in with a text message'),
        ),
    ];
  }

  List<Widget> _mfaFields() {
    return [
      Text('Confirm it\u2019s you', style: Theme.of(context).textTheme.titleLarge),
      const SizedBox(height: Space.x8),
      Text(
        'This account has a second factor enrolled.',
        style: TextStyle(color: context.colors.textMuted),
      ),
      const SizedBox(height: Space.x16),
      TextField(
        controller: _code,
        decoration: const InputDecoration(labelText: 'Authentication code'),
        keyboardType: TextInputType.number,
        autofocus: true,
        textInputAction: TextInputAction.done,
        onSubmitted: (_) => _submitMfa(),
        enabled: !_busy,
      ),
      const SizedBox(height: Space.x8),
      Text(
        'Enter the six-digit code from your authenticator, or a recovery code.',
        style: TextStyle(color: context.colors.textSubtle, fontSize: 12),
      ),
      const SizedBox(height: Space.x20),
      FilledButton(
        onPressed: _busy ? null : _submitMfa,
        child: _busy ? const _ButtonSpinner() : const Text('Verify'),
      ),
      TextButton(
        onPressed: _busy ? null : () => setState(() => _mfaTicket = null),
        child: const Text('Back'),
      ),
    ];
  }
}

class _ErrorBanner extends StatelessWidget {
  const _ErrorBanner(this.message);
  final String message;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Container(
      margin: const EdgeInsets.only(bottom: Space.x16),
      padding: const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x8),
      decoration: BoxDecoration(
        color: colors.dangerSubtle,
        borderRadius: BorderRadius.circular(Radii.md),
      ),
      child: Text(message, style: TextStyle(color: colors.danger)),
    );
  }
}

class _ButtonSpinner extends StatelessWidget {
  const _ButtonSpinner();
  @override
  Widget build(BuildContext context) {
    return const SizedBox(
      height: 18,
      width: 18,
      child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
    );
  }
}
