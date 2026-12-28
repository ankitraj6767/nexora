import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import '../core/api_client.dart';
import '../core/api_exception.dart';
import '../core/local_store.dart';
import '../core/token_store.dart';
import '../models/profile.dart';
import 'auth_service.dart';

/// Where the app is in its authentication lifecycle.
enum AuthStatus {
  /// Still deciding — restoring a persisted session and validating it against the API.
  unknown,

  /// No usable session. The router shows the sign-in stack.
  signedOut,

  /// A validated session with a loaded profile.
  signedIn,

  /// A held session that could not be *validated* because the server was unreachable, and no cached
  /// profile was available to render a shell from.
  ///
  /// Distinct from [signedOut], and the distinction is the whole point: signed-out means the tokens
  /// are gone, unreachable means they are intact and untested. Collapsing the two is how an app
  /// ejects people to a sign-in screen on a train.
  unreachable,

  /// A secure storage read failed: no sign-in decision is possible yet.
  storageUnavailable,
}

/// Closed, non-sensitive diagnosis from the current secure-store restore.
/// The plugin returns a fixed error code with integer OSStatus details on
/// iOS; arbitrary messages, details and credential values are never kept.
enum StorageFailure {
  pluginUnavailable,
  entitlement,
  interactionUnavailable,
  other;

  String get semanticsIdentifier => switch (this) {
    pluginUnavailable => 'nexora-storage-plugin-unavailable',
    entitlement => 'nexora-storage-entitlement',
    interactionUnavailable => 'nexora-storage-interaction-unavailable',
    other => 'nexora-storage-other',
  };

  static StorageFailure classify(Object error) {
    if (error is MissingPluginException) return pluginUnavailable;
    if (error is PlatformException &&
        error.code == 'Unexpected security result code' &&
        error.details is int) {
      // Security.framework errSecMissingEntitlement / errSecInteractionNotAllowed.
      if (error.details == -34018) return entitlement;
      if (error.details == -25308) return interactionUnavailable;
    }
    return other;
  }
}

/// The single source of truth for "who is signed in", and the seam every screen listens to.
///
/// A [ChangeNotifier] rather than a heavier state solution: the app has exactly one piece of global
/// state — the session — and a notifier the root widget rebuilds on is the smallest thing that works.
/// It also owns the `onAuthLost` wiring, so a failed refresh deep inside any request drops the whole
/// app to sign-in exactly once.
enum _OnboardingEntry { none, registration, restoration, returningLogin }

class SessionController extends ChangeNotifier {
  // Fields are private but the constructor parameters are public, so an initializing formal cannot
  // be used here without exposing the private names as parameter names.
  // ignore_for_file: prefer_initializing_formals
  SessionController({
    required NexoraApiClient api,
    required AuthService auth,
    required LocalStore store,
  }) : _api = api,
       _auth = auth,
       _store = store {
    _api.onAuthLost = _handleAuthLost;
  }

  final NexoraApiClient _api;
  final AuthService _auth;
  final LocalStore _store;

  AuthStatus _status = AuthStatus.unknown;
  StorageFailure? _storageFailure;
  Profile? _me;
  bool _validated = false;
  int? _profileScopeGeneration;
  bool _mayRestoreProfile = true;
  _OnboardingEntry _onboardingEntry = _OnboardingEntry.none;
  String? _pendingOnboardingOwner;

  AuthStatus get status => _status;
  StorageFailure? get storageFailure =>
      _status == AuthStatus.storageUnavailable ? _storageFailure : null;
  Profile? get me => _me;
  bool get needsOnboarding =>
      _pendingOnboardingOwner != null &&
      _pendingOnboardingOwner == profileCacheOwner;

  Future<void> dismissOnboarding() async {
    final owner = _pendingOnboardingOwner;
    _pendingOnboardingOwner = null;
    if (owner == null) return;
    try {
      await _store.clearPendingOnboarding(owner);
    } catch (_) {
      // Storage failure must not prevent the viewer from using the app.
    }
  }

