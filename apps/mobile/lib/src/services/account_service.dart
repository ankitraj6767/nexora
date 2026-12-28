import '../config/environment.dart';
import '../core/api_client.dart';
import '../core/api_exception.dart';
import '../models/account_deletion_receipt.dart';
import '../models/account_preferences.dart';
import '../models/appeal.dart';
import '../models/app_config.dart';
import '../models/auth.dart';
import '../models/settings.dart';
import '../models/own_report_summary.dart';
import '../models/export_download_receipt.dart';

/// Everything under Settings: sessions, security, privacy, notifications, data and deletion.
///
/// One service because these are all "my account" operations against a single actor, and splitting them
/// per screen would produce six classes that each hold one method.
class AccountService {
  AccountService(this._api);

  final NexoraApiClient _api;

  // ----------------------------------------------------------------- sessions

  /// Active sessions. The projection carries **no token material** — it is built for this screen.
  Future<List<SessionInfo>> sessions() async {
    final json = await _api.get('/api/v1/auth/sessions');
    return _array(json).map(SessionInfo.fromJson).toList(growable: false);
  }

  /// Read the native device list without switching credentials or treating an invalid list as empty.
  /// Used only to recover from an unconfirmed bulk sign-out, never as its receipt.
  Future<List<SessionInfo>?> currentSessionsAfterUnconfirmedRevocation(
    String currentSessionId,
  ) async {
    try {
      var completeJson = false;
      final result = await _api.readExactSession(
        '/api/v1/auth/sessions',
        onHeaders: (headers) => completeJson = _completeDeviceResponse(headers),
      );
      if (!completeJson || result is! List) return null;
      final ids = <String>{};
      final devices = <SessionInfo>[];
      var currentCount = 0;
      for (final row in result) {
        if (row is! Map<String, dynamic>) return null;
        final id = row['sessionId'];
        final current = row['current'];
        if (id is! String ||
            !_sessionUuid.hasMatch(id) ||
            !ids.add(id) ||
            current is! bool ||
            current != (id == currentSessionId)) {
          return null;
        }
        if (current) currentCount++;
        for (final field in const [
          'platform',
          'appVersion',
          'approximateCity',
        ]) {
          if (row[field] != null && row[field] is! String) return null;
        }
        for (final field in const ['createdAt', 'lastSeenAt']) {
          final date = row[field];
          if (date != null &&
              (date is! String || DateTime.tryParse(date) == null)) {
            return null;
          }
        }
        final methods = row['authMethods'];
        if (methods != null &&
            (methods is! List || methods.any((value) => value is! String))) {
          return null;
        }
        // SessionInfo projects only the published fields, not the response object or credential fields.
        devices.add(SessionInfo.fromJson(row));
      }
      return currentCount == 1 ? List.unmodifiable(devices) : null;
    } on ApiException {
      return null;
    } on FormatException {
      return null;
    }
  }

  static final _sessionUuid = RegExp(
    r'^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$',
  );

  static bool _completeDeviceResponse(Map<String, String> headers) {
    final type = headers['content-type'];
    return !headers.containsKey('content-range') &&
        type != null &&
        !type.contains(',') &&
        type.split(';').first.trim().toLowerCase() == 'application/json';
  }

  /// Ends one named session. Only the native HTTP 204 confirms the result.
  Future<bool> revokeSession(String sessionId) async {
    if (!_sessionUuid.hasMatch(sessionId)) return false;
    try {
      return await _api.deleteExactSessionNoContent(
        '/api/v1/auth/sessions/$sessionId',
      );
    } on ApiException {
      return false;
    }
  }

  /// Ends every session but this one. Null means the exact native outcome was not confirmed.
  Future<int?> revokeOtherSessions() async {
    try {
      var completeJson = false;
      final result = await _api.postExactSession(
        '/api/v1/auth/sessions/revoke-others',
        expectedStatus: 200,
        onHeaders: (headers) => completeJson = _completeDeviceResponse(headers),
      );
      if (!completeJson) return null;
      final count = result is Map<String, dynamic>
          ? result['sessionsEnded']
          : null;
      return count is int && count >= 0 && count <= 2147483647 ? count : null;
    } on ApiException catch (error) {
      if (error.status >= 400 && error.status < 500 && error.status != 408) {
        rethrow;
      }
      return null;
    } on FormatException {
      return null;
    }
  }

  /// Recent sign-in attempts, successful and not. The failures are the point: this is how somebody
  /// notices an attempt they did not make.
  Future<List<SignInEvent>?> signIns({int limit = 30}) async {
    try {
      var complete = false;
      final result = await _api.readExactSession(
        '/api/v1/auth/signins?limit=$limit',
        onHeaders: (headers) => complete =
            _completeDeviceResponse(headers) &&
            !headers.containsKey('x-next-cursor'),
      );
      if (!complete || result is! List || result.length > limit) return null;
      final history = <SignInEvent>[];
      for (final row in result) {
        if (row is! Map<String, dynamic>) return null;
        final at = row['at'];
        final outcome = row['outcome'];
        final platform = row['platform'];
        final city = row['approximateCity'];
        if (at is! String || !_signInInstant.hasMatch(at)) return null;
        final instant = DateTime.tryParse(at);
        if (outcome is! String ||
            !_signInOutcomes.contains(outcome) ||
            instant == null ||
            instant.toIso8601String().substring(0, 19) != at.substring(0, 19) ||
            (platform != null && platform is! String) ||
            (city != null && city is! String)) {
          return null;
        }
        history.add(
          SignInEvent(
            outcome: outcome,
            at: instant,
            platform: platform as String?,
            approximateCity: city as String?,
          ),
        );
      }
      return List.unmodifiable(history);
    } on ApiException {
      return null;
    } on FormatException {
      return null;
    }
  }

  static final _signInInstant = RegExp(
    r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$',
  );

  // LoginEventEntity.Outcome; unknown values must not look successful or failed.
  static const _signInOutcomes = {
    'SUCCESS',
    'FAILED_CREDENTIALS',
    'FAILED_MFA',
    'FAILED_LOCKED',
    'FAILED_UNKNOWN_ACCOUNT',
    'FAILED_STATE',
    'THROTTLED',
  };

  // ---------------------------------------------------------------- passwords

  Future<void> changePassword({
    required String currentPassword,
    required String newPassword,
  }) => _api.post(
    '/api/v1/auth/password/change',
    body: {'currentPassword': currentPassword, 'newPassword': newPassword},
  );

  // ---------------------------------------------------------------------- MFA

