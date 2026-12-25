import '../core/token_store.dart';

/// Display metadata for one of the current owner's registered passkeys, never key material.
typedef OwnPasskey = ({String id, String? label, DateTime createdAt});

/// The result of a password step — the API's `LoginResponse`.
///
/// Exactly one of [tokens] or [mfaTicket] is populated; [status] says which, so the UI branches on a
/// documented string rather than on which field happens to be null.
class LoginResult {
  const LoginResult({
    required this.status,
    this.tokens,
    this.mfaTicket,
    this.methods = const [],
    this.reactivated = false,
    this.signup,
    this.deviceTicket,
    this.deviceChannel,
    this.deviceDestinationHint,
  });

  /// `AUTHENTICATED` | `MFA_REQUIRED`, and for a Google/Apple sign-in also `SIGNUP_REQUIRED`.
  final String status;
  final TokenPair? tokens;
  final String? mfaTicket;
  final List<String> methods;
  final bool reactivated;

  /// Set only with `SIGNUP_REQUIRED`: a verified provider identity that has no account here yet.
  final OAuthSignup? signup;

  /// Set only with `DEVICE_VERIFICATION_REQUIRED`: the password was right, the device is not recognised, and the
  /// server sent a six-digit code to the account's verified contact. Redeemed with
  /// `AuthService.verifyDevice`; single-use and bound to this device.
  final String? deviceTicket;

  /// `EMAIL` | `SMS`.
  final String? deviceChannel;

  /// Where the code went, masked by the server.
  final String? deviceDestinationHint;

  bool get needsDeviceVerification =>
      status == 'DEVICE_VERIFICATION_REQUIRED' && (deviceTicket?.isNotEmpty ?? false);

  bool get needsMfa => status == 'MFA_REQUIRED';
  bool get needsSignup => status == 'SIGNUP_REQUIRED' && signup != null;

  factory LoginResult.fromJson(Map<String, dynamic> json) {
    final rawTokens = json['tokens'] as Map<String, dynamic>?;
    final rawMfa = json['mfa'] as Map<String, dynamic>?;
    final rawDevice = json['deviceVerification'] as Map<String, dynamic>?;
    return LoginResult(
      status: json['status'] as String? ?? 'AUTHENTICATED',
      tokens: rawTokens == null ? null : _tokensFrom(rawTokens),
      mfaTicket: rawMfa?['mfaTicket'] as String?,
      methods: (rawMfa?['methods'] as List<dynamic>? ?? const [])
          .whereType<String>()
          .toList(growable: false),
      reactivated: json['reactivated'] as bool? ?? false,
      signup: json['signup'] is Map<String, dynamic>
          ? OAuthSignup.fromJson(json['signup'] as Map<String, dynamic>)
          : null,
      deviceTicket: rawDevice?['deviceTicket'] as String?,
      deviceChannel: rawDevice?['channel'] as String?,
      deviceDestinationHint: rawDevice?['destinationHint'] as String?,
    );
  }
}

/// The single-use ticket for finishing a signup that began with Google or Apple.
///
/// [email] is the provider's verified address, shown so the person knows which account they are creating;
/// it cannot be edited because the ticket is bound to it.
class OAuthSignup {
  const OAuthSignup({required this.ticket, this.email, this.suggestedName, this.expiresAt});

  final String ticket;
  final String? email;
  final String? suggestedName;
  final DateTime? expiresAt;

  factory OAuthSignup.fromJson(Map<String, dynamic> json) => OAuthSignup(
        ticket: json['ticket'] as String? ?? '',
        email: json['email'] as String?,
        suggestedName: json['suggestedName'] as String?,
        expiresAt: DateTime.tryParse(json['expiresAt'] as String? ?? ''),
      );
}

/// `GET /auth/contact/phone`: whether texts can be sent, the number on the account (masked), and what
/// confirming a change will ask for.
class PhoneStatus {
  const PhoneStatus({
    required this.available,
    this.number,
    this.lastDigits,
    required this.confirmWith,
    this.allowedPrefixes = const [],
  });

  final bool available;

  /// Masked for display, e.g. `+91 ••••• ••321`. Null when there is no number.
  final String? number;
  final String? lastDigits;