  /// Only the identity attached to this live session can own a profile cache.
  /// A newly adopted token pair has no known viewer until /users/me answers.
  String? get profileCacheOwner =>
      _profileScopeGeneration == _api.sessionGeneration ? _me?.userId : null;

  /// Whether the current profile came from the server this launch, as opposed to the on-device cache.
  ///
  /// Surfaced so a screen can show an "offline — showing saved content" affordance rather than
  /// presenting stale data as live. An unvalidated session is still usable; it is just not *proven*.
  bool get isValidated => _validated;

  /// Restores a persisted session at startup and validates it with a real call.
  ///
  /// A present token is not a valid session — the account may have been suspended — so the only
  /// honest check is `/users/me`. But a *failed* check is two different situations that were
  /// previously treated as one:
  ///
  ///  - the server answered and rejected the token: the session is genuinely dead, clear it;
  ///  - the server could not be reached: nothing has been learned about the token, so destroying it
  ///    would sign out a user whose only mistake was being in a tunnel.
  ///
  /// The API client already draws exactly this distinction when a refresh fails. This method used to
  /// not, which made launching offline a silent sign-out — and because tokens were cleared, it was
  /// unrecoverable: reconnecting did not bring the session back, the user had to type a password.
  Future<void> bootstrap() async {
    _onboardingEntry = _OnboardingEntry.restoration;
    final restoring = _api.restore();
    final generation = _api.sessionGeneration;
    try {
      await restoring;
    } catch (error) {
      if (generation == _api.sessionGeneration) {
        _storageFailure = StorageFailure.classify(error);
        _set(AuthStatus.storageUnavailable, null, validated: false);
      }
      return;
    }
    if (generation != _api.sessionGeneration) return;
    if (!_api.hasSession) {
      _set(AuthStatus.signedOut, null, validated: false);
      return;
    }
    await _loadProfileOrSignOut();
  }

  /// Adopts a fresh token pair (from sign-in, MFA completion or verification) and loads the profile.
  Future<void> adoptSession(
    TokenPair tokens, {
    bool newRegistration = false,
  }) async {
    _pendingOnboardingOwner = null;
    _onboardingEntry = newRegistration
        ? _OnboardingEntry.registration
        : _OnboardingEntry.returningLogin;
    // A successful authentication can identify a different account. Its
    // fresh credentials cannot inherit the previous account's cached identity.
    _mayRestoreProfile = false;
    final previousCleanup = _confirmedRevocationCleanup;
    final adopting = _api.setTokens(tokens);
    final generation = _api.sessionGeneration;
    await adopting;
    if (previousCleanup != null) await previousCleanup;
    if (generation != _api.sessionGeneration) return;
    await _loadProfileOrSignOut();
  }

  int _ownReceiptRevision = 0;
  Future<void>? _confirmedRevocationCleanup;

  /// Adopt a verified own ProfileView from an exact current-scope edit.
  /// No asynchronous global cache write is started from a mutation callback:
  /// a normal later session refresh can update the saved offline projection.
  bool adoptOwnProfileReceipt(
    Profile profile, {
    required String owner,
    required int generation,
    required int epoch,
  }) {
    if (_status != AuthStatus.signedIn ||
        !_validated ||
        !_api.hasSession ||
        profileCacheOwner != owner ||
        generation != _api.sessionGeneration ||
        epoch != _api.credentialEpoch ||
        profile.userId != owner ||
        !profile.isSelf ||
        profile.relationshipLabel != 'SELF') {
      return false;
    }
    _ownReceiptRevision++;
    _me = profile;
    _profileScopeGeneration = generation;
    notifyListeners();
    return true;
  }