  /// Only the caller's confirmed authenticator enrollment, not overall MFA.
  /// Null means the exact current status was not confirmed.
  Future<bool?> currentAuthenticatorEnrollment() async {
    try {
      var complete = false;
      final json = await _api.readExactSession(
        '/api/v1/auth/mfa',
        onHeaders: (headers) => complete = _completeDeviceResponse(headers),
      );
      if (!complete || json is! Map<String, dynamic>) return null;
      final enrolled = json['totpEnrolled'];
      final unusedCodes = json['recoveryCodesRemaining'];
      final passkeyCount = json['webauthnCredentials'];
      final methods = json['methods'];
      if (enrolled is! bool ||
          unusedCodes is! int ||
          unusedCodes < 0 ||
          passkeyCount is! int ||
          passkeyCount < 0 ||
          json['webauthnAvailable'] is! bool ||
          methods is! List ||
          methods.length > 3) {
        return null;
      }
      const knownMethods = {'totp', 'recovery-code', 'webauthn'};
      final observed = <String>{};
      for (final method in methods) {
        if (method is! String ||
            !knownMethods.contains(method) ||
            !observed.add(method)) {
          return null;
        }
      }
      if (observed.contains('totp') != enrolled ||
          observed.contains('recovery-code') != enrolled ||
          observed.contains('webauthn') != (passkeyCount > 0) ||
          (!enrolled && unusedCodes != 0)) {
        return null;
      }
      return enrolled;
    } on FormatException {
      return null;
    } on ApiException catch (error) {
      // A partial or other unexpected success cannot confirm a factor.
      if (error.status >= 200 && error.status < 300) return null;
      rethrow;
    }
  }

  /// Begins TOTP enrolment. Returns the shared secret and its `otpauth://` URI for a QR code.
  ///
  /// Enrolment is two steps on purpose: the secret is not active until [confirmTotp] proves the user's
  /// authenticator actually produces a matching code. A one-step enrolment locks people out of their own
  /// accounts when they mistype the secret.
  Future<Map<String, dynamic>> beginTotpEnrolment() async {
    final json = await _exactSensitiveReceipt('/api/v1/auth/mfa/totp');
    final secret = json['secret'];
    final uri = json['provisioningUri'];
    final issuer = json['issuer'];
    if (secret is! String ||
        secret.isEmpty ||
        secret.length > 512 ||
        uri is! String ||
        uri.isEmpty ||
        uri.length > 8192 ||
        issuer is! String ||
        issuer.isEmpty) {
      throw _sensitiveUnconfirmed();
    }
    final parsed = Uri.tryParse(uri);
    if (parsed == null || parsed.scheme != 'otpauth' || parsed.host != 'totp') {
      throw _sensitiveUnconfirmed();
    }
    return {'secret': secret, 'provisioningUri': uri, 'issuer': issuer};
  }

  Future<List<String>> confirmTotp(String code) async => _codes(
    await _exactSensitiveReceipt(
      '/api/v1/auth/mfa/totp/confirm',
      body: {'code': code},
    ),
  );

  /// Removes the authenticator app. Step-up protected server-side.
  Future<void> disableTotp() async {
    if (!await _api.deleteExactSessionNoContent('/api/v1/auth/mfa/totp')) {
      throw _sensitiveUnconfirmed();
    }
  }

  /// Recovery material is available only from the whole, exact shown-once receipt.
  static List<String> _codes(Map<String, dynamic> json) {
    final codes = json['codes'];
    if (json['shownOnce'] != true ||
        codes is! List ||
        codes.isEmpty ||
        codes.length > 100 ||
        codes.any(
          (code) => code is! String || code.isEmpty || code.length > 128,
        ) ||
        codes.toSet().length != codes.length) {
      throw _sensitiveUnconfirmed();
    }
    return List<String>.unmodifiable(codes.cast<String>());
  }

  Future<Map<String, dynamic>> _exactSensitiveReceipt(
    String path, {
    Object? body,
  }) async {
    var complete = false;
    final json = await _api.postExactSession(
      path,
      expectedStatus: 200,
      body: body,
      onHeaders: (headers) => complete = _completeDeviceResponse(headers),
    );
    if (!complete || json is! Map<String, dynamic>) {
      throw _sensitiveUnconfirmed();
    }
    return json;
  }

  static ApiException _sensitiveUnconfirmed() => ApiException(
    status: 409,
    code: 'SECURITY_RECEIPT_UNCONFIRMED',
    message:
        'The security change could not be confirmed. Refresh security settings before retrying.',
  );

  /// Issues a fresh set of recovery codes, invalidating the old ones.
  Future<List<String>> regenerateRecoveryCodes() async =>
      _codes(await _exactSensitiveReceipt('/api/v1/auth/mfa/recovery-codes'));

  /// Passkeys registered on this account.
  ///
  /// Enrolment on mobile ([passkeyRegistrationOptions] + [registerPasskey], driven by
  /// `features/settings/passkey_enrolment.dart`) is only offered on a build configured for it, because the
  /// platform authenticator refuses a relying party the app is not associated with — see README → Passkeys.
  Future<List<OwnPasskey>?> ownPasskeys() async {
    try {
      var complete = false;
      final json = await _api.readExactSession(
        '/api/v1/auth/webauthn/credentials',
        onHeaders: (headers) => complete = _completeDeviceResponse(headers),
      );
      if (!complete || json is! List) return null;

      final ids = <String>{};
      final keys = <OwnPasskey>[];
      for (final row in json) {
        if (row is! Map<String, dynamic>) return null;
        final id = row['id'];
        final label = row['label'];
        final createdAt = row['createdAt'];
        if (id is! String ||
            _sessionUuid.matchAsPrefix(id)?.end != id.length ||
            !ids.add(id) ||
            (label != null && label is! String) ||
            row['backedUp'] is! bool ||
            row['userVerificationCapable'] is! bool ||
            createdAt is! String ||
            _signInInstant.matchAsPrefix(createdAt)?.end != createdAt.length) {
          return null;
        }
        final instant = DateTime.tryParse(createdAt);
        if (instant == null ||
            !instant.isUtc ||
            instant.toIso8601String().substring(0, 19) !=
                createdAt.substring(0, 19)) {
          return null;
        }
        keys.add((id: id, label: label as String?, createdAt: instant));
      }
      return List.unmodifiable(keys);
    } on ApiException {
      return null;
    } on FormatException {
      return null;
    }
  }

  Future<void> removePasskey(String credentialId) => _api.delete(
    '/api/v1/auth/webauthn/credentials/${Uri.encodeComponent(credentialId)}',
  );

