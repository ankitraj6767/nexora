import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../config/environment.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../core/api_exception.dart';
import '../../models/auth.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../services/social_sign_in.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/states.dart';
import '../../widgets/step_up.dart';
import 'passkey_enrolment.dart';

/// Password, phone number, connected Google/Apple accounts, two-factor, passkeys and sign-in history.
///
/// Sensitive changes are confirmed the way the server asks for them: the current password on an account
/// without a second factor, a step-up (a fresh authenticator code) on one with it. `confirmWith` from the
/// phone and connected-account status says which, and [withStepUp] handles the second case when the
/// server answers `STEP_UP_REQUIRED`.
class SecurityScreen extends StatefulWidget {
  const SecurityScreen({super.key});

  @override
  State<SecurityScreen> createState() => _SecurityScreenState();
}

typedef _HistoryScope = ({Services services, String actor, int epoch});

class _SecurityScreenState extends State<SecurityScreen> {
  late final Services _totpServices;
  late final StreamSubscription<void> _totpEpochChanges;
  _HistoryScope? _totpScope;
  int _totpGeneration = 0;
  bool _totpLoading = false;
  bool? _verifiedTotp;
  List<OwnPasskey>? _passkeys;
  _HistoryScope? _passkeyScope;
  int _passkeyGeneration = 0;
  bool _passkeysLoading = false;
  List<SignInEvent>? _signIns;
  _HistoryScope? _historyScope;
  int _historyGeneration = 0;
  bool _historyLoading = false;
  _HistoryScope? _contactScope;
  int _securityGeneration = 0;
  PhoneStatus? _phone;
  ConnectedAccounts? _connected;
  Object? _error;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _totpServices = NexoraScope.of(context);
    _totpServices.session.addListener(_retireSecurityReadScopes);
    _totpEpochChanges = _totpServices.api.credentialEpochChanges.listen((_) {
      _retireSecurityReadScopes();
    });
    _load();
  }

  @override
  void dispose() {
    _totpEpochChanges.cancel();
    _totpServices.session.removeListener(_retireSecurityReadScopes);
    super.dispose();
  }

  void _retireSecurityReadScopes() {
    if (!mounted) return;
    final current = _currentHistoryScope(_totpServices);
    final retireTotp = _totpScope != null && _totpScope != current;
    final retirePasskeys = _passkeyScope != null && _passkeyScope != current;
    final retireContact = _contactScope != null && _contactScope != current;
    final retireHistory = _historyScope != null && _historyScope != current;
    if (!retireTotp && !retirePasskeys && !retireContact && !retireHistory) return;
    setState(() {
      if (retireContact) {
        _securityGeneration++;
        _contactScope = null;
        _phone = null;
        _connected = null;
        _loading = false;
        _error = null;
      }
      if (retireHistory) {
        _historyGeneration++;
        _historyScope = null;
        _historyLoading = false;
        _signIns = null;
      }
      if (retireTotp) {
        _totpGeneration++;
        _totpScope = null;
        _totpLoading = false;
        _verifiedTotp = null;
      }
      if (retirePasskeys) {
        _passkeyGeneration++;
        _passkeyScope = null;
        _passkeysLoading = false;
        _passkeys = null;
      }
    });
  }

  bool _isCurrentTotpRead(int generation, _HistoryScope scope) =>
      mounted &&
      generation == _totpGeneration &&
      scope == _totpScope &&
      scope == _currentHistoryScope(_totpServices);

  Future<void> _loadTotp({bool initial = false}) async {
    final scope = _currentHistoryScope(_totpServices);
    final generation = ++_totpGeneration;
    setState(() {
      _totpScope = scope;
      _totpLoading = scope != null;
      _verifiedTotp = null;
    });
    if (scope == null) return;
    bool? enrolled;
    try {
      enrolled = await _totpServices.account.currentAuthenticatorEnrollment();
    } on ApiException catch (error) {
      if (!_isCurrentTotpRead(generation, scope)) return;
      if (initial) {
        setState(() => _totpLoading = false);
        if (error.isNetwork) rethrow;
        throw StateError('Authenticator status unavailable');
      }
    }
    if (!_isCurrentTotpRead(generation, scope)) return;
    setState(() {
      _totpLoading = false;
      _verifiedTotp = enrolled;
    });
  }

  Future<void> _load() async {
    final services = _totpServices;
    final historyScope = _currentHistoryScope(services);
    final generation = ++_securityGeneration;
    bool current() => mounted && generation == _securityGeneration &&
        historyScope == _currentHistoryScope(services);
    setState(() {
      _loading = true;
      _error = null;
      _contactScope = historyScope;
      _phone = null;
      _connected = null;
    });
    try {
      if (historyScope == null) throw StateError('Current session unavailable');
      await _loadTotp(initial: true);
      if (!current()) return;
      await _loadPasskeys();
      if (!current()) return;
      await _loadSignIns();
      if (!current()) return;
      PhoneStatus? phone;
      ConnectedAccounts? connected;
      try {
        phone = await services.account.phoneStatus();
      } catch (_) {}
      if (!current()) return;
      try {
        connected = await services.account.connectedAccounts();
      } catch (_) {}
      if (!current()) return;
      setState(() {
        _phone = phone;
        _connected = connected;
        _loading = false;
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  _HistoryScope? _currentHistoryScope(Services services) {
    final actor = services.session.profileCacheOwner;
    if (actor == null ||
        services.session.status != AuthStatus.signedIn ||
        !services.session.isValidated ||
        !services.api.hasSession) {
      return null;
    }
    return (services: services, actor: actor, epoch: services.api.credentialEpoch);
  }

  Future<void> _loadPasskeys() async {
    final scope = _currentHistoryScope(_totpServices);
    final generation = ++_passkeyGeneration;
    setState(() {
      _passkeyScope = scope;
      _passkeys = null;
      _passkeysLoading = scope != null;
    });
    if (scope == null) return;
    final keys = await _totpServices.account.ownPasskeys();
    if (!mounted ||
        generation != _passkeyGeneration ||
        scope != _currentHistoryScope(_totpServices)) {
      return;
    }
    setState(() {
      _passkeysLoading = false;
      _passkeys = keys;
    });
  }

  Future<void> _loadSignIns() async {
    final services = NexoraScope.of(context);
    final scope = _currentHistoryScope(services);
    final generation = ++_historyGeneration;
    setState(() {
      _historyLoading = true;
      _historyScope = null;
      _signIns = null;
    });
    final rows = scope == null ? null : await services.account.signIns();
    if (!mounted || generation != _historyGeneration) return;
    setState(() {
      _historyLoading = false;
      if (rows != null && scope == _currentHistoryScope(NexoraScope.of(context))) {
        _signIns = rows;
        _historyScope = scope;
      }
    });
  }

  Future<void> _changePassword() async {
    final scope = SensitiveActionScope(_totpServices);
    if (!scope.current) return;
    final l10n = L10n.of(context);
    final result = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (context) => _scopedSheet(context, scope, _ChangePasswordSheet(scope: scope)),
    );
    if (result == true && mounted && scope.current) {
      showMessage(context, l10n.securityScreenPasswordChanged);
      await _load();
    }
  }

  /// A retired modal is still dismissible but no longer contains sensitive inputs or material.
  Widget _scopedSheet(BuildContext context, SensitiveActionScope scope, Widget child) =>
      ScopedSensitiveContent(scope: scope,
          retired: SafeArea(child: Padding(
            padding: const EdgeInsets.all(Space.x16),
            child: TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: Text(L10n.of(context).actionCancel),
            ),
          )), child: child);

  Future<void> _enrolTotp() async {
    final scope = SensitiveActionScope(_totpServices);
    if (!scope.current || _totpScope != _currentHistoryScope(_totpServices) ||
        _verifiedTotp != false) {
      return;
    }
    try {
      final enrolment = await scope.services.account.beginTotpEnrolment();
      if (!mounted || !scope.current) return;
      final codes = await showModalBottomSheet<List<String>>(
        context: context,
        isScrollControlled: true,
        builder: (context) => _scopedSheet(context, scope,
            _TotpEnrolmentSheet(enrolment: enrolment, scope: scope)),
      );
      if (codes != null && mounted && scope.current) {
        await _showRecoveryCodes(codes, scope);
        if (mounted && scope.current) await _load();
      }
    } catch (error) {
      if (mounted && scope.current) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _regenerateRecoveryCodes() async {
    final scope = SensitiveActionScope(_totpServices);
    if (!scope.current || _totpScope != _currentHistoryScope(_totpServices) ||
        _verifiedTotp != true) {
      return;
    }
    try {
      final codes = await withStepUp(context, scope.services.account.regenerateRecoveryCodes);
      if (codes != null && mounted && scope.current) await _showRecoveryCodes(codes, scope);
    } catch (error) {
      if (mounted && scope.current) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _showRecoveryCodes(List<String> codes, SensitiveActionScope scope) async {
    if (codes.isEmpty || !scope.current || !mounted) return;
    final l10n = L10n.of(context);
    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (context) => ScopedSensitiveContent(
        scope: scope,
        retired: AlertDialog(
          content: Text(l10n.stateErrorGeneric),
          actions: [
            TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(l10n.actionCancel)),
          ],
        ),
        child: AlertDialog(
          title: Text(l10n.securityScreenSaveCodesTitle),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                l10n.securityScreenSaveCodesBody,
                style: const TextStyle(fontSize: 13, height: 1.4),
              ),
              const SizedBox(height: Space.x12),
              SelectableText(
                codes.join('\n'),
                style: const TextStyle(fontFamily: 'monospace', fontSize: 13, height: 1.6),
              ),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () async {
                if (!scope.current) return;
                await Clipboard.setData(ClipboardData(text: codes.join('\n')));
                if (context.mounted && scope.current) Navigator.of(context).pop();
              },
              child: Text(l10n.securityScreenCopyAndClose),
            ),
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: Text(l10n.securityScreenSavedThem),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final webauthn = NexoraScope.of(context).config.config.webauthnAvailable;
    final passkeysEnrolable = webauthn && Environment.passkeysConfigured;
    final current = _currentHistoryScope(NexoraScope.of(context));
    final signIns = current != null && current == _historyScope ? _signIns : null;
    final totp = current != null && current == _totpScope ? _verifiedTotp : null;
    final totpOn = totp == true;
    final passkeys = current != null && current == _passkeyScope ? _passkeys : null;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.settingsSecurity)),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : RefreshIndicator(
                  onRefresh: _load,
                  child: ListView(
                    children: [
                      SettingsSection(
                        title: l10n.authPassword,
                        children: [
                          Material(
                            type: MaterialType.transparency,
                            child: ListTile(
                              onTap: _changePassword,
                              leading: const Icon(Icons.password),
                              title: Text(l10n.settingsChangePassword),
                              subtitle: Text(
                                l10n.securityScreenSignsOutOthers,
                                style: TextStyle(color: colors.textMuted, fontSize: 12),
                              ),
                              trailing: const Icon(Icons.chevron_right),
                            ),
                          ),
                        ],
                      ),
                      if (current != null && current == _contactScope && _phone != null && (_phone!.available || _phone!.hasNumber))
                        _phoneSection(context, _phone!),
                      if (current != null && current == _contactScope && _connected != null && _connectedSectionVisible(_connected!))
                        _connectedSection(context, _connected!),
                      SettingsSection(
                        title: l10n.settingsTwoFactor,
                        footnote: totp == null
                            ? null
                            : totpOn
                                ? l10n.securityScreenTotpOnFootnote
                                : l10n.securityScreenTotpOffFootnote,
                        children: [
                          if (_totpLoading)
                            const ListTile(title: LinearProgressIndicator())
                          else if (totp == null)
                            ListTile(
                              title: Text(l10n.securityScreenAuthenticatorApp),
                              subtitle: Text(l10n.stateErrorGeneric),
                              trailing: TextButton(
                                key: const Key('authenticator-status-retry'),
                                onPressed: _loadTotp,
                                child: Text(l10n.actionRetry),
                              ),
                            )
                          else ...[
                            ListTile(
                              leading: Icon(
                                totpOn ? Icons.verified_user : Icons.shield_outlined,
                                color: totpOn ? colors.success : colors.textMuted,
                              ),
                              title: Text(l10n.securityScreenAuthenticatorApp),
                              subtitle: Text(
                                totpOn ? l10n.privacyScreenValueOn : l10n.privacyScreenValueOff,
                                style: TextStyle(color: colors.textMuted, fontSize: 12),
                              ),
                              trailing: totpOn
                                  ? TextButton(
                                      onPressed: () => _disableTotp(),
                                      style: TextButton.styleFrom(foregroundColor: colors.danger),
                                      child: Text(l10n.notificationSettingsScreenTurnOff),
                                    )
                                  : TextButton(
                                      onPressed: _enrolTotp,
                                      child: Text(l10n.securityScreenSetUp),
                                    ),
                            ),
                            if (totpOn)
                              ListTile(
                                leading: const Icon(Icons.vpn_key_outlined),
                                title: Text(l10n.securityScreenRecoveryCodes),
                                subtitle: Text(
                                  l10n.securityScreenRegenerateBody,
                                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                                ),
                                trailing: TextButton(
                                  onPressed: _regenerateRecoveryCodes,
                                  child: Text(l10n.securityScreenRegenerate),
                                ),
                              ),
                          ],
                        ],
                      ),
                      SettingsSection(
                        title: l10n.settingsPasskeys,
                        // "Add passkey" only when the server can run the ceremony (`/meta/config`
                        // capabilities.webauthn) and this build is associated with its relying party
                        // (Environment.passkeysConfigured). Anywhere else the ceremony would be refused, so
                        // the reason is stated instead of offering a button that cannot complete (brief §69).
                        // Existing passkeys stay listed and removable either way.
                        footnote: !webauthn
                            ? l10n.securityScreenPasskeysDisabled
                            : passkeysEnrolable
                                ? l10n.securityScreenPasskeysEnrolFootnote
                                : l10n.securityScreenPasskeysFootnote,
                        children: [
                          if (passkeysEnrolable)
                            ListTile(
                              key: const Key('passkey-add'),
                              leading: const Icon(Icons.add_moderator_outlined),
                              title: Text(l10n.passkeyAddTitle),
                              minTileHeight: 48,
                              onTap: () async {
                                final added = await enrolPasskey(context);
                                if (added && mounted) await _load();
                              },
                            ),
                          if (_passkeysLoading && current == _passkeyScope)
                            const ListTile(title: LinearProgressIndicator())
                          else if (passkeys == null)
                            ListTile(
                              title: Text(l10n.securityScreenPasskeysUnavailable),
                              trailing: TextButton(
                                key: const Key('passkeys-status-retry'),
                                onPressed: current == null ? null : _loadPasskeys,
                                child: Text(l10n.actionRetry),
                              ),
                            )
                          else if (passkeys.isEmpty)
                            ListTile(
                              leading: const Icon(Icons.key_off_outlined),
                              title: Text(l10n.securityScreenNoPasskeys),
                              subtitle: Text(
                                l10n.securityScreenNoPasskeysBody,
                                style: TextStyle(color: colors.textMuted, fontSize: 12),
                              ),
                            )
                          else
                            for (final passkey in passkeys)
                              ListTile(
                                leading: const Icon(Icons.key),
                                title: Text(
                                  passkey.label ?? l10n.sessionsScreenMethodPasskey,
                                  style: const TextStyle(fontSize: 14),
                                ),
                                subtitle: Text(
                                  l10n.securityScreenPasskeyAdded(
                                    _formatDate(passkey.createdAt),
                                  ),
                                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                                ),
                                trailing: IconButton(
                                  onPressed: () => _removePasskey(passkey),
                                  icon: const Icon(Icons.delete_outline),
                                  iconSize: 18,
                                  color: colors.danger,
                                  tooltip: l10n.actionRemove,
                                ),
                              ),
                        ],
                      ),
                      SettingsSection(
                        title: l10n.settingsSignInHistory,
                        footnote: l10n.securityScreenSignInsFootnote,
                        children: [
                          if (_historyLoading)
                            const ListTile(title: LinearProgressIndicator())
                          else if (signIns == null)
                            ListTile(
                              title: Text(l10n.securityScreenSignInsUnavailable),
                              trailing: TextButton(
                                key: const Key('sign-in-history-retry'),
                                onPressed: _loadSignIns,
                                child: Text(l10n.actionRetry),
                              ),
                            )
                          else if (signIns.isEmpty)
                            ListTile(title: Text(l10n.securityScreenNothingRecorded))
                          else
                            for (final event in signIns.take(15))
                              ListTile(
                                dense: true,
                                leading: Icon(
                                  event.failed ? Icons.error_outline : Icons.check_circle_outline,
                                  size: 18,
                                  color: event.failed ? colors.danger : colors.success,
                                ),
                                title: Text(
                                  event.failed ? l10n.securityScreenFailedSignIn : l10n.securityScreenSignedIn,
                                  style: const TextStyle(fontSize: 13),
                                ),
                                subtitle: Text(
                                  [
                                    if (event.approximateCity != null) event.approximateCity!,
                                    if (event.platform != null) event.platform!,
                                    relativeTime(event.at),
                                  ].where((part) => part.isNotEmpty).join(' · '),
                                  style: TextStyle(color: colors.textMuted, fontSize: 11),
                                ),
                              ),
                        ],
                      ),
                      SettingsSection(
                        children: [
                          Material(
                            type: MaterialType.transparency,
                            child: ListTile(
                              onTap: () => context.push('/settings/sessions'),
                              leading: const Icon(Icons.devices),
                              title: Text(l10n.settingsSessions),
                              trailing: const Icon(Icons.chevron_right),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: Space.x32),
                    ],
                  ),
                ),
    );
  }

  // -------------------------------------------------------------- phone number

  Widget _phoneSection(BuildContext context, PhoneStatus phone) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return SettingsSection(
      title: l10n.securityScreenPhoneNumber,
      footnote: phone.available
          ? l10n.securityScreenPhoneFootnote
          : l10n.securityScreenPhoneUnavailable,
      children: [
        Material(
          type: MaterialType.transparency,
          child: ListTile(
          leading: Icon(Icons.phone_iphone, color: phone.hasNumber ? colors.success : colors.textMuted),
          title: Text(phone.hasNumber ? phone.number! : l10n.securityScreenNoNumber),
          subtitle: Text(
            phone.hasNumber ? l10n.securityScreenVerified : l10n.securityScreenAddNumberHint,
            style: TextStyle(color: colors.textMuted, fontSize: 12),
          ),
          trailing: phone.available
              ? TextButton(
                  onPressed: () => _changePhone(phone),
                  child: Text(phone.hasNumber ? l10n.securityScreenChange : l10n.securityScreenAdd),
                )
              : null,
          ),
        ),
        if (phone.hasNumber)
          Material(
            type: MaterialType.transparency,
            child: ListTile(
            leading: Icon(Icons.phonelink_erase, color: colors.danger),
            title: Text(l10n.securityScreenRemoveNumber, style: TextStyle(color: colors.danger)),
            onTap: () => _removePhone(phone),
            ),
          ),
      ],
    );
  }

  Future<void> _changePhone(PhoneStatus phone) async {
    final scope = SensitiveActionScope(_totpServices);
    if (!scope.current || _contactScope != _currentHistoryScope(_totpServices) ||
        !identical(_phone, phone)) {
      return;
    }
    final l10n = L10n.of(context);
    final changed = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (context) => _scopedSheet(context, scope, _PhoneSheet(status: phone, scope: scope)),
    );
    if (changed == true && mounted && scope.current) {
      showMessage(context, l10n.securityScreenNumberSaved);
      await _load();
    }
  }

  Future<void> _removePhone(PhoneStatus phone) async {
    final scope = SensitiveActionScope(_totpServices);
    if (!scope.current || _contactScope != _currentHistoryScope(_totpServices) ||
        !identical(_phone, phone)) {
      return;
    }
    final l10n = L10n.of(context);
    String? password;
    if (phone.needsPassword) {
      password = await _askPassword(
        title: l10n.securityScreenRemoveNumberTitle,
        message: l10n.securityScreenRemoveNumberPasswordBody,
        confirmLabel: l10n.actionRemove,
      );
      if (password == null) return;
    } else {
      final ok = await confirmDestructive(
        context,
        title: l10n.securityScreenRemoveNumberTitle,
        message: l10n.securityScreenRemoveNumberBody,
        confirmLabel: l10n.actionRemove,
        cancelLabel: l10n.actionCancel,
      );
      if (!ok) return;
    }
    if (!mounted || !scope.current) return;
    try {
      final done = await withStepUp(context, () async {
        await NexoraScope.of(context).account.removePhone(currentPassword: password);
        return true;
      });
      if (done != true || !scope.current || !mounted) return;
      await _load();
      if (mounted && scope.current) showMessage(context, l10n.securityScreenNumberRemoved);
    } catch (error) {
      if (mounted && scope.current) showMessage(context, _fieldOrMessage(error, 'currentPassword'), isError: true);
    }
  }

  // -------------------------------------------------------------- connected accounts

  static const _providerNames = {'GOOGLE': 'Google', 'APPLE': 'Apple'};

  /// Whether this build can run [provider]'s sheet — needed to link it, not to unlink it.
  bool _canLink(String provider) {
    final config = NexoraScope.of(context).config.config;
    return switch (provider) {
      'GOOGLE' => SocialSignIn.googleAvailable(config),
      'APPLE' => SocialSignIn.appleAvailable(config),
      _ => false,
    };
  }

  bool _connectedSectionVisible(ConnectedAccounts accounts) =>
      accounts.connected.isNotEmpty || accounts.providers.any(_canLink);

  Widget _connectedSection(BuildContext context, ConnectedAccounts accounts) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final rows = <String>{
      ...accounts.connected.map((c) => c.provider),
      ...accounts.providers.where(_canLink),
    };
    return SettingsSection(
      title: l10n.securityScreenConnectedAccounts,
      footnote: accounts.hasPassword
          ? l10n.securityScreenConnectedFootnote
          : l10n.securityScreenConnectedNoPassword,
      children: [
        for (final provider in rows)
          Builder(builder: (context) {
            final linked = accounts.linked(provider);
            final name = _providerNames[provider] ?? provider;
            return Material(
              type: MaterialType.transparency,
              child: ListTile(
              leading: Icon(
                provider == 'APPLE' ? Icons.apple : Icons.g_mobiledata,
                color: linked != null ? colors.success : colors.textMuted,
              ),
              title: Text(name),
              subtitle: Text(
                linked == null
                    ? l10n.securityScreenNotConnected
                    : (linked.email ?? l10n.securityScreenConnected),
                style: TextStyle(color: colors.textMuted, fontSize: 12),
              ),
              trailing: linked != null
                  ? TextButton(
                      onPressed: linked.linkedAtReceipt == null ? null : () => _unlink(provider, accounts),
                      style: TextButton.styleFrom(foregroundColor: colors.danger),
                      child: Text(l10n.securityScreenDisconnect),
                    )
                  : TextButton(
                      onPressed: () => _link(provider, accounts),
                      child: Text(l10n.securityScreenConnect),
                    ),
              ),
            );
          }),
      ],
    );
  }

  Future<void> _link(String provider, ConnectedAccounts accounts) async {
    final scope = SensitiveActionScope(_totpServices);
    if (!scope.current || _contactScope != _currentHistoryScope(_totpServices) ||
        !identical(_connected, accounts)) {
      return;
    }
    final l10n = L10n.of(context);
    final name = _providerNames[provider] ?? provider;
    String? password;
    if (accounts.needsPassword) {
      password = await _askPassword(
        title: l10n.securityScreenConnectTitle(name),
        message: l10n.securityScreenConnectBody(name),
        confirmLabel: l10n.deleteAccountScreenContinue,
      );
      if (password == null) return;
    }
    if (!mounted || !scope.current) return;
    final services = scope.services;
    final path = provider.toLowerCase();
    try {
      final nonce = await withStepUp(
          context, () => services.account.linkNonce(path, currentPassword: password));
      if (nonce == null || !scope.current || !mounted) return;
      final credential = await services.providers.credential(path, nonce);
      if (credential == null || !scope.current || !mounted) return;
      await services.account.link(path, idToken: credential.idToken, nonce: nonce);
      if (!scope.current || !mounted) return;
      await _load();
      if (mounted && scope.current) showMessage(context, l10n.securityScreenProviderConnected(name));
    } catch (error) {
      if (mounted && scope.current) showMessage(context, _fieldOrMessage(error, 'currentPassword'), isError: true);
    }
  }

  Future<void> _unlink(String provider, ConnectedAccounts accounts) async {
    final scope = SensitiveActionScope(_totpServices);
    if (!scope.current || _contactScope != _currentHistoryScope(_totpServices) ||
        !identical(_connected, accounts)) {
      return;
    }
    final linkedAt = accounts.linked(provider)?.linkedAtReceipt;
    if (linkedAt == null) return;
    final l10n = L10n.of(context);
    final name = _providerNames[provider] ?? provider;
    String? password;
    if (accounts.needsPassword) {
      password = await _askPassword(
        title: l10n.securityScreenDisconnectTitle(name),
        message: l10n.securityScreenDisconnectPasswordBody(name),
        confirmLabel: l10n.securityScreenDisconnect,
      );
      if (password == null) return;
    } else {
      final ok = await confirmDestructive(
        context,
        title: l10n.securityScreenDisconnectTitle(name),
        message: l10n.securityScreenDisconnectBody(name),
        confirmLabel: l10n.securityScreenDisconnect,
        cancelLabel: l10n.actionCancel,
      );
      if (!ok) return;
    }
    if (!mounted || !scope.current || !identical(_connected, accounts)) return;
    try {
      final done = await withStepUp(context, () async {
        if (!mounted || !scope.current || !identical(_connected, accounts)) return false;
        await scope.services.account.unlink(provider.toLowerCase(), expectedLinkedAt: linkedAt,
            currentPassword: password);
        return true;
      });
      if (done != true || !scope.current || !mounted) return;
      await _load();
      if (mounted && scope.current && _connected?.linked(provider) == null && _connected != null) {
        showMessage(context, l10n.securityScreenProviderDisconnected(name));
      }
    } catch (error) {
      if (!mounted || !scope.current) return;
      // A conflicting or otherwise unconfirmed receipt must be reviewed
      // from a fresh own status, never replayed against a replacement link.
      if (error is ApiException && (error.status == 409 || error.code == 'UNCONFIRMED')) {
        await _load();
        if (!mounted || !scope.current) return;
      }
      showMessage(context, _fieldOrMessage(error, 'currentPassword'), isError: true);
    }
  }

  // -------------------------------------------------------------- helpers

  /// A password prompt. Null when cancelled or left empty.
  Future<String?> _askPassword({
    required String title,
    required String message,
    required String confirmLabel,
  }) async {
    final scope = SensitiveActionScope(_totpServices);
    if (!scope.current) return null;
    final l10n = L10n.of(context);
    final password = await showDialog<String>(
      context: context,
      builder: (context) => ScopedSensitiveContent(
        scope: scope,
        retired: AlertDialog(actions: [
          TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(l10n.actionCancel)),
        ]),
        child: _SecurityPasswordDialog(scope: scope, title: title,
            message: message, confirmLabel: confirmLabel),
      ),
    );
    return !scope.current || password == null || password.isEmpty ? null : password;
  }

  String _formatDate(DateTime when) =>
      DateFormat.yMMMd(Localizations.localeOf(context).toLanguageTag()).format(when.toLocal());

  static String _fieldOrMessage(Object error, String field) =>
      error is ApiException ? (error.fieldMessage(field) ?? error.message) : describeError(error);

  /// Step-up protected on the server; no password is involved. (This used to send the password as a
  /// query parameter, which the server ignored — the removal only worked inside the step-up window that
  /// signing in happens to open.)
  Future<void> _disableTotp() async {
    final scope = SensitiveActionScope(_totpServices);
    if (!scope.current || _totpScope != _currentHistoryScope(_totpServices) ||
        _verifiedTotp != true) {
      return;
    }
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: l10n.securityScreenDisableTotpTitle,
      message: l10n.securityScreenDisableTotpBody,
      confirmLabel: l10n.notificationSettingsScreenTurnOff,
      cancelLabel: l10n.actionCancel,
    );
    if (!ok || !mounted || !scope.current) return;
    try {
      final done = await withStepUp(context, () async {
        await NexoraScope.of(context).account.disableTotp();
        return true;
      });
      if (done != true || !scope.current || !mounted) return;
      await _load();
      if (mounted && scope.current) showMessage(context, l10n.securityScreenTotpTurnedOff);
    } catch (error) {
      if (mounted && scope.current) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _removePasskey(OwnPasskey passkey) async {
    final scope = _passkeyScope;
    if (scope == null || scope != _currentHistoryScope(_totpServices)) return;
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: l10n.securityScreenRemovePasskeyTitle,
      message: l10n.securityScreenRemovePasskeyBody,
      confirmLabel: l10n.actionRemove,
      cancelLabel: l10n.actionCancel,
    );
    if (!ok ||
        !mounted ||
        scope != _passkeyScope ||
        scope != _currentHistoryScope(_totpServices)) {
      return;
    }
    try {
      await _totpServices.account.removePasskey(passkey.id);
      if (mounted && scope == _currentHistoryScope(_totpServices)) await _load();
    } catch (error) {
      if (mounted && scope == _currentHistoryScope(_totpServices)) {
        showMessage(context, describeError(error), isError: true);
      }
    }
  }
}