  /// Re-fetches the profile, e.g. after an edit. Silent on failure — the existing profile stays.
  Future<void> refreshProfile() async {
    final generation = _api.sessionGeneration,
        receiptRevision = _ownReceiptRevision;
    try {
      final json = await _api.get('/api/v1/users/me');
      if (generation != _api.sessionGeneration ||
          receiptRevision != _ownReceiptRevision) {
        return;
      }
      final profile = Profile.fromJson(json as Map<String, dynamic>);
      _me = profile;
      _validated = true;
      _profileScopeGeneration = generation;
      _mayRestoreProfile = true;
      await _cache(profile);
      if (generation != _api.sessionGeneration ||
          receiptRevision != _ownReceiptRevision) {
        return;
      }
      notifyListeners();
    } catch (_) {
      // Non-fatal: keep the profile we have rather than blanking the UI.
    }
  }

  /// Retries validation after an [AuthStatus.unreachable] launch, or upgrades an unvalidated
  /// signed-in session once connectivity returns.
  Future<void> retryValidation() async {
    if (_status == AuthStatus.storageUnavailable) {
      await bootstrap();
      return;
    }
    if (!_api.hasSession) {
      _set(AuthStatus.signedOut, null, validated: false);
      return;
    }
    await _loadProfileOrSignOut();
  }

  /// Signs out. Revoke server-side first, then clear locally — the other order discards the token
  /// needed to authenticate the revocation, leaving a live session the user believes they ended.
  /// Runs at the start of [signOut], while the session is still valid — for work that needs it, such as
  /// unregistering this device's push token so the next person to use the phone gets nothing meant for
  /// the last one. Failures are swallowed: signing out must always complete.
  Future<void> Function()? beforeSignOut;

  Future<void> signOut() async {
    final generation = _api.sessionGeneration;
    try {
      await beforeSignOut?.call().timeout(const Duration(seconds: 5));
    } catch (_) {
      // Best effort; the server also drops a token once the provider reports it dead.
    }
    if (generation != _api.sessionGeneration) return;
    try {
      await _auth.logout();
    } catch (_) {
      // Already expired, revoked, or unreachable. The local tokens still have to go.
    }
    if (generation != _api.sessionGeneration) return;
    await _api.clear();
    if (generation + 1 != _api.sessionGeneration) return;
    await _store.clearSessionScoped();
    if (generation + 1 != _api.sessionGeneration) return;
    _set(AuthStatus.signedOut, null, validated: false);
  }

  /// The server already revoked every session. Do not dispatch logout,
  /// refresh, or another account action with those credentials.
  Future<void> retireConfirmedDeactivation({
    required String owner,
    required int generation,
    required int epoch,
  }) async {
    if (_status != AuthStatus.signedIn ||
        !_validated ||
        !_api.hasSession ||
        profileCacheOwner != owner ||
        generation != _api.sessionGeneration ||
        epoch != _api.credentialEpoch ||
        _confirmedRevocationCleanup != null) {
      return;
    }
    final completion = Completer<void>();
    _confirmedRevocationCleanup = completion.future;
    try {
      // Clear in-memory credentials immediately, then wait for secure storage.
      final clearing = _api.clear();
      _set(AuthStatus.unknown, null, validated: false);
      await clearing;
      if (generation + 1 != _api.sessionGeneration) return;
      await _store.clearSessionScoped();
      if (generation + 1 != _api.sessionGeneration) return;
      _set(AuthStatus.signedOut, null, validated: false);
    } catch (error) {
      if (generation + 1 == _api.sessionGeneration) {
        _storageFailure = StorageFailure.classify(error);
        _set(AuthStatus.storageUnavailable, null, validated: false);
      }
    } finally {
      completion.complete();
      if (identical(_confirmedRevocationCleanup, completion.future)) {
        _confirmedRevocationCleanup = null;
      }
    }
  }