  /// Starts a passkey enrolment: `POST /auth/webauthn/registration/options`.
  ///
  /// Needs only a live session, not a step-up — an account with no second factor yet has nothing to step
  /// up with. Binary fields in the answer are base64url without padding; `excludeCredentials` is a flat list
  /// of credential ids.
  Future<Map<String, dynamic>> passkeyRegistrationOptions() async {
    final json = await _api.post('/api/v1/auth/webauthn/registration/options');
    return json as Map<String, dynamic>;
  }

  /// Completes enrolment with the authenticator's `PublicKeyCredential` JSON, passed through whole as a
  /// string (`RegistrationRequest.response`). [label] is the person's name for the key and optional.
  Future<Map<String, dynamic>> registerPasskey({
    required String responseJson,
    String? label,
  }) async {
    final json = await _api.post(
      '/api/v1/auth/webauthn/registration',
      body: {
        'response': responseJson,
        if (label != null && label.trim().isNotEmpty) 'label': label.trim(),
      },
    );
    return json is Map<String, dynamic> ? json : <String, dynamic>{};
  }

  // ----------------------------------------------------------------- phone number

  Future<PhoneStatus> phoneStatus() async {
    var complete = false;
    final json = await _api.readExactSession(
      '/api/v1/auth/contact/phone',
      onHeaders: (headers) => complete = _completeDeviceResponse(headers),
    );
    if (!complete ||
        json is! Map<String, dynamic> ||
        json['available'] is! bool ||
        !const ['password', 'step-up'].contains(json['confirmWith'])) {
      throw _sensitiveUnconfirmed();
    }
    return PhoneStatus.fromJson(json);
  }

  /// Texts a code to [phone] to add it, or to replace the current number. Returns the change id that
  /// [confirmPhone] must quote. [currentPassword] is needed when `confirmWith` is `password`; otherwise
  /// the server wants a step-up instead.
  Future<({String? changeId, String? notice})> requestPhone({
    required String phone,
    String? currentPassword,
  }) async {
    final json = await _api.post(
      '/api/v1/auth/contact/phone',
      body: {
        'phone': phone,
        if (currentPassword != null && currentPassword.isNotEmpty)
          'currentPassword': currentPassword,
      },
    );
    final map = json is Map<String, dynamic> ? json : const <String, dynamic>{};
    return (
      changeId: map['changeId'] as String?,
      notice: map['notice'] as String?,
    );
  }

  /// Redeems the texted code. Ends every other session, as any contact change does.
  Future<void> confirmPhone({
    String? changeId,
    required String phone,
    required String code,
    String? currentPassword,
  }) => _api.post(
    '/api/v1/auth/contact/phone/confirm',
    body: {
      'changeId': ?changeId,
      'phone': phone,
      'code': code,
      if (currentPassword != null && currentPassword.isNotEmpty)
        'currentPassword': currentPassword,
    },
  );

  Future<void> removePhone({String? currentPassword}) => _api.post(
    '/api/v1/auth/contact/phone/remove',
    body: {
      if (currentPassword != null && currentPassword.isNotEmpty)
        'currentPassword': currentPassword,
    },
  );

  // ----------------------------------------------------------------- connected accounts

  Future<ConnectedAccounts> connectedAccounts() async {
    var complete = false;
    final json = await _api.readExactSession(
      '/api/v1/auth/oauth',
      onHeaders: (headers) => complete = _completeDeviceResponse(headers),
    );
    if (!complete ||
        json is! Map<String, dynamic> ||
        json['providers'] is! List ||
        json['connected'] is! List ||
        json['hasPassword'] is! bool ||
        !const ['password', 'step-up'].contains(json['confirmWith'])) {
      throw _sensitiveUnconfirmed();
    }
    final connected = <String>{};
    for (final row in json['connected'] as List) {
      if (row is! Map<String, dynamic> ||
          !const ['GOOGLE', 'APPLE'].contains(row['provider']) ||
          !connected.add(row['provider'] as String) ||
          (row['email'] != null && row['email'] is! String)) {
        throw _sensitiveUnconfirmed();
      }
    }
    return ConnectedAccounts.fromJson(json);
  }

  /// A nonce bound to this account, for linking [provider] (`google` | `apple`). Owner-confirmed.
  Future<String> linkNonce(String provider, {String? currentPassword}) async {
    final json = await _api.post(
      '/api/v1/auth/oauth/${Uri.encodeComponent(provider)}/link/nonce',
      body: {
        if (currentPassword != null && currentPassword.isNotEmpty)
          'currentPassword': currentPassword,
      },
    );
    final nonce = (json as Map<String, dynamic>)['nonce'] as String?;
    if (nonce == null || nonce.isEmpty) {
      throw StateError('The server did not issue a nonce.');
    }
    return nonce;
  }

  Future<void> link(
    String provider, {
    required String idToken,
    required String nonce,
  }) => _api.post(
    '/api/v1/auth/oauth/${Uri.encodeComponent(provider)}/link',
    body: {'idToken': idToken, 'nonce': nonce},
  );

  Future<void> unlink(
    String provider, {
    required String expectedLinkedAt,
    String? currentPassword,
  }) async {
    if (!const ['google', 'apple'].contains(provider) ||
        ConnectedAccount.exactLinkedAt(expectedLinkedAt) == null) {
      throw _sensitiveUnconfirmed();
    }
    if (!await _api.postExactSessionNoContent(
      '/api/v1/auth/oauth/${Uri.encodeComponent(provider)}/unlink',
      body: {
        'expectedLinkedAt': expectedLinkedAt,
        if (currentPassword != null && currentPassword.isNotEmpty)
          'currentPassword': currentPassword,
      },
    )) {
      throw _sensitiveUnconfirmed();
    }
  }

  // ----------------------------------------------------------------- privacy

  Future<PrivacySettings> privacySettings() => _exactPrivacyCatalogue();

  /// Sparse, typed native patch. Only a real, whole current catalogue can
  /// confirm the resulting value (including the server's possible floor).
  Future<PrivacySettings> updatePrivacy(Map<String, String> changes) async {
    final typed = <String, Object>{};
    for (final entry in changes.entries) {
      final kind = PrivacySetting.knownKinds[entry.key];
      if (kind == null || !PrivacySetting.domain(kind).contains(entry.value)) {
        throw _sensitiveUnconfirmed();
      }
      typed[entry.key] = kind == 'BOOLEAN'
          ? entry.value == 'true'
          : entry.value;
    }
    if (typed.isEmpty) throw _sensitiveUnconfirmed();
    final result = await _exactPrivacyCatalogue(changes: typed);
    for (final key in typed.keys) {
      final actual = result.byKey(key);
      if (actual == null || !actual.canEdit) {
        throw const FormatException('Privacy change unconfirmed.');
      }
    }
    return result;
  }