class _ChangePasswordSheet extends StatefulWidget {
  const _ChangePasswordSheet({required this.scope});
  final SensitiveActionScope scope;

  @override
  State<_ChangePasswordSheet> createState() => _ChangePasswordSheetState();
}

class _ChangePasswordSheetState extends State<_ChangePasswordSheet> {
  final _formKey = GlobalKey<FormState>();
  final _current = TextEditingController();
  final _next = TextEditingController();
  final _confirm = TextEditingController();
  bool _busy = false;

  @override
  void dispose() {
    _current.dispose();
    _next.dispose();
    _confirm.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!widget.scope.current) return;
    if (!(_formKey.currentState?.validate() ?? false)) return;
    setState(() => _busy = true);
    try {
      await widget.scope.services.account
          .changePassword(currentPassword: _current.text, newPassword: _next.text);
      if (!mounted || !widget.scope.current) return;
      Navigator.of(context).pop(true);
    } catch (error) {
      if (!mounted || !widget.scope.current) return;
      setState(() => _busy = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return SafeArea(
      child: Padding(
        padding: EdgeInsetsDirectional.only(
          start: Space.x20,
          end: Space.x20,
          top: Space.x20,
          bottom: MediaQuery.of(context).viewInsets.bottom + Space.x20,
        ),
        child: Form(
          key: _formKey,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(l10n.settingsChangePassword, style: Theme.of(context).textTheme.titleMedium),
              const SizedBox(height: Space.x16),
              TextFormField(
                controller: _current,
                obscureText: true,
                enabled: !_busy,
                decoration: InputDecoration(labelText: l10n.securityScreenCurrentPassword),
                validator: (value) =>
                    (value?.isEmpty ?? true) ? l10n.securityScreenEnterCurrentPassword : null,
              ),
              const SizedBox(height: Space.x12),
              TextFormField(
                controller: _next,
                obscureText: true,
                enabled: !_busy,
                decoration: InputDecoration(labelText: l10n.securityScreenNewPassword),
                validator: (value) =>
                    (value?.length ?? 0) < 10 ? l10n.securityScreenPasswordTooShort(10) : null,
              ),
              const SizedBox(height: Space.x12),
              TextFormField(
                controller: _confirm,
                obscureText: true,
                enabled: !_busy,
                decoration: InputDecoration(labelText: l10n.securityScreenConfirmNewPassword),
                validator: (value) => value == _next.text ? null : l10n.securityScreenPasswordsDontMatch,
              ),
              const SizedBox(height: Space.x20),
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
            ],
          ),
        ),
      ),
    );
  }
}