  /// `password` or `step-up`.
  final String confirmWith;
  final List<String> allowedPrefixes;

  bool get hasNumber => number != null && number!.isNotEmpty;
  bool get needsPassword => confirmWith == 'password';

  factory PhoneStatus.fromJson(Map<String, dynamic> json) => PhoneStatus(
        available: json['available'] as bool? ?? false,
        number: json['number'] as String?,
        lastDigits: json['lastDigits'] as String?,
        confirmWith: json['confirmWith'] as String? ?? 'password',
        allowedPrefixes: (json['allowedPrefixes'] as List<dynamic>? ?? const [])
            .whereType<String>()
            .toList(growable: false),
      );
}

/// One Google or Apple identity linked to this account.
class ConnectedAccount {
  const ConnectedAccount({required this.provider, this.email, this.linkedAt, this.linkedAtReceipt});

  /// `GOOGLE` | `APPLE`.
  final String provider;
  final String? email;
  final DateTime? linkedAt;

  /// Original server timestamp, kept verbatim (including sub-microsecond
  /// precision) for a conditional disconnect of exactly this linkage.
  final String? linkedAtReceipt;

  static final _linkedInstant = RegExp(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$');

  static String? exactLinkedAt(Object? raw) {
    if (raw is! String || _linkedInstant.matchAsPrefix(raw)?.end != raw.length) return null;
    final parsed = DateTime.tryParse(raw);
    if (parsed == null || !parsed.isUtc ||
        parsed.toIso8601String().substring(0, 19) != raw.substring(0, 19)) {
      return null;
    }
    return raw;
  }


  factory ConnectedAccount.fromJson(Map<String, dynamic> json) => ConnectedAccount(
        provider: json['provider'] as String? ?? '',
        email: json['email'] as String?,
        linkedAt: DateTime.tryParse(exactLinkedAt(json['linkedAt']) ?? ''),
        linkedAtReceipt: exactLinkedAt(json['linkedAt']),
      );
}

/// `GET /auth/oauth`: what this deployment offers, what is linked, and how a change is confirmed.
class ConnectedAccounts {
  const ConnectedAccounts({
    required this.providers,
    required this.connected,
    required this.confirmWith,
    required this.hasPassword,
  });

  final List<String> providers;
  final List<ConnectedAccount> connected;
  final String confirmWith;

  /// False for an account created with Google/Apple and never given a password. Unlinking its last
  /// provider would lock it out, which the server refuses.
  final bool hasPassword;

  bool get needsPassword => confirmWith == 'password';

  ConnectedAccount? linked(String provider) {
    for (final c in connected) {
      if (c.provider == provider) return c;
    }
    return null;
  }

  factory ConnectedAccounts.fromJson(Map<String, dynamic> json) => ConnectedAccounts(
        providers: (json['providers'] as List<dynamic>? ?? const [])
            .whereType<String>()
            .toList(growable: false),
        connected: (json['connected'] as List<dynamic>? ?? const [])
            .whereType<Map<String, dynamic>>()
            .map(ConnectedAccount.fromJson)
            .toList(growable: false),
        confirmWith: json['confirmWith'] as String? ?? 'password',
        hasPassword: json['hasPassword'] as bool? ?? true,
      );
}

/// Narrows a token envelope to a usable pair, or null when either value is missing. The one place the
/// optional-to-required step happens, matching the web app's `toSessionTokens`.
TokenPair? _tokensFrom(Map<String, dynamic> json) {
  final access = json['accessToken'] as String?;
  final refresh = json['refreshToken'] as String?;
  if (access == null || access.isEmpty || refresh == null || refresh.isEmpty) {
    return null;
  }
  return TokenPair(accessToken: access, refreshToken: refresh);
}

/// A verification acknowledgement — the API's `VerificationPendingResponse`.
class VerificationPending {
  const VerificationPending({required this.destinationHint, required this.channel});

  final String destinationHint;
  final String channel;

  factory VerificationPending.fromJson(Map<String, dynamic> json) => VerificationPending(
        destinationHint: json['destinationHint'] as String? ?? '',
        channel: json['channel'] as String? ?? 'email',
      );
}