  Future<PrivacySettings> _exactPrivacyCatalogue({
    Map<String, Object>? changes,
  }) async {
    const path = '/api/v1/privacy/settings';
    String? contentType;
    var hasContentRange = false;
    void headers(Map<String, String> value) {
      contentType = value['content-type'];
      hasContentRange =
          value.containsKey('content-range') ||
          value.containsKey('x-next-cursor');
    }

    final json = changes == null
        ? await _api.readExactSession(path, fresh: true, onHeaders: headers)
        : await _api.patchExactSession(
            path,
            body: {'changes': changes},
            onHeaders: headers,
          );
    return PrivacySettings.fromExactCatalogue(
      json,
      contentType: contentType,
      hasContentRange: hasContentRange,
    );
  }

  // ----------------------------------------------------------- notifications

  Future<NotificationPreferences> notificationPreferences() async {
    final json = await _api.get('/api/v1/users/me/notification-preferences');
    return NotificationPreferences.fromJson(json as Map<String, dynamic>);
  }

  /// The settings screen must not enable switches from defaulted or partial GET values.
  Future<NotificationPreferences> notificationPreferencesForSettings() async {
    String? contentType;
    var hasContentRange = false;
    final json = await _api.readExactSession(
      '/api/v1/users/me/notification-preferences',
      fresh: true,
      onHeaders: (headers) {
        contentType = headers['content-type'];
        hasContentRange =
            headers.containsKey('content-range') ||
            headers.containsKey('x-next-cursor');
      },
    );
    return NotificationPreferences.fromSettingsRead(
      json,
      contentType: contentType,
      hasContentRange: hasContentRange,
    );
  }

  /// Claims no success until the same signed-in session receives its full native result.
  Future<String?> setVerifiedNotificationPreviewMode(String mode) async {
    const modes = {'FULL', 'SENDER_ONLY', 'GENERIC'};
    if (!modes.contains(mode)) return null;
    final verified = await _exactNotificationPreview(requestedMode: mode);
    return verified == mode ? verified : null;
  }

  /// An explicit status read after uncertainty; does not repeat the write.
  Future<String?> checkNotificationPreviewMode() => _exactNotificationPreview();

  Future<String?> _exactNotificationPreview({String? requestedMode}) async {
    const path = '/api/v1/users/me/notification-preferences';
    String? contentType;
    var hasContentRange = false;
    void recordHeaders(Map<String, String> headers) {
      contentType = headers['content-type'];
      hasContentRange = headers.containsKey('content-range');
    }

    try {
      final json = requestedMode == null
          ? await _api.readExactSession(path, onHeaders: recordHeaders)
          : await _api.patchExactSession(
              path,
              body: {'previewMode': requestedMode},
              onHeaders: recordHeaders,
            );
      return NotificationPreferences.fromSettingsRead(
        json,
        contentType: contentType,
        hasContentRange: hasContentRange,
      ).previewMode;
    } on ApiException {
      return null;
    } on FormatException {
      return null;
    }
  }

  Future<NotificationPreferences> updateNotificationPreferences({
    Map<String, Map<String, bool>>? categories,
    String? previewMode,
    int? quietHoursStart,
    int? quietHoursEnd,
    bool clearQuietHours = false,
  }) async {
    // The native write contract replaces the enabled channel set for each
    // mentioned category. The read DTO uses booleans; never send that DTO back.
    Map<String, List<String>>? channels;
    if (categories != null) {
      channels = {};
      for (final entry in categories.entries) {
        if (!RegExp(r'^[A-Z][A-Z0-9_]{0,63}$').hasMatch(entry.key) ||
            const [
              'SECURITY_ALERT',
              'ENFORCEMENT_NOTICE',
            ].contains(entry.key) ||
            entry.value.length != 3 ||
            !entry.value.keys.toSet().containsAll(const [
              'inApp',
              'push',
              'email',
            ])) {
          throw _sensitiveUnconfirmed();
        }
        channels[entry.key] = [
          if (entry.value['inApp'] == true) 'IN_APP',
          if (entry.value['push'] == true) 'PUSH',
          if (entry.value['email'] == true) 'EMAIL',
        ];
      }
    }
    String? contentType;
    var hasContentRange = false;
    final json = await _api.patchExactSession(
      '/api/v1/users/me/notification-preferences',
      body: {
        'categories': ?channels,
        'previewMode': ?previewMode,
        'quietHoursStart': ?quietHoursStart,
        'quietHoursEnd': ?quietHoursEnd,
        if (clearQuietHours) 'clearQuietHours': true,
      },
      onHeaders: (headers) {
        contentType = headers['content-type'];
        hasContentRange =
            headers.containsKey('content-range') ||
            headers.containsKey('x-next-cursor');
      },
    );
    return NotificationPreferences.fromSettingsRead(
      json,
      contentType: contentType,
      hasContentRange: hasContentRange,
    );
  }

  // ------------------------------------------------------------- account state

  // ------------------------------------------------------- language and region

  /// `GET /users/me/preferences`: the account's language and time zone, and its read-only country and
  /// privacy region.
  Future<AccountPreferences> preferences() async {
    final json = await _api.get('/api/v1/users/me/preferences');
    return AccountPreferences.fromJson(json as Map<String, dynamic>);
  }

  Future<AccountPreferences> preferencesExact() async {
    final generation = _api.sessionGeneration, epoch = _api.credentialEpoch;
    bool current() =>
        _api.hasSession &&
        generation == _api.sessionGeneration &&
        epoch == _api.credentialEpoch;
    if (!current()) {
      throw const FormatException('Account preferences scope unavailable');
    }
    var whole = false;
    final raw = await _api.readExactSession(
      '/api/v1/users/me/preferences',
      fresh: true,
      onHeaders: (h) =>
          whole = _completeDeviceResponse(h) && !h.containsKey('x-next-cursor'),
    );
    if (!current() || !whole) {
      throw const FormatException('Unconfirmed account preferences');
    }
    return AccountPreferences.exact(raw);
  }

