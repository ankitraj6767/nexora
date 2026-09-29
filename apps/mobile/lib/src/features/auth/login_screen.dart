import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/auth.dart';
import '../../services/services.dart';
import '../../services/social_sign_in.dart';
import '../../theme/brand.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import 'passkey_sign_in.dart';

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

  /// The second factors the account has, from the MFA challenge: `totp`, `recovery-code`, `webauthn`.
  List<String> _mfaMethods = const [];

  /// The new-device step, when the server asked for one. Held in state for the same reason as the MFA ticket.
  LoginResult? _device;
  String? _notice;

  /// How the first factor was given, for `login_completed`: `password`, `google`, `apple` or `passkey`.
  String _method = 'password';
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
    final l10n = L10n.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final nonce = await services.auth.oauthNonce(provider);
      final credential = await services.providers.credential(provider, nonce);
      if (credential == null) return; // Dismissed: not an error.
      _method = provider;
      final result = await services.auth.oauthSignIn(
        provider: provider,
        idToken: credential.idToken,
        nonce: nonce,
        name: credential.name,
      );
      if (result.needsSignup) {
        services.analytics.record('registration_started', properties: {'method': provider});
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
      setState(() => _error = l10n.loginScreenProviderFailed);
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
    final l10n = L10n.of(context);
    if (identifier.isEmpty || password.isEmpty) {
      setState(() => _error = l10n.loginScreenMissingCredentials);
      return;
    }

    final services = NexoraScope.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });

    try {
      _method = 'password';
      final result = await services.auth.login(identifier: identifier, password: password);
      await _handleResult(result, services);
    } on ApiException catch (e) {
      setState(() => _error = e.message);
    } catch (_) {
      setState(() => _error = l10n.stateErrorGeneric);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _submitMfa() async {
    final code = _code.text.trim();
    final ticket = _mfaTicket;
    if (ticket == null) return;
    final l10n = L10n.of(context);
    if (code.isEmpty) {
      setState(() => _error = l10n.loginScreenMfaCodeRequired);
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
      setState(() => _error = l10n.stateErrorGeneric);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _submitDevice() async {
    final device = _device;
    if (device == null) return;
    final l10n = L10n.of(context);
    final code = _code.text.replaceAll(RegExp(r'\s'), '');
    if (!RegExp(r'^[0-9]{6}$').hasMatch(code)) {
      setState(() => _error = l10n.loginDeviceCodeRequired);
      return;
    }
    final services = NexoraScope.of(context);
    setState(() {
      _busy = true;
      _error = null;
      _notice = null;
    });
    try {
      final result =
          await services.auth.verifyDevice(deviceTicket: device.deviceTicket!, code: code);
      await _handleResult(result, services);
    } on ApiException catch (e) {
      if (e.code == 'SESSION_REVOKED') {
        // The ticket is dead: expired, used up, or from another device. Only the password step issues a new one.
        setState(() {
          _device = null;
          _code.clear();
          _error = l10n.loginDeviceExpired;
        });
      } else {
        setState(() => _error = e.message);
      }
    } catch (_) {
      setState(() => _error = l10n.stateErrorGeneric);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _resendDevice() async {
    final device = _device;
    if (device == null) return;
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    setState(() {
      _busy = true;
      _error = null;
      _notice = null;
    });
    try {
      final result = await services.auth.resendDeviceCode(device.deviceTicket!);
      setState(() {
        if (result.needsDeviceVerification) _device = result;
        _notice = l10n.loginDeviceResent;
      });
    } on ApiException catch (e) {
      if (e.code == 'SESSION_REVOKED') {
        setState(() {
          _device = null;
          _error = l10n.loginDeviceExpired;
        });
      } else {
        setState(() => _error = e.message);
      }
    } catch (_) {
      setState(() => _error = l10n.stateErrorGeneric);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _handleResult(LoginResult result, Services services) async {
    if (result.needsDeviceVerification) {
      setState(() {
        _device = result;
        _code.clear();
      });
      return;
    }
    if (result.needsMfa) {
      setState(() {
        _mfaTicket = result.mfaTicket;
        _mfaMethods = result.methods;
      });
      return;
    }
    final tokens = result.tokens;
    if (tokens == null) {
      setState(() => _error = L10n.of(context).loginScreenNoSession);
      return;
    }
    // Recorded before the session is adopted, so it is queued as the strictly-necessary event it is; the queue
    // then holds it until the account's consent is known, and drops it if analytics is off.
    services.analytics.record('login_completed', properties: {
      'method': _method,
      // A passkey alone counts: it required user verification, and the server treats amr ["webauthn"] as MFA.
      'mfaUsed': _mfaTicket != null || _method == 'passkey',
    });
    // adoptSession drives the SessionController, which flips the root to the signed-in shell.
    await services.session.adoptSession(tokens);
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final onMfa = _mfaTicket != null;
    final onDevice = _device != null;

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
                  if (_notice != null)
                    Padding(
                      padding: const EdgeInsets.only(bottom: Space.x12),
                      child: Semantics(
                        liveRegion: true,
                        child: Text(_notice!, style: TextStyle(color: colors.textMuted)),
                      ),
                    ),
                  if (onDevice)
                    ..._deviceFields()
                  else if (onMfa)
                    ..._mfaFields()
                  else
                    ..._passwordFields(),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  List<Widget> _passwordFields() {
    final l10n = L10n.of(context);
    return [
      Text(l10n.authSignIn, style: Theme.of(context).textTheme.titleLarge),
      const SizedBox(height: Space.x16),
      TextField(
        controller: _identifier,
        decoration: InputDecoration(labelText: l10n.authEmailOrHandle),
        keyboardType: TextInputType.emailAddress,
        autocorrect: false,
        textInputAction: TextInputAction.next,
        enabled: !_busy,
      ),
      const SizedBox(height: Space.x12),
      TextField(
        controller: _password,
        decoration: InputDecoration(labelText: l10n.authPassword),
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
            : Text(l10n.loginScreenContinue),
      ),
      ..._alternativeSignIns(),
      const SizedBox(height: Space.x8),
      // `AuthService.forgotPassword` existed from the start and nothing called it, so there was no way
      // to recover an account from the mobile app at all. Brief §72 lists account recovery as launch
      // scope, which makes a missing entry point a launch blocker rather than a polish item.
      TextButton(
        onPressed: _busy ? null : () => context.push('/forgot-password'),
        child: Text(l10n.authForgotPassword),
      ),
      const SizedBox(height: Space.x8),
      TextButton(
        onPressed: _busy ? null : () => context.push('/register'),
        child: Text(l10n.welcomeCreateAccount),
      ),
      TextButton(
        onPressed: _busy ? null : () => context.push('/verify'),
        child: Text(l10n.loginScreenHaveCode),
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
    final passkey = passwordlessPasskeyAvailable(config);
    if (!google && !apple && !phone && !passkey) return const [];
    final l10n = L10n.of(context);
    return [
      const SizedBox(height: Space.x16),
      Row(
        children: [
          const Expanded(child: Divider()),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: Space.x8),
            child: Text(l10n.loginScreenOr, style: TextStyle(color: context.colors.textSubtle)),
          ),
          const Expanded(child: Divider()),
        ],
      ),
      const SizedBox(height: Space.x16),
      if (passkey) ...[
        OutlinedButton.icon(
          key: const Key('login-passkey-alone'),
          onPressed: _busy ? null : _submitPasswordlessPasskey,
          icon: const Icon(Icons.key),
          label: Text(l10n.loginScreenSignInWithPasskey),
        ),
        const SizedBox(height: Space.x8),
      ],
      if (apple) ...[
        OutlinedButton.icon(
          onPressed: _busy ? null : () => _providerSignIn('apple'),
          icon: const Icon(Icons.apple),
          label: Text(l10n.loginScreenContinueApple),
        ),
        const SizedBox(height: Space.x8),
      ],
      if (google) ...[
        OutlinedButton.icon(
          onPressed: _busy ? null : () => _providerSignIn('google'),
          icon: const Icon(Icons.g_mobiledata, size: 28),
          label: Text(l10n.loginScreenContinueGoogle),
        ),
        const SizedBox(height: Space.x8),
      ],
      if (phone)
        OutlinedButton.icon(
          onPressed: _busy ? null : () => context.push('/login/phone'),
          icon: const Icon(Icons.sms_outlined),
          label: Text(l10n.loginScreenSignInWithText),
        ),
    ];
  }

  List<Widget> _deviceFields() {
    final l10n = L10n.of(context);
    final device = _device!;
    final destination = device.deviceDestinationHint ?? '';
    return [
      Text(l10n.loginDeviceTitle, style: Theme.of(context).textTheme.titleLarge),
      const SizedBox(height: Space.x8),
      Text(
        device.deviceChannel == 'SMS'
            ? l10n.loginDeviceLeadSms(destination)
            : l10n.loginDeviceLeadEmail(destination),
        style: TextStyle(color: context.colors.textMuted),
      ),
      const SizedBox(height: Space.x16),
      TextField(
        key: const Key('device-code'),
        controller: _code,
        decoration: InputDecoration(labelText: l10n.loginDeviceCodeLabel),
        keyboardType: TextInputType.number,
        autofillHints: const [AutofillHints.oneTimeCode],
        maxLength: 8,
        autofocus: true,
        textInputAction: TextInputAction.done,
        onSubmitted: (_) => _submitDevice(),
        enabled: !_busy,
      ),
      const SizedBox(height: Space.x12),
      FilledButton(
        onPressed: _busy ? null : _submitDevice,
        child: _busy ? const _ButtonSpinner() : Text(l10n.loginScreenVerify),
      ),
      TextButton(
        onPressed: _busy ? null : _resendDevice,
        child: Text(l10n.loginDeviceResend),
      ),
      TextButton(
        onPressed: _busy
            ? null
            : () => setState(() {
                  _device = null;
                  _notice = null;
                  _code.clear();
                }),
        child: Text(l10n.loginScreenBack),
      ),
    ];
  }

  /// "Sign in with a passkey": no password first. The result goes through [_handleResult] like every other
  /// sign-in, so a new-device step, should the server ever ask for one here, is handled the same way.
  Future<void> _submitPasswordlessPasskey() async {
    final services = NexoraScope.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      _method = 'passkey';
      final outcome = await signInWithPasskeyAlone(context);
      if (!mounted) return;
      switch (outcome) {
        case PasskeySignedIn(:final result):
          await _handleResult(result, services);
        case PasskeyCancelled():
          break;
        case PasskeyFailed(:final message):
          setState(() => _error = message);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// The passkey factor: the platform sheet, then the same session hand-off as a code.
  Future<void> _submitPasskey() async {
    final ticket = _mfaTicket;
    if (ticket == null) return;
    final services = NexoraScope.of(context);
    final l10n = L10n.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final outcome = await signInWithPasskey(context, ticket);
      if (!mounted) return;
      switch (outcome) {
        case PasskeySignedIn(:final result):
          await _handleResult(result, services);
        case PasskeyCancelled():
          break;
        case PasskeyFailed(:final message, :final ticketSpent):
          setState(() {
            _error = ticketSpent ? l10n.loginScreenPasskeyTicketExpired : message;
            if (ticketSpent) _mfaTicket = null;
          });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  List<Widget> _mfaFields() {
    final l10n = L10n.of(context);
    final passkey = passkeySignInAvailable(_mfaMethods);
    // As on the web: a code field only for accounts with a code factor, unless a passkey cannot be offered
    // on this build — then the field stays, since it is the only way through.
    final codeFactor = _mfaMethods.isEmpty ||
        _mfaMethods.contains('totp') ||
        _mfaMethods.contains('recovery-code') ||
        !passkey;
    return [
      Text(l10n.loginScreenConfirmItsYou, style: Theme.of(context).textTheme.titleLarge),
      const SizedBox(height: Space.x8),
      Text(
        l10n.loginScreenSecondFactorEnrolled,
        style: TextStyle(color: context.colors.textMuted),
      ),
      const SizedBox(height: Space.x16),
      if (passkey) ...[
        FilledButton.icon(
          key: const Key('login-passkey'),
          onPressed: _busy ? null : _submitPasskey,
          icon: const Icon(Icons.key),
          label: Text(l10n.loginScreenUsePasskey),
        ),
        if (codeFactor) ...[
          const SizedBox(height: Space.x12),
          Text(
            l10n.loginScreenOrUseCode,
            textAlign: TextAlign.center,
            style: TextStyle(color: context.colors.textSubtle),
          ),
          const SizedBox(height: Space.x12),
        ],
      ],
      if (codeFactor) ..._codeFields(l10n),
      TextButton(
        onPressed: _busy ? null : () => setState(() => _mfaTicket = null),
        child: Text(l10n.loginScreenBack),
      ),
    ];
  }

  List<Widget> _codeFields(L10n l10n) {
    return [
      TextField(
        controller: _code,
        decoration: InputDecoration(labelText: l10n.loginScreenAuthCode),
        keyboardType: TextInputType.number,
        autofocus: true,
        textInputAction: TextInputAction.done,
        onSubmitted: (_) => _submitMfa(),
        enabled: !_busy,
      ),
      const SizedBox(height: Space.x8),
      Text(
        l10n.loginScreenMfaHelper,
        style: TextStyle(color: context.colors.textSubtle, fontSize: 12),
      ),
      const SizedBox(height: Space.x20),
      FilledButton(
        onPressed: _busy ? null : _submitMfa,
        child: _busy ? const _ButtonSpinner() : Text(l10n.loginScreenVerify),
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