  Future<void> _loadProfileOrSignOut() async {
    final generation = _api.sessionGeneration;
    try {
      final json = await _api.get('/api/v1/users/me');
      if (generation != _api.sessionGeneration) return;
      final profile = Profile.fromJson(json as Map<String, dynamic>);
      await _cache(profile);
      if (generation != _api.sessionGeneration) return;
      _mayRestoreProfile = true;
      await _prepareOnboarding(profile, generation);
      if (generation != _api.sessionGeneration) return;
      _set(AuthStatus.signedIn, profile, validated: true);
    } on ApiException catch (e) {
      // Old requests must not sign out a replacement account, or render the
      // profile that belonged to a retired session.
      if (generation != _api.sessionGeneration) return;
      if (e.isNetwork) {
        // The server was never reached. The token is untested, not rejected — keep it, and fall back
        // to the last profile this device saw so the app opens into its shell. Any subsequent request
        // that does reach the server will resolve the question: a genuinely revoked token produces a
        // 401, the refresh fails, and `onAuthLost` signs out for real.
        final cached = _mayRestoreProfile ? await _store.readProfile() : null;
        if (generation != _api.sessionGeneration) return;
        if (cached != null) {
          try {
            final profile = Profile.fromJson(cached);
            await _prepareOnboarding(profile, generation);
            if (generation != _api.sessionGeneration) return;
            _set(AuthStatus.signedIn, profile, validated: false);
            return;
          } catch (_) {
            // A cached document this build can no longer parse. Fall through to `unreachable`.
          }
        }
        _set(AuthStatus.unreachable, null, validated: false);
        return;
      }
      // The server answered and would not turn this token into a profile: dead, revoked, suspended,
      // or the account is gone. This is the only branch that may destroy credentials.
      await _forget();
    } catch (_) {
      if (generation != _api.sessionGeneration) return;
      // A malformed body from an otherwise-successful call. Treated as a dead session rather than a
      // network fault, because the server did answer.
      await _forget();
    }
  }

  Future<void> _prepareOnboarding(Profile profile, int generation) async {
    final intent = _onboardingEntry;
    if (intent == _OnboardingEntry.none) return;
    String? pending;
    try {
      if (intent == _OnboardingEntry.registration) {
        pending = profile.userId;
        await _store.writePendingOnboarding(pending);
      } else if (intent == _OnboardingEntry.restoration) {
        final owner = await _store.readPendingOnboarding();
        if (owner == profile.userId) pending = owner;
      } else {
        await _store.clearPendingOnboarding(profile.userId);
      }
    } catch (_) {
      // A registration can still onboard in this session if storage is unavailable.
    }
    if (generation != _api.sessionGeneration || intent != _onboardingEntry) {
      return;
    }
    _pendingOnboardingOwner = pending;
    _onboardingEntry = _OnboardingEntry.none;
  }

  Future<void> _forget() async {
    final generation = _api.sessionGeneration;
    await _api.clear();
    if (generation + 1 != _api.sessionGeneration) return;
    await _store.clearSessionScoped();
    if (generation + 1 != _api.sessionGeneration) return;
    _set(AuthStatus.signedOut, null, validated: false);
  }

  Future<void> _cache(Profile profile) async {
    try {
      await _store.writeProfile(profile.toJson());
    } catch (_) {
      // Caching is a convenience. Failing to write it must not fail the sign-in that produced it.
    }
  }

  void _handleAuthLost() {
    // Called from the API client when a refresh fails against a server that answered. Tokens are
    // already cleared there; the cached profile is this side's responsibility.
    _me = null;
    _validated = false;
    _profileScopeGeneration = null;
    _status = AuthStatus.signedOut;
    _storageFailure = null;
    _pendingOnboardingOwner = null;
    _onboardingEntry = _OnboardingEntry.none;
    notifyListeners();
    _store.clearSessionScoped();
  }

  void _set(AuthStatus status, Profile? me, {required bool validated}) {
    _status = status;
    if (status != AuthStatus.storageUnavailable) _storageFailure = null;
    if (status == AuthStatus.signedOut) {
      _pendingOnboardingOwner = null;
      _onboardingEntry = _OnboardingEntry.none;
    }
    _me = me;
    _validated = validated;
    _profileScopeGeneration = me == null ? null : _api.sessionGeneration;
    notifyListeners();
  }
}