  /// Sparse current-session native HTTP 200 receipt. No authentication
  /// refresh, redirect, automatic replay, or unrelated region mutation.
  Future<AccountPreferences> updatePreferencesExact(
    Map<String, Object?> changes,
  ) async {
    final generation = _api.sessionGeneration, epoch = _api.credentialEpoch;
    bool current() =>
        _api.hasSession &&
        generation == _api.sessionGeneration &&
        epoch == _api.credentialEpoch;
    if (!current() ||
        changes.isEmpty ||
        !changes.entries.every((entry) {
          final value = entry.value;
          return switch (entry.key) {
            'locale' => value is String && validAccountLocale(value),
            'timezone' => value is String && validAccountTimezone(value),
            'contentLanguages' =>
              value is List<dynamic> && validReadingLanguages(value),
            'translateAutomatically' => value is bool,
            _ => false,
          };
        })) {
      throw const FormatException('Invalid account preference edit');
    }
    var whole = false;
    final raw = await _api.patchExactSession(
      '/api/v1/users/me/preferences',
      body: changes,
      onHeaders: (h) =>
          whole = _completeDeviceResponse(h) && !h.containsKey('x-next-cursor'),
    );
    if (!current() || !whole) {
      throw const FormatException('Unconfirmed account preference edit');
    }
    final receipt = AccountPreferences.exact(raw);
    if (!receipt.matches(changes)) {
      throw const FormatException('Unconfirmed account preference values');
    }
    return receipt;
  }

  /// `PATCH /users/me/preferences`. An absent field is left alone, so only what changed is sent.
  ///
  /// [contentLanguages] replaces the reading languages in the order given (an empty list clears them); the
  /// server refuses a code outside `ContentLanguages.SUPPORTED` (`UNSUPPORTED`) or more than ten (`TOO_MANY`).
  Future<AccountPreferences> updatePreferences({
    String? locale,
    String? timezone,
    List<String>? contentLanguages,
    bool? translateAutomatically,
  }) async {
    final json = await _api.patch(
      '/api/v1/users/me/preferences',
      body: {
        'locale': ?locale,
        'timezone': ?timezone,
        'contentLanguages': ?contentLanguages,
        'translateAutomatically': ?translateAutomatically,
      },
    );
    return AccountPreferences.fromJson(json as Map<String, dynamic>);
  }

  // ------------------------------------------------------------------- email

  /// Starts moving the account to [newEmail] (`POST /auth/contact/email`, step-up gated). The current
  /// address is always alerted; a code goes to the new one only if it is available, and the answer — a
  /// change id and a notice — is the same either way.
  Future<({String changeId, String? notice})> requestEmailChange(
    String newEmail,
  ) async {
    final json = await _exactSensitiveReceipt(
      '/api/v1/auth/contact/email',
      body: {'newEmail': newEmail},
    );
    final id = json['changeId'];
    final validFor = json['validFor'];
    final notice = json['notice'];
    if (id is! String ||
        !_sessionUuid.hasMatch(id) ||
        validFor is! String ||
        !RegExp(
          r'^PT(?:[0-9]+H)?(?:[0-9]+M)?(?:[0-9]+S)?$',
        ).hasMatch(validFor) ||
        validFor == 'PT' ||
        notice is! String ||
        notice.trim().isEmpty) {
      throw _sensitiveUnconfirmed();
    }
    // This deliberately uniform receipt does not establish email availability.
    return (changeId: id, notice: notice);
  }

  /// Only the exact proof confirmation establishes a changed email and the count of other ended sessions.
  Future<int> confirmEmailChange({
    required String changeId,
    required String newEmail,
    required String code,
  }) async {
    if (!_sessionUuid.hasMatch(changeId)) throw _sensitiveUnconfirmed();
    final json = await _exactSensitiveReceipt(
      '/api/v1/auth/contact/email/${Uri.encodeComponent(changeId)}/confirm',
      body: {'newEmail': newEmail, 'code': code.replaceAll(RegExp(r'\s'), '')},
    );
    final ended = json['otherSessionsEnded'];
    if (ended is! int || ended < 0 || ended > 2147483647) {
      throw _sensitiveUnconfirmed();
    }
    return ended;
  }

  /// The account's standing, strikes and live restrictions.
  Future<AccountStatus> status() async {
    var complete = false;
    final json = await _api.readExactSession(
      '/api/v1/account-status',
      fresh: true,
      onHeaders: (headers) {
        final type = headers['content-type'];
        complete =
            type != null &&
            !type.contains(',') &&
            type.split(';').first.trim().toLowerCase() == 'application/json' &&
            !headers.containsKey('content-range');
      },
    );
    if (!complete || json is! Map<String, dynamic>) {
      throw const FormatException('Account standing unavailable.');
    }
    return AccountStatus.fromJson(json);
  }

  /// Data export and deletion requests.
  Future<List<DataRequest>> dataRequests() async {
    final json = await _api.get('/api/v1/users/me/data-requests');
    return _array(json).map(DataRequest.fromJson).toList(growable: false);
  }

  /// Status for the normal export screen only. An unreadable history is not an empty history.
  Future<List<DataRequest>?> ownExportStatus() async {
    try {
      var complete = false;
      final payload = await _api.readExactSession(
        '/api/v1/users/me/data-requests',
        fresh: true,
        onHeaders: (h) => complete = _deletionJson(h),
      );
      if (!complete || payload is! List) return null;
      final exports = <DataRequest>[];
      final seen = <String>{};
      for (final item in payload) {
        if (item is! Map<String, dynamic>) return null;
        final id = item['requestId'];
        final type = item['type'];
        final status = item['status'];
        final createdRaw = item['createdAt'];
        final expiryRaw = item['downloadExpiresAt'];
        final downloadable = item['downloadable'];
        final parts = item['exportPartCount'];
        final created = createdRaw is String
            ? DateTime.tryParse(createdRaw)
            : null;
        final expiry = expiryRaw is String
            ? DateTime.tryParse(expiryRaw)
            : null;
        if (id is! String ||
            !_ownDataRequestId.hasMatch(id) ||
            !seen.add(id.toLowerCase()) ||
            type is! String ||
            !_ownDataRequestTypes.contains(type) ||
            status is! String ||
            !_ownDataRequestStatuses.contains(status) ||
            created == null ||
            (expiryRaw != null && expiry == null) ||
            downloadable is! bool ||
            (downloadable &&
                (type != 'EXPORT' ||
                    status != 'COMPLETED' ||
                    expiry == null ||
                    parts is! int ||
                    parts < 1 ||
                    parts > 10000)) ||
            (!downloadable && parts != null)) {
          return null;
        }
        if (type != 'EXPORT') continue;
        exports.add(
          DataRequest(
            requestId: id,
            kind: type,
            status: status,
            requestedAt: created,
            expiresAt: downloadable ? expiry : null,
            downloadable: downloadable,
            exportPartCount: downloadable ? parts as int : null,
          ),
        );
      }
      return List.unmodifiable(exports);
    } on ApiException {
      return null;
    } on FormatException {
      return null;
    }
  }

