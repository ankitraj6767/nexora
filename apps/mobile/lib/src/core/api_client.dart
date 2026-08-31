import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import '../config/environment.dart';
import 'api_exception.dart';
import 'token_store.dart';

/// The one place the app talks to the Nexora API.
///
/// Centralised for the same reason the web client is: refresh-on-401 must happen in exactly one
/// place. Scattered refresh logic means several concurrent requests each try to rotate the same
/// single-use refresh token, and the server revokes the whole family for replay — signing the user
/// out for loading two tabs at once. Here a single in-flight refresh [Future] is shared by every
/// waiter.
class NexoraApiClient {
  NexoraApiClient({required TokenStore tokenStore, http.Client? httpClient})
      // ignore: prefer_initializing_formals — the field is private but the parameter is public.
      : _tokenStore = tokenStore,
        _http = httpClient ?? http.Client();

  final TokenStore _tokenStore;
  final http.Client _http;

  TokenPair? _tokens;
  Future<bool>? _refreshInFlight;

  /// Invoked when a refresh fails and the session is unrecoverable, so the app can drop to sign-in.
  /// Set once by the session controller.
  void Function()? onAuthLost;

  TokenPair? get tokens => _tokens;
  bool get hasSession => _tokens != null;

  Map<String, String> get _clientHeaders => {
        'X-Nexora-Platform': Environment.platform,
        'X-Nexora-App-Version': Environment.appVersion,
      };

  /// Loads any persisted session into memory. Called once at startup.
  Future<void> restore() async {
    _tokens = await _tokenStore.read();
  }

  /// Adopts a fresh token pair and persists it.
  Future<void> setTokens(TokenPair tokens) async {
    _tokens = tokens;
    await _tokenStore.write(tokens);
  }

  /// Forgets the session locally.
  Future<void> clear() async {
    _tokens = null;
    await _tokenStore.clear();
  }

  Future<dynamic> get(String path) => _send('GET', path);

  Future<dynamic> post(String path, {Object? body, bool anonymous = false}) =>
      _send('POST', path, body: body, anonymous: anonymous);

  Future<dynamic> patch(String path, {Object? body}) => _send('PATCH', path, body: body);

  Future<dynamic> put(String path, {Object? body}) => _send('PUT', path, body: body);

  Future<dynamic> delete(String path) => _send('DELETE', path);

  Future<dynamic> _send(
    String method,
    String path, {
    Object? body,
    bool anonymous = false,
    bool retrying = false,
  }) async {
    final uri = Uri.parse('${Environment.apiBaseUrl}$path');
    final headers = <String, String>{..._clientHeaders};
    if (body != null) headers['Content-Type'] = 'application/json';
    if (!anonymous && _tokens != null) {
      headers['Authorization'] = 'Bearer ${_tokens!.accessToken}';
    }

    late http.Response response;
    try {
      final request = http.Request(method, uri)..headers.addAll(headers);
      if (body != null) request.body = jsonEncode(body);
      final streamed = await _http.send(request).timeout(const Duration(seconds: 20));
      response = await http.Response.fromStream(streamed);
    } on TimeoutException {
      throw ApiException.network();
    } catch (_) {
      // Any transport-level failure (DNS, connection refused, TLS) is a network error, not a
      // rejected session — cookies/tokens are left alone so a blip does not sign the user out.
      throw ApiException.network();
    }

    if (response.statusCode == 401 && !anonymous && !retrying) {
      // Access token expired mid-session, which is expected rather than exceptional. Try one refresh.
      if (await _refresh()) {
        return _send(method, path, body: body, anonymous: anonymous, retrying: true);
      }
    }

    if (response.statusCode >= 200 && response.statusCode < 300) {
      if (response.statusCode == 204 || response.body.isEmpty) return null;
      return jsonDecode(utf8.decode(response.bodyBytes));
    }

    throw _errorFrom(response);
  }

  ApiException _errorFrom(http.Response response) {
    String code = 'UNKNOWN';
    String message = 'Request failed with status ${response.statusCode}.';
    String? requestId;
    try {
      final decoded = jsonDecode(utf8.decode(response.bodyBytes));
      if (decoded is Map && decoded['error'] is Map) {
        final error = decoded['error'] as Map;
        code = (error['code'] as String?) ?? code;
        message = (error['message'] as String?) ?? message;
        requestId = error['requestId'] as String?;
      }
    } catch (_) {
      // A non-JSON error body means something upstream of the application failed. The status is all
      // the information available.
    }
    return ApiException(
      status: response.statusCode,
      code: code,
      message: message,
      requestId: requestId,
    );
  }

  /// Refresh, guarded against concurrency. Every caller shares one in-flight attempt.
  Future<bool> _refresh() {
    return _refreshInFlight ??= _doRefresh().whenComplete(() => _refreshInFlight = null);
  }

  Future<bool> _doRefresh() async {
    final refreshToken = _tokens?.refreshToken;
    if (refreshToken == null) return false;

    try {
      final uri = Uri.parse('${Environment.apiBaseUrl}/api/v1/auth/refresh');
      final response = await _http
          .post(
            uri,
            headers: {'Content-Type': 'application/json', ..._clientHeaders},
            body: jsonEncode({'refreshToken': refreshToken}),
          )
          .timeout(const Duration(seconds: 20));

      if (response.statusCode < 200 || response.statusCode >= 300) {
        // The refresh token is spent, expired, or its family was revoked. Dropping the session is the
        // honest response — there is nothing left to authenticate with.
        await clear();
        onAuthLost?.call();
        return false;
      }

      final decoded = jsonDecode(utf8.decode(response.bodyBytes)) as Map<String, dynamic>;
      final access = decoded['accessToken'] as String?;
      final refresh = decoded['refreshToken'] as String?;
      if (access == null || access.isEmpty || refresh == null || refresh.isEmpty) {
        return false;
      }
      await setTokens(TokenPair(accessToken: access, refreshToken: refresh));
      return true;
    } on TimeoutException {
      // A network failure is not a revoked session. Leave the tokens in place.
      return false;
    } catch (_) {
      return false;
    }
  }

  void dispose() => _http.close();
}