/// TOTP enrolment: shows the secret, then requires a working code before activating it.
///
/// Two steps on purpose. A one-step enrolment activates a secret the user may have mistyped into their
/// authenticator, and the first they learn of it is being locked out of their own account.
class _TotpEnrolmentSheet extends StatefulWidget {
  const _TotpEnrolmentSheet({required this.enrolment, required this.scope});
  final SensitiveActionScope scope;

  final Map<String, dynamic> enrolment;

  @override
  State<_TotpEnrolmentSheet> createState() => _TotpEnrolmentSheetState();
}

class _TotpEnrolmentSheetState extends State<_TotpEnrolmentSheet> {
  final _code = TextEditingController();
  bool _busy = false;

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  Future<void> _confirm() async {
    if (!widget.scope.current) return;
    final code = _code.text.trim();
    if (code.isEmpty) return;
    setState(() => _busy = true);
    try {
      final codes = await widget.scope.services.account.confirmTotp(code);
      if (!mounted || !widget.scope.current) return;
      Navigator.of(context).pop(codes);
    } catch (error) {
      if (!mounted || !widget.scope.current) return;
      setState(() => _busy = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final secret = (widget.enrolment['secret'] as String?) ?? '';
    final uri = (widget.enrolment['provisioningUri'] as String?) ?? '';

    return SafeArea(
      child: Padding(
        padding: EdgeInsetsDirectional.only(
          start: Space.x20,
          end: Space.x20,
          top: Space.x20,
          bottom: MediaQuery.of(context).viewInsets.bottom + Space.x20,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(l10n.securityScreenSetUpTotp, style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: Space.x8),
            Text(
              l10n.securityScreenTotpInstructions,
              style: TextStyle(color: colors.textMuted, fontSize: 13, height: 1.4),
            ),
            const SizedBox(height: Space.x16),
            Container(
              padding: const EdgeInsets.all(Space.x12),
              decoration: BoxDecoration(
                color: colors.surfaceSunken,
                borderRadius: BorderRadius.circular(Radii.md),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  // Selectable so it can be pasted into an authenticator on the same device. A QR code
                  // would need a rendering dependency; the key is what the app actually consumes.
                  SelectableText(
                    secret,
                    style: const TextStyle(fontFamily: 'monospace', fontSize: 14, letterSpacing: 1.2),
                  ),
                  if (uri.isNotEmpty)
                    Padding(
                      padding: const EdgeInsetsDirectional.only(top: Space.x8),
                      child: TextButton.icon(
                        onPressed: () async {
                          if (!widget.scope.current) return;
                          await Clipboard.setData(ClipboardData(text: uri));
                          if (context.mounted && widget.scope.current) showMessage(context, l10n.securityScreenSetupLinkCopied);
                        },
                        icon: const Icon(Icons.copy, size: 14),
                        label: Text(l10n.securityScreenCopySetupLink, style: const TextStyle(fontSize: 12)),
                        style: TextButton.styleFrom(visualDensity: VisualDensity.compact),
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(height: Space.x16),
            TextField(
              controller: _code,
              keyboardType: TextInputType.number,
              autofocus: true,
              enabled: !_busy,
              decoration: InputDecoration(labelText: l10n.securityScreenSixDigitCode),
              onSubmitted: (_) => _confirm(),
            ),
            const SizedBox(height: Space.x20),
            FilledButton(
              onPressed: _busy ? null : _confirm,
              child: _busy
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                    )
                  : Text(l10n.securityScreenTurnOnTotp),
            ),
          ],
        ),
      ),
    );
  }
}

/// Adds or replaces the phone number: the number (and the password when asked for), then the texted code.
class _PhoneSheet extends StatefulWidget {
  const _PhoneSheet({required this.status, required this.scope});
  final SensitiveActionScope scope;

  final PhoneStatus status;

  @override
  State<_PhoneSheet> createState() => _PhoneSheetState();
}

class _PhoneSheetState extends State<_PhoneSheet> {
  final _phone = TextEditingController();
  final _password = TextEditingController();
  final _code = TextEditingController();

  bool _codeSent = false;
  String? _changeId;
  String? _notice;
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _phone.dispose();
    _password.dispose();
    _code.dispose();
    super.dispose();
  }

  String? get _confirmingPassword => widget.status.needsPassword ? _password.text : null;

  Future<void> _send() async {
    if (!widget.scope.current) return;
    final l10n = L10n.of(context);
    final phone = _phone.text.trim();
    if (!phone.startsWith('+')) {
      setState(() => _error = l10n.securityScreenPhoneFormat);
      return;
    }
    if (widget.status.needsPassword && _password.text.isEmpty) {
      setState(() => _error = l10n.securityScreenEnterCurrentPassword);
      return;
    }
    await _guard(() async {
      final requested = await withStepUp(
        context,
        () => NexoraScope.of(context).account.requestPhone(phone: phone, currentPassword: _confirmingPassword),
      );
      if (requested == null || !mounted || !widget.scope.current) return;
      setState(() {
        _codeSent = true;
        _changeId = requested.changeId;
        _notice = requested.notice;
      });
    });
  }

  Future<void> _confirm() async {
    if (!widget.scope.current) return;
    final l10n = L10n.of(context);
    final code = _code.text.trim();
    if (code.length < 4) {
      setState(() => _error = l10n.securityScreenEnterTextCode);
      return;
    }
    await _guard(() async {
      final done = await withStepUp(context, () async {
        await NexoraScope.of(context).account.confirmPhone(
              changeId: _changeId,
              phone: _phone.text.trim(),
              code: code,
              currentPassword: _confirmingPassword,
            );
        return true;
      });
      if (done == true && mounted && widget.scope.current) Navigator.of(context).pop(true);
    });
  }

  Future<void> _guard(Future<void> Function() action) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _error = e.fieldMessage('phone') ??
            e.fieldMessage('code') ??
            e.fieldMessage('currentPassword') ??
            e.message);
      }
    } catch (error) {
      if (mounted) setState(() => _error = describeError(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final prefixes = widget.status.allowedPrefixes;
    return Padding(
      padding: EdgeInsetsDirectional.only(
        start: Space.x16,
        end: Space.x16,
        top: Space.x16,
        bottom: MediaQuery.of(context).viewInsets.bottom + Space.x16,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            widget.status.hasNumber ? l10n.securityScreenChangeNumber : l10n.securityScreenAddNumber,
            style: Theme.of(context).textTheme.titleMedium,
          ),
          const SizedBox(height: Space.x12),
          TextField(
            controller: _phone,
            enabled: !_busy && !_codeSent,
            keyboardType: TextInputType.phone,
            autofillHints: const [AutofillHints.telephoneNumber],
            inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9+ \-]'))],
            decoration: InputDecoration(
              labelText: l10n.securityScreenMobileNumber,
              hintText: '+91 98765 43210',
              helperText:
                  prefixes.isEmpty ? null : l10n.securityScreenPhonePrefixes(prefixes.join(', ')),
            ),
          ),
          if (widget.status.needsPassword && !_codeSent) ...[
            const SizedBox(height: Space.x8),
            TextField(
              controller: _password,
              enabled: !_busy,
              obscureText: true,
              autofillHints: const [AutofillHints.password],
              decoration: InputDecoration(labelText: l10n.securityScreenCurrentPassword),
            ),
          ],
          if (_codeSent) ...[
            const SizedBox(height: Space.x8),
            if (_notice != null)
              Text(_notice!, style: TextStyle(color: colors.textMuted, fontSize: 13)),
            TextField(
              controller: _code,
              enabled: !_busy,
              autofocus: true,
              keyboardType: TextInputType.number,
              autofillHints: const [AutofillHints.oneTimeCode],
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              maxLength: 6,
              decoration: InputDecoration(labelText: l10n.securityScreenTextCode),
            ),
          ],
          if (_error != null) ...[
            const SizedBox(height: Space.x8),
            Semantics(
              liveRegion: true,
              child: Text(_error!, style: TextStyle(color: colors.danger, fontSize: 13)),
            ),
          ],
          const SizedBox(height: Space.x12),
          FilledButton(
            onPressed: _busy ? null : (_codeSent ? _confirm : _send),
            child: Text(_busy
                ? l10n.securityScreenWorking
                : _codeSent
                    ? l10n.actionConfirm
                    : l10n.securityScreenSendCode),
          ),
          const SizedBox(height: Space.x4),
          Text(
            l10n.securityScreenNewNumberSignsOut,
            style: TextStyle(color: colors.textSubtle, fontSize: 12),
          ),
        ],
      ),
    );
  }
}

/// Owns its controller until the dialog's outgoing animation actually
/// unmounts it. Retiring the scope removes this subtree and its secret.
class _SecurityPasswordDialog extends StatefulWidget {
  const _SecurityPasswordDialog({
    required this.scope, required this.title, required this.message,
    required this.confirmLabel,
  });

  final SensitiveActionScope scope;
  final String title;
  final String message;
  final String confirmLabel;

  @override
  State<_SecurityPasswordDialog> createState() => _SecurityPasswordDialogState();
}

class _SecurityPasswordDialogState extends State<_SecurityPasswordDialog> {
  final _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return AlertDialog(
      title: Text(widget.title),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(widget.message, style: const TextStyle(fontSize: 13, height: 1.4)),
          const SizedBox(height: Space.x12),
          TextField(
            controller: _controller, obscureText: true, autofocus: true,
            autofillHints: const [AutofillHints.password],
            decoration: InputDecoration(labelText: l10n.securityScreenCurrentPassword),
          ),
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(l10n.actionCancel)),
        TextButton(
          onPressed: () {
            if (widget.scope.current) Navigator.of(context).pop(_controller.text);
          },
          child: Text(widget.confirmLabel),
        ),
      ],
    );
  }
}