  static final _ownDataRequestId = RegExp(
    r'^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$',
    caseSensitive: false,
  );

  static const _ownDataRequestTypes = {
    'EXPORT',
    'DELETION',
    'CORRECTION',
    'RESTRICTION',
    'OBJECTION',
  };

  static const _ownDataRequestStatuses = {
    'RECEIVED',
    'VERIFIED',
    'IN_PROGRESS',
    'COMPLETED',
    'PARTIALLY_FULFILLED',
    'REJECTED',
    'CANCELLED',
  };

  /// Exact native accepted receipt. Existing queued exports can be returned
  /// with created=false; no fabricated history row or completion estimate.
  Future<({String requestId, String status, bool created})?>
  requestExport() async {
    try {
      var complete = false;
      final raw = await _api.postExactSession(
        '/api/v1/users/me/export',
        expectedStatus: 202,
        maxResponseBytes: 2048,
        onHeaders: (h) => complete = _deletionJson(h),
      );
      if (!complete || raw is! Map<String, dynamic>) return null;
      final id = raw['requestId'],
          status = raw['status'],
          created = raw['created'];
      if (id is! String ||
          !_ownDataRequestId.hasMatch(id) ||
          status is! String ||
          !const {'RECEIVED', 'VERIFIED', 'IN_PROGRESS'}.contains(status) ||
          created is! bool ||
          (created && status != 'VERIFIED')) {
        return null;
      }
      return (requestId: id, status: status, created: created);
    } catch (_) {
      return null;
    }
  }

  /// Exchanges a password for a short-lived signed download URL.
  ///
  /// Password-gated even though the caller is already authenticated, because the archive is the single
  /// most sensitive artefact the product can produce — everything about the account in one file. A live
  /// session on an unlocked phone should not be enough.
  ///
  /// [part] is 1-based and each part is its own capability (a separate call and password check). Omitted
  /// means part 1, which for a single-part export is the whole archive. `404` for a part the export does
  /// not have, `409` while it is still being produced, `410` once it has expired.
  Future<ExportDownloadReceipt?> exportDownload(
    DataRequest request, {
    required String password,
    int? part,
  }) async {
    final count = request.exportPartCount;
    final selected = part ?? 1;
    if (!_api.hasSession ||
        !_ownDataRequestId.hasMatch(request.requestId) ||
        request.kind != 'EXPORT' ||
        request.status != 'COMPLETED' ||
        request.downloadable != true ||
        count == null ||
        count < 1 ||
        count > 10000 ||
        selected < 1 ||
        selected > count ||
        (part == null && count != 1)) {
      return null;
    }
    var complete = false;
    final suffix = part == null ? '' : '?part=$part';
    final json = await _api.postExactSession(
      '/api/v1/users/me/export/${Uri.encodeComponent(request.requestId)}/download$suffix',
      expectedStatus: 200,
      body: {'password': password},
      maxResponseBytes: 16384,
      onHeaders: (headers) {
        final type = headers['content-type'];
        complete =
            type != null &&
            !type.contains(',') &&
            type.split(';').first.trim().toLowerCase() == 'application/json' &&
            !headers.containsKey('content-range');
      },
    );
    if (!complete) return null;
    return ExportDownloadReceipt.parse(
      json,
      expectedRequestId: request.requestId,
      expectedPart: selected,
      expectedPartCount: count,
      now: DateTime.now(),
      allowLocalHttp: ExportDownloadReceipt.allowDevelopmentHttp(
        Environment.apiBaseUrl,
      ),
    );
  }

  /// Reversible deactivation takes no password in the native contract.
  /// Only the exact native 200 current-session receipt confirms revocation.
  Future<bool> deactivate() async {
    try {
      var complete = false;
      final body = await _api.postExactSession(
        '/api/v1/users/me/deactivate',
        expectedStatus: 200,
        maxResponseBytes: 2048,
        onHeaders: (h) => complete = _deletionJson(h),
      );
      if (!complete || body is! Map<String, dynamic>) return false;
      final ended = body['sessionsEnded'];
      return ended is int &&
          ended >= 0 &&
          ended <= 2147483647 &&
          body['signedOutEverywhere'] == true;
    } catch (_) {
      return false;
    }
  }

  /// Confirms only this session's exact native scheduling receipt; no refresh or replay.
  /// Null is uncertain. The current session may have been revoked whether or not the reply arrived.
  Future<DateTime?> requestDeletion({
    required String password,
    String? reason,
  }) async {
    if (password.trim().isEmpty ||
        password.length > 200 ||
        (reason != null && reason.length > 500)) {
      throw ApiException(
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Some of the information you entered isn’t valid.',
      );
    }
    var completeJson = false;
    Map<String, String>? refusalHeaders;
    try {
      final body = await _api
          .postExactSession(
            '/api/v1/users/me/deletion',
            expectedStatus: 202,
            maxResponseBytes: 2048,
            body: {'password': password, 'reason': ?reason},
            onHeaders: (headers) => completeJson = _deletionJson(headers),
            onErrorHeaders: (headers) => refusalHeaders = headers,
          )
          .timeout(const Duration(seconds: 20));
      return completeJson ? scheduledDeletionDate(body) : null;
    } on ApiException catch (error) {
      if (_definiteSchedulingRefusal(error, refusalHeaders)) rethrow;
      return null;
    } catch (_) {
      return null;
    }
  }

  static bool _deletionJson(Map<String, String> headers) {
    final contentType = headers['content-type'];
    return !headers.containsKey('content-range') &&
        contentType != null &&
        !contentType.contains(',') &&
        contentType.split(';').first.trim().toLowerCase() == 'application/json';
  }

  static bool _definiteSchedulingRefusal(
    ApiException error,
    Map<String, String>? headers,
  ) {
    final requestId = error.requestId;
    // This native password denial occurs before looking up or creating a deletion request.
    // All uncorrelated or ambiguous responses keep scheduling locked on this screen.
    return error.status == 401 &&
        error.code == 'INVALID_CREDENTIALS' &&
        requestId != null &&
        headers != null &&
        _deletionJson(headers) &&
        headers['x-request-id'] == requestId &&
        RegExp(r'^[A-Za-z0-9_-]{8,64}$').matchAsPrefix(requestId)?.end ==
            requestId.length;
  }

