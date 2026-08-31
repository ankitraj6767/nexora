import 'package:flutter/foundation.dart';

import '../core/api_client.dart';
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
}

/// The single source of truth for "who is signed in", and the seam every screen listens to.
///
/// A [ChangeNotifier] rather than a heavier state solution: the app has exactly one piece of global
/// state — the session — and a notifier the root widget rebuilds on is the smallest thing that works.
/// It also owns the `onAuthLost` wiring, so a failed refresh deep inside any request drops the whole
/// app to sign-in exactly once.
class SessionController extends ChangeNotifier {
  // Fields are private but the constructor parameters are public, so an initializing formal cannot
  // be used here without exposing the private names as parameter names.
  // ignore_for_file: prefer_initializing_formals
  SessionController({required NexoraApiClient api, required AuthService auth})
      : _api = api,
        _auth = auth {
    _api.onAuthLost = _handleAuthLost;
  }

  final NexoraApiClient _api;
  final AuthService _auth;

  AuthStatus _status = AuthStatus.unknown;
  Profile? _me;

  AuthStatus get status => _status;
  Profile? get me => _me;

  /// Restores a persisted session at startup and validates it with a real call. A present token is not
  /// a valid session — the account may have been suspended — so the only honest check is `/users/me`.
  Future<void> bootstrap() async {
    await _api.restore();
    if (!_api.hasSession) {
      _set(AuthStatus.signedOut, null);
      return;
    }
    await _loadProfileOrSignOut();
  }

  /// Adopts a fresh token pair (from sign-in, MFA completion or verification) and loads the profile.
  Future<void> adoptSession(TokenPair tokens) async {
    await _api.setTokens(tokens);
    await _loadProfileOrSignOut();
  }

  /// Re-fetches the profile, e.g. after an edit. Silent on failure — the existing profile stays.
  Future<void> refreshProfile() async {
    try {
      final json = await _api.get('/api/v1/users/me');
      _me = Profile.fromJson(json as Map<String, dynamic>);
      notifyListeners();
    } catch (_) {
      // Non-fatal: keep the profile we have rather than blanking the UI.
    }
  }

  /// Signs out. Revoke server-side first, then clear locally — the other order discards the token
  /// needed to authenticate the revocation, leaving a live session the user believes they ended.
  Future<void> signOut() async {
    try {
      await _auth.logout();
    } catch (_) {
      // Already expired, revoked, or unreachable. The local tokens still have to go.
    }
    await _api.clear();
    _set(AuthStatus.signedOut, null);
  }

  Future<void> _loadProfileOrSignOut() async {
    try {
      final json = await _api.get('/api/v1/users/me');
      _set(AuthStatus.signedIn, Profile.fromJson(json as Map<String, dynamic>));
    } catch (_) {
      // The token could not be turned into a profile — dead, revoked, or the account is gone.
      await _api.clear();
      _set(AuthStatus.signedOut, null);
    }
  }

  void _handleAuthLost() {
    // Called from the API client when a refresh fails. Tokens are already cleared there.
    _set(AuthStatus.signedOut, null);
  }

  void _set(AuthStatus status, Profile? me) {
    _status = status;
    _me = me;
    notifyListeners();
  }
}
