import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../theme/brand.dart';

/// How the new account proves who it is: an emailed code, or — where the server can text — a texted one.
enum RegisterMethod { email, phone }

/// Account creation.
///
///  - **By email.** The API returns a uniform pending acknowledgement (identical whether the address was
///    free or taken), and the flow moves to email verification with the address carried forward so the
///    user does not retype it.
///  - **By phone**, offered only when the server's `phoneSignIn` capability is on. The number is texted a
///    code (`/auth/register/phone/start`, again uniform for a taken number), then the code and the profile
///    fields go to `/auth/register/phone/verify`, which creates the account and signs it straight in — the
///    same token response and the same session adoption as email verification.
class RegisterScreen extends StatefulWidget {
  const RegisterScreen({super.key, this.inviteToken});

  /// From the invite link the app was opened with (`/join/:token` → Create account), sent as
  /// `inviteToken` on either path so the new account is connected to whoever invited it — once the
  /// address is verified by email, or at once by phone, where the code is the verification.
  final String? inviteToken;

  @override
  State<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends State<RegisterScreen> {
  final _handle = TextEditingController();
  final _displayName = TextEditingController();
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _phone = TextEditingController();
  final _code = TextEditingController();
  // The device's region, when it has one: a sensible default the person can correct.
  final _country = TextEditingController(
    text: WidgetsBinding.instance.platformDispatcher.locale.countryCode?.toUpperCase() ?? '',
  );
  DateTime? _birthDate;
  RegisterMethod _method = RegisterMethod.email;

  /// The server's masked number once a code has been requested; null before. Its presence is the code step.
  String? _codeSentTo;
  String? _error;
  bool _busy = false;
  bool _configRequested = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_configRequested) return;
    _configRequested = true;
    // The phone option depends on a server capability that a cold start straight to registration may not
    // have fetched yet.
    final config = NexoraScope.of(context).config;
    if (!config.isLoaded) {
      config.ensureLoaded().then((_) {
        if (mounted) setState(() {});
      });
    }
  }

  @override
  void dispose() {
    _handle.dispose();
    _displayName.dispose();
    _email.dispose();
    _password.dispose();
    _phone.dispose();
    _code.dispose();
    _country.dispose();
    super.dispose();
  }

  Future<void> _pickBirthDate() async {
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: DateTime(now.year - 18, now.month, now.day),
      firstDate: DateTime(1905),
      lastDate: now,
      helpText: L10n.of(context).registerScreenBirthDateHelp,
    );
    if (picked != null) setState(() => _birthDate = picked);
  }

  String _localeTag() {
    final locale = Localizations.localeOf(context);
    return locale.countryCode == null ? locale.languageCode : '${locale.languageCode}-${locale.countryCode}';
  }

  Future<void> _submit() async {
    final handle = _handle.text.trim().toLowerCase();
    final displayName = _displayName.text.trim();
    final email = _email.text.trim();
    final password = _password.text;
    final birthDate = _birthDate;
    final l10n = L10n.of(context);
    if (handle.isEmpty || displayName.isEmpty || email.isEmpty || password.isEmpty) {
      setState(() => _error = l10n.registerScreenFillAll);
      return;
    }
    if (birthDate == null) {
      setState(() => _error = l10n.registerScreenBirthDateRequired);
      return;
    }
    final services = NexoraScope.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await services.auth.register(
        handle: handle,
        displayName: displayName,
        email: email,
        password: password,
        birthDate: birthDate,
        inviteToken: widget.inviteToken,
      );
      services.analytics.record('registration_started', properties: {'method': 'email'});
      if (!mounted) return;
      // `go` rather than `push`: the register screen must not stay on the stack behind verification,
      // or the back gesture returns to a filled-in form for an account that already exists.
      context.go('/verify?email=${Uri.encodeQueryComponent(email)}');
    } on ApiException catch (e) {
      setState(() => _error = e.message);
    } catch (_) {
      setState(() => _error = l10n.stateErrorGeneric);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  // ------------------------------------------------------------------ phone path

  /// Checks everything but the code before a text is sent: every text is billed, and a form that fails
  /// only after the code arrives wastes one.
  String? _validatePhoneForm(L10n l10n) {
    if (_handle.text.trim().isEmpty || _displayName.text.trim().isEmpty) return l10n.registerScreenFillAll;
    final phone = _phone.text.trim();
    if (!phone.startsWith('+') || phone.replaceAll(RegExp(r'[^0-9]'), '').length < 8) {
      return l10n.phoneSignInNumberInvalid;
    }
    if (_birthDate == null) return l10n.registerScreenBirthDateRequired;
    if (!RegExp(r'^[A-Za-z]{2}$').hasMatch(_country.text.trim())) return l10n.registerScreenCountryInvalid;
    return null;
  }

  /// The server's message for the first field it named, else its overall message. The same mapping the
  /// other auth screens use: the server writes these to be shown.
  String _describe(ApiException e) {
    const fields = [
      'phoneE164',
      'phone',
      'code',
      'handle',
      'displayName',
      'password',
      'birthDate',
      'country',
      'inviteToken',
    ];
    for (final field in fields) {
      final message = e.fieldMessage(field);
      if (message != null) return message;
    }
    return e.message;
  }

  Future<void> _runPhone(Future<void> Function(Services services) action) async {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action(services);
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = _describe(e));
    } catch (_) {
      if (mounted) setState(() => _error = l10n.stateErrorGeneric);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _sendPhoneCode() async {
    final invalid = _validatePhoneForm(L10n.of(context));
    if (invalid != null) {
      setState(() => _error = invalid);
      return;
    }
    final locale = _localeTag();
    await _runPhone((services) async {
      final pending = await services.auth.startPhoneRegistration(
        phoneE164: _phone.text.trim(),
        locale: locale,
      );
      services.analytics.record('registration_started', properties: {'method': 'phone'});
      if (!mounted) return;
      setState(() {
        _codeSentTo = pending.destinationHint.isEmpty ? _phone.text.trim() : pending.destinationHint;
        _code.clear();
      });
    });
  }

  Future<void> _verifyPhone() async {
    final l10n = L10n.of(context);
    final invalid = _validatePhoneForm(l10n);
    if (invalid != null) {
      setState(() => _error = invalid);
      return;
    }
    final code = _code.text.trim();
    if (!RegExp(r'^[0-9]{6}$').hasMatch(code)) {
      setState(() => _error = l10n.phoneSignInCodeInvalid);
      return;
    }
    final locale = _localeTag();
    await _runPhone((services) async {
      final tokens = await services.auth.verifyPhoneRegistration(
        phone: _phone.text.trim(),
        code: code,
        handle: _handle.text.trim().toLowerCase(),
        displayName: _displayName.text.trim(),
        // Not trimmed: whitespace can be part of a password. Empty means "none", which the server allows.
        password: _password.text.isEmpty ? null : _password.text,
        birthDate: _birthDate!,
        country: _country.text.trim().toUpperCase(),
        locale: locale,
        inviteToken: widget.inviteToken,
      );
      services.analytics.record('registration_completed', properties: {'method': 'phone'});
      // The same hand-off as email verification: the router swaps to the signed-in shell.
      await services.session.adoptSession(tokens, newRegistration: true);
    });
  }

  void _changeNumber() => setState(() {
        _codeSentTo = null;
        _code.clear();
        _error = null;
      });

  void _selectMethod(RegisterMethod method) => setState(() {
        _method = method;
        _error = null;
      });

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    final phoneAvailable = NexoraScope.of(context).config.config.capability('phoneSignIn');
    // Never draw the phone form on a server that cannot text, even if it was chosen before a reload.
    final method = phoneAvailable ? _method : RegisterMethod.email;
    return Scaffold(
      appBar: AppBar(title: Text(l10n.authCreateAccount)),
      body: SafeArea(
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
                    padding:
                        const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x8),
                    decoration: BoxDecoration(
                      color: colors.dangerSubtle,
                      borderRadius: BorderRadius.circular(Radii.md),
                    ),
                    child: Semantics(
                      liveRegion: true,
                      child: Text(_error!, style: TextStyle(color: colors.danger)),
                    ),
                  ),
                if (phoneAvailable) ...[
                  SegmentedButton<RegisterMethod>(
                    segments: [
                      ButtonSegment(
                        value: RegisterMethod.email,
                        icon: const Icon(Icons.mail_outline),
                        label: Text(l10n.authChannelEmail),
                      ),
                      ButtonSegment(
                        value: RegisterMethod.phone,
                        icon: const Icon(Icons.sms_outlined),
                        label: Text(l10n.authChannelPhone),
                      ),
                    ],
                    selected: {method},
                    onSelectionChanged:
                        _busy ? null : (selection) => _selectMethod(selection.first),
                  ),
                  const SizedBox(height: Space.x16),
                ],
                if (widget.inviteToken != null) ...[
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Icon(Icons.mail_outline, size: 18, color: colors.textMuted),
                      const SizedBox(width: Space.x8),
                      Expanded(
                        child: Text(
                          method == RegisterMethod.phone
                              ? l10n.registerScreenInvitedPhone
                              : l10n.registerScreenInvited,
                          style: TextStyle(color: colors.textMuted, fontSize: 13, height: 1.4),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: Space.x16),
                ],
                TextField(
                  controller: _displayName,
                  decoration: InputDecoration(labelText: l10n.registerScreenName),
                  textInputAction: TextInputAction.next,
                  enabled: !_busy,
                ),
                const SizedBox(height: Space.x12),
                TextField(
                  controller: _handle,
                  decoration: InputDecoration(
                    labelText: l10n.registerScreenUsername,
                    prefixText: '@',
                    helperText: l10n.registerScreenUsernameHelper,
                  ),
                  autocorrect: false,
                  textInputAction: TextInputAction.next,
                  enabled: !_busy,
                ),
                const SizedBox(height: Space.x12),
                ...switch (method) {
                  RegisterMethod.email => _emailFields(colors, l10n),
                  RegisterMethod.phone => _phoneFields(colors, l10n),
                },
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _birthDateField(NexoraColors colors, L10n l10n) => InkWell(
        onTap: _busy ? null : _pickBirthDate,
        borderRadius: BorderRadius.circular(Radii.md),
        child: InputDecorator(
          decoration: InputDecoration(labelText: l10n.registerScreenBirthDate),
          child: Text(
            _birthDate == null
                ? l10n.registerScreenTapToChoose
                : '${_birthDate!.day}/${_birthDate!.month}/${_birthDate!.year}',
            style: TextStyle(
              color: _birthDate == null ? colors.textSubtle : colors.text,
            ),
          ),
        ),
      );

  Widget _busyOr(String label) => _busy
      ? const SizedBox(
          height: 18,
          width: 18,
          child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
        )
      : Text(label);

  List<Widget> _emailFields(NexoraColors colors, L10n l10n) => [
        TextField(
          controller: _email,
          decoration: InputDecoration(labelText: l10n.registerScreenEmail),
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
          enabled: !_busy,
        ),
        const SizedBox(height: Space.x12),
        _birthDateField(colors, l10n),
        const SizedBox(height: Space.x24),
        FilledButton(
          onPressed: _busy ? null : _submit,
          child: _busyOr(l10n.authCreateAccount),
        ),
        const SizedBox(height: Space.x12),
        Text(
          l10n.registerScreenAgeNote(Brand.name),
          style: TextStyle(color: colors.textSubtle, fontSize: 12),
        ),
      ];

  List<Widget> _phoneFields(NexoraColors colors, L10n l10n) {
    final codeSentTo = _codeSentTo;
    return [
      TextField(
        controller: _phone,
        decoration: InputDecoration(
          labelText: l10n.phoneSignInNumberLabel,
          hintText: '+91 98765 43210',
        ),
        keyboardType: TextInputType.phone,
        autofillHints: const [AutofillHints.telephoneNumber],
        inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9+ \-]'))],
        textInputAction: TextInputAction.next,
        // Fixed once a code is out: the code is bound to this number. "Use a different number" unlocks it.
        enabled: !_busy && codeSentTo == null,
      ),
      const SizedBox(height: Space.x12),
      TextField(
        controller: _password,
        decoration: InputDecoration(
          labelText: l10n.registerScreenPasswordOptional,
          helperText: l10n.registerScreenPasswordOptionalHelper,
          helperMaxLines: 3,
        ),
        obscureText: true,
        autofillHints: const [AutofillHints.newPassword],
        enabled: !_busy,
      ),
      const SizedBox(height: Space.x12),
      _birthDateField(colors, l10n),
      const SizedBox(height: Space.x12),
      TextField(
        controller: _country,
        decoration: InputDecoration(
          labelText: l10n.registerScreenCountry,
          helperText: l10n.registerScreenCountryHelper,
          helperMaxLines: 2,
          counterText: '',
        ),
        maxLength: 2,
        textCapitalization: TextCapitalization.characters,
        autocorrect: false,
        inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[A-Za-z]'))],
        enabled: !_busy,
      ),
      const SizedBox(height: Space.x24),
      if (codeSentTo == null)
        FilledButton(
          onPressed: _busy ? null : _sendPhoneCode,
          child: _busyOr(l10n.phoneSignInSendCode),
        )
      else ...[
        Text(
          l10n.registerScreenPhoneCodeSent(codeSentTo),
          style: TextStyle(color: colors.textMuted),
        ),
        const SizedBox(height: Space.x12),
        TextField(
          controller: _code,
          decoration: InputDecoration(labelText: l10n.phoneSignInCodeLabel),
          keyboardType: TextInputType.number,
          autofillHints: const [AutofillHints.oneTimeCode],
          maxLength: 6,
          autofocus: true,
          inputFormatters: [FilteringTextInputFormatter.digitsOnly],
          textInputAction: TextInputAction.done,
          onSubmitted: (_) => _verifyPhone(),
          enabled: !_busy,
        ),
        const SizedBox(height: Space.x12),
        FilledButton(
          onPressed: _busy ? null : _verifyPhone,
          child: _busyOr(l10n.authCreateAccount),
        ),
        TextButton(
          onPressed: _busy ? null : _sendPhoneCode,
          child: Text(l10n.phoneSignInResend),
        ),
        TextButton(
          onPressed: _busy ? null : _changeNumber,
          child: Text(l10n.phoneSignInDifferentNumber),
        ),
      ],
      const SizedBox(height: Space.x12),
      Text(
        l10n.registerScreenAgeNotePhone(Brand.name),
        style: TextStyle(color: colors.textSubtle, fontSize: 12),
      ),
    ];
  }
}