  /// Dedicated current own status, not a bounded history approximation.
  Future<OwnDeletionStatus?> ownDeletionStatus() async {
    try {
      var whole = false;
      final raw = await _api.readExactSession(
        '/api/v1/users/me/deletion-status',
        fresh: true,
        onHeaders: (h) => whole = _deletionJson(h),
      );
      return whole ? parseOwnDeletionStatus(raw) : null;
    } catch (_) {
      return null;
    }
  }

  /// The actual cancellation action accepts no payload, and only exact
  /// current-session empty204 confirms it. Do not replay on ambiguity.
  Future<bool> cancelDeletion() async {
    try {
      return await _api.deleteExactSessionNoContent(
        '/api/v1/users/me/deletion',
        requireEmptyBody: true,
      );
    } catch (_) {
      return false;
    }
  }

  static Iterable<Map<String, dynamic>> _array(Object? json) {
    final items = json is List
        ? json
        : (json is Map<String, dynamic>
              ? (json['items'] as List<dynamic>? ?? const [])
              : const []);
    return items.whereType<Map<String, dynamic>>();
  }
}

enum ReportIntake { confirmed, alreadyReported, unconfirmed }

/// Reporting and appeals — the user-facing half of Trust & Safety.
class ModerationService {
  ModerationService(this._api);

  final NexoraApiClient _api;

  List<ReportReason>? _cachedReasons;

  /// The reportable reasons, from the server, so the form and the policy cannot disagree.
  Future<List<ReportReason>> reasons() async {
    final cached = _cachedReasons;
    if (cached != null) return cached;
    final json = await _api.get('/api/v1/reports/reasons');
    final parsed = (json as List<dynamic>)
        .whereType<Map<String, dynamic>>()
        .map(ReportReason.fromJson)
        .toList(growable: false);
    _cachedReasons = parsed;
    return parsed;
  }

  /// Files a report.
  ///
  /// Reporting is separate from blocking an account. Do not claim a block from this request.
  ///
  /// A report against content the reporter cannot see returns the same `404` as content that does not
  /// exist, so a failure here must not be presented as "that post is gone".
  Future<bool> report({
    required String targetType,
    required String targetId,
    required String reason,
    String? detail,
    String? sourceSurface,
  }) async =>
      await reportIntake(
        targetType: targetType,
        targetId: targetId,
        reason: reason,
        detail: detail,
        sourceSurface: sourceSurface,
      ) ==
      ReportIntake.confirmed;

  Future<ReportIntake> reportIntake({
    required String targetType,
    required String targetId,
    required String reason,
    String? detail,
    String? sourceSurface,
  }) async {
    var completeJson = false;
    try {
      final receipt = await _api.postExactSession(
        '/api/v1/reports',
        expectedStatus: 201,
        body: {
          'targetType': targetType,
          'targetId': targetId,
          'reason': reason,
          if (detail != null && detail.isNotEmpty) 'detail': detail,
          'sourceSurface': ?sourceSurface,
        },
        onHeaders: (headers) {
          final contentType = headers['content-type'];
          completeJson =
              !headers.containsKey('content-range') &&
              contentType != null &&
              !contentType.contains(',') &&
              contentType.split(';').first.trim().toLowerCase() ==
                  'application/json';
        },
      );
      if (!completeJson || receipt is! Map<String, dynamic>) {
        return ReportIntake.unconfirmed;
      }
      final reportId = receipt['reportId'];
      final caseId = receipt['caseId'];
      final severity = receipt['severity'];
      // Confirm the native acknowledgement without returning or retaining case or triage fields.
      final valid =
          reportId is String &&
          _reportReceiptUuid.hasMatch(reportId) &&
          caseId is String &&
          _reportReceiptUuid.hasMatch(caseId) &&
          severity is int &&
          severity >= -2147483648 &&
          severity <= 2147483647 &&
          receipt['escalated'] is bool &&
          receipt['contentLimited'] is bool &&
          (targetType != 'COMMUNITY' || receipt['contentLimited'] == false);
      return valid ? ReportIntake.confirmed : ReportIntake.unconfirmed;
    } on ApiException catch (error) {
      if (targetType == 'COMMUNITY' &&
          error.status == 409 &&
          error.code == 'ALREADY_REPORTED') {
        return ReportIntake.alreadyReported;
      }
      return ReportIntake.unconfirmed;
    } on FormatException {
      return ReportIntake.unconfirmed;
    }
  }

  static final _reportReceiptUuid = RegExp(
    r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
  );

  /// Reports the caller has filed.
  Future<List<OwnReportSummary>> myReports({int limit = 30}) async {
    if (limit < 1 || limit > 50) {
      throw const FormatException('Invalid report history window');
    }
    var completeJson = false;
    final raw = await _api.readExactSession(
      '/api/v1/reports?limit=$limit',
      fresh: true,
      onHeaders: (headers) {
        final type = headers['content-type'];
        completeJson =
            !headers.containsKey('content-range') &&
            !headers.containsKey('x-next-cursor') &&
            type != null &&
            !type.contains(',') &&
            type.split(';').first.trim().toLowerCase() == 'application/json';
      },
    );
    if (!completeJson || raw is! List || raw.length > limit) {
      throw const FormatException('Unconfirmed report history');
    }
    final seen = <String>{}, reports = <OwnReportSummary>[];
    for (final row in raw) {
      final report = OwnReportSummary.fromExact(row);
      if (!seen.add(report.id)) {
        throw const FormatException('Duplicate report history row');
      }
      reports.add(report);
    }
    return List.unmodifiable(reports);
  }

  /// Withdraws a report. Note this does **not** close the case: other reports may exist against the same
  /// content, and one reporter changing their mind is not a review outcome.
  Future<void> withdrawReport(String reportId) =>
      _api.delete('/api/v1/reports/${Uri.encodeComponent(reportId)}');

  /// Appeals a decision. Decided by somebody other than the original decider, which the server enforces.
  ///
  /// [statement] is optional server-side (somebody who simply disagrees should not have to compose an
  /// argument to be heard) and capped at 2000 characters; an empty one is omitted rather than sent blank.
  Future<FiledAppeal> appeal({
    required String decisionId,
    String? statement,
    String? structuredReason,
  }) async {
    final trimmed = statement?.trim();
    if (!_appealUuid.hasMatch(decisionId)) throw _appealUnconfirmed();
    var complete = false;
    final json = await _api.postExactSession(
      '/api/v1/appeals',
      expectedStatus: 201,
      onHeaders: (headers) => complete = _appealJson(headers),
      body: {
        'decisionId': decisionId,
        if (trimmed != null && trimmed.isNotEmpty)
          'statement': trimmed.length > 2000
              ? trimmed.substring(0, 2000)
              : trimmed,
        'structuredReason': ?structuredReason,
      },
    );
    if (!complete || json is! Map<String, dynamic>) throw _appealUnconfirmed();
    final id = json['appealId'];
    final deadline = _appealInstant(json['slaDeadline']);
    if (id is! String ||
        id.length != 36 ||
        !_appealUuid.hasMatch(id) ||
        deadline == null) {
      throw _appealUnconfirmed();
    }
    return FiledAppeal(appealId: id, slaDeadline: deadline);
  }

  static ApiException _appealUnconfirmed() => ApiException(
    status: 409,
    code: 'APPEAL_OUTCOME_UNCONFIRMED',
    message:
        'The appeal receipt could not be confirmed. Check your appeal history before retrying.',
  );

  /// The signed-in account's ordinary first appeal-history slice. Unknown is not empty.
  Future<OwnAppealHistory?> ownAppealHistory() async {
    const limit = 20;
    try {
      var complete = false;
      final payload = await _api.readExactSession(
        '/api/v1/appeals?limit=$limit',
        onHeaders: (headers) => complete =
            _appealJson(headers) && !headers.containsKey('x-next-cursor'),
      );
      if (!complete || payload is! List || payload.length > limit) return null;
      final appealIds = <String>{};
      final decisionIds = <String>{};
      final rows = <Appeal>[];
      for (final row in payload) {
        if (row is! Map<String, dynamic>) return null;
        final appeal = row['appealId'];
        final decision = row['decisionId'];
        final status = row['status'];
        final outcome = row['outcome'];
        final note = row['outcomeNote'];
        final created = _appealInstant(row['createdAt']);
        final deadline = _appealInstant(row['slaDeadline']);
        final decided = _appealInstant(row['decidedAt']);
        if (appeal is! String ||
            !_appealUuid.hasMatch(appeal) ||
            !appealIds.add(appeal) ||
            decision is! String ||
            !_appealUuid.hasMatch(decision) ||
            !decisionIds.add(decision) ||
            (status != 'RECEIVED' &&
                status != 'IN_REVIEW' &&
                status != 'DECIDED') ||
            (note != null && note is! String) ||
            created == null ||
            deadline == null ||
            (status == 'DECIDED'
                ? decided == null ||
                      (outcome != 'UPHELD' &&
                          outcome != 'OVERTURNED' &&
                          outcome != 'MODIFIED' &&
                          outcome != 'INVALID')
                : outcome != null ||
                      note != null ||
                      row['decidedAt'] != null)) {
          return null;
        }
        rows.add(
          Appeal(
            appealId: appeal,
            decisionId: decision,
            status: status as String,
            outcome: outcome as String?,
            outcomeNote: note as String?,
            createdAt: created,
            slaDeadline: deadline,
            decidedAt: decided,
          ),
        );
      }
      return OwnAppealHistory(
        rows: List.unmodifiable(rows),
        mayHaveOlder: rows.length == limit,
      );
    } on ApiException {
      return null;
    } on FormatException {
      return null;
    }
  }

  static bool _appealJson(Map<String, String> headers) {
    final type = headers['content-type'];
    return !headers.containsKey('content-range') &&
        type != null &&
        !type.contains(',') &&
        type.split(';').first.trim().toLowerCase() == 'application/json';
  }

  static final _appealUuid = RegExp(
    r'^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$',
  );

  static final _appealInstantPattern = RegExp(
    r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$',
  );

  static DateTime? _appealInstant(Object? value) {
    if (value is! String || !_appealInstantPattern.hasMatch(value)) return null;
    final instant = DateTime.tryParse(value);
    return instant != null &&
            instant.toIso8601String().substring(0, 19) == value.substring(0, 19)
        ? instant
        : null;
  }

  /// The caller's own appeals, newest first.
  Future<List<Appeal>> myAppeals({int limit = 20}) async {
    final json = await _api.get('/api/v1/appeals', query: {'limit': limit});
    final items = json is List
        ? json
        : (json is Map<String, dynamic>
              ? (json['items'] as List<dynamic>? ?? const [])
              : const []);
    return items
        .whereType<Map<String, dynamic>>()
        .map(Appeal.fromJson)
        .toList(growable: false);
  }
}

/// Server-published configuration and feature flags.
class ConfigService {
  ConfigService(this._api);

  final NexoraApiClient _api;

  AppConfig _config = AppConfig.fallback;
  Map<String, bool> _flags = const {};

  /// The configuration in effect. Falls back to conservative defaults until [load] succeeds.
  AppConfig get config => _config;

  bool flag(String key) => _flags[key] ?? false;

  Future<void>? _loading;
  bool _loaded = false;

  /// True once a [load] has fetched the server's real configuration.
  bool get isLoaded => _loaded;

  /// [load], shared: a screen that needs capabilities before the start-up load has finished (sign-in
  /// buttons) awaits the same request rather than issuing its own.
  Future<void> ensureLoaded() => _loaded
      ? Future.value()
      : (_loading ??= load().whenComplete(() => _loading = null));

  /// Fetches configuration and flags. Tolerant of failure: the app must start without the server.
  Future<void> load() async {
    try {
      final json = await _api.get('/api/v1/meta/config');
      if (json is Map<String, dynamic>) {
        _config = AppConfig.fromJson(json);
        _loaded = true;
      }
    } catch (_) {
      // Defaults stand.
    }
    try {
      final json = await _api.get('/api/v1/flags');
      if (json is Map<String, dynamic>) {
        final parsed = <String, bool>{};
        json.forEach((key, value) {
          if (value is bool) parsed[key] = value;
        });
        _flags = parsed;
      } else if (json is List) {
        final parsed = <String, bool>{};
        for (final entry in json.whereType<Map<String, dynamic>>()) {
          final key = entry['key'] as String?;
          final enabled = entry['enabled'] as bool?;
          if (key != null && enabled != null) parsed[key] = enabled;
        }
        _flags = parsed;
      }
    } catch (_) {
      // No flags means every gated feature stays off, which is the safe default.
    }
  }

  /// Whether this build is still supported. A `426` on any request is the authoritative answer; this is
  /// the proactive check so the app can warn before a request fails.
  Future<bool> isSupportedBuild() async {
    try {
      await _api.get('/api/v1/meta/minimum-versions');
      return true;
    } catch (_) {
      return true;
    }
  }
}
