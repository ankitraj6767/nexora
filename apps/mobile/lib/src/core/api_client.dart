import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import '../config/environment.dart';
import 'api_exception.dart';
import 'token_store.dart';

/// Optional metadata from an already successful POST response. This does not
/// validate, retry or change the request or decoded body.
final class PostResponseObservation {
  int? _status;
  String? _contentType;
  int? _credentialEpoch;
  int? get credentialEpoch => _credentialEpoch;
  int? get status => _status;
  String? get contentType => _contentType;
}

class _ExactResponseTooLarge implements Exception {
  const _ExactResponseTooLarge();
}

/// The one place a request leaves this app.
///
/// Everything funnels through [_send] for the same reason the web client funnels through one module:
/// refresh-on-401 must happen in exactly one place, or a second call site eventually forgets it and
/// produces a session that expires mid-scroll.
class NexoraApiClient {
  NexoraApiClient({required TokenStore tokenStore, http.Client? httpClient})
    // ignore: prefer_initializing_formals — the field is private but the parameter is public.
    : _tokenStore = tokenStore,
      _http = httpClient ?? http.Client();

  final TokenStore _tokenStore;
  final http.Client _http;

  TokenPair? _tokens;
  int _credentialEpoch = 0;
  // Unlike credentialEpoch, this advances only when the session itself changes;
  // refreshing credentials within the same session must not retire its requests.
  int _sessionGeneration = 0;
  Future<void> _tokenWrites = Future.value();
  final _credentialEpochChanges = StreamController<void>.broadcast();
  Future<bool>? _refreshInFlight;
  int? _refreshGeneration;

  /// Invoked when a refresh fails and the session is unrecoverable, so the app can drop to sign-in.
  /// Set once by the session controller.
  void Function()? onAuthLost;

  /// Invoked when the server refuses this build outright with `426 Upgrade Required`.
  ///
  /// The server enforces a minimum-version floor against `X-Nexora-App-Version` (brief §64). A 426 is
  /// not an error to retry or show inline — every subsequent request will get the same answer — so it
  /// is surfaced as its own event and the app puts up a blocking update screen. Handled here rather
  /// than per call site because a floor that is only honoured on the endpoints somebody remembered is
  /// not a floor.
  void Function()? onUpdateRequired;

  /// Invoked when a request fails because the server could not be reached, and when one subsequently
  /// succeeds. Lets the shell show an offline banner without every screen polling.
  void Function(bool reachable)? onReachabilityChanged;

  bool? _reachable;

  TokenPair? get tokens => _tokens;
  bool get hasSession => _tokens != null;
  int get sessionGeneration => _sessionGeneration;

  /// Opaque in-memory fence: token adoption, refresh or removal retires an optional read.
  int get credentialEpoch => _credentialEpoch;

  /// Notifies optional private projections that their captured credential scope is retired.
  /// Carries no token or user data and never triggers a request.
  Stream<void> get credentialEpochChanges => _credentialEpochChanges.stream;

  void _advanceCredentialEpoch() {
    _credentialEpoch++;
    if (!_credentialEpochChanges.isClosed) _credentialEpochChanges.add(null);
  }

  Map<String, String> get _clientHeaders => {
    'X-Nexora-Platform': Environment.platform,
    'X-Nexora-App-Version': Environment.appVersion,
  };

  /// Loads any persisted session into memory. Called once at startup.
  Future<void> restore() async {
    final generation = ++_sessionGeneration;
    await _tokenWrites;
    try {
      final tokens = await _tokenStore.read();
      if (generation != _sessionGeneration) return;
      _tokens = tokens;
      _advanceCredentialEpoch();
    } catch (_) {
      if (generation == _sessionGeneration) {
        // No trustworthy read: retire only in-memory credentials. Never erase
        // persisted session material or pretend the store was empty.
        _tokens = null;
        _advanceCredentialEpoch();
      }
      rethrow;
    }
  }

  /// Adopts a fresh token pair and persists it.
  Future<void> setTokens(TokenPair tokens) {
    _sessionGeneration++;
    return _replaceTokens(tokens);
  }

  Future<void> _replaceTokens(TokenPair tokens) {
    _tokens = tokens;
    _advanceCredentialEpoch();
    return _persistTokens(() => _tokenStore.write(tokens));
  }

  /// Forgets the session locally.
  Future<void> clear() {
    _sessionGeneration++;
    _tokens = null;
    _advanceCredentialEpoch();
    return _persistTokens(_tokenStore.clear);
  }

  // The secure store writes a token pair in separate calls. A refresh write,
  // sign-out and subsequent login must reach it in the same order as memory.
  Future<void> _persistTokens(Future<void> Function() operation) {
    final next = _tokenWrites.then((_) => operation());
    _tokenWrites = next.catchError((Object _) {});
    return next;
  }

  // ------------------------------------------------------------------ verbs

  /// [onHeaders] receives a successful response's headers (lower-cased names) — for lists whose body must stay
  /// a bare array and whose next-page cursor therefore travels in `X-Next-Cursor`, like the comment thread.
  Future<dynamic> get(
    String path, {
    Map<String, Object?>? query,
    void Function(Map<String, String> headers)? onHeaders,
  }) => _send('GET', _withQuery(path, query), onHeaders: onHeaders);

  /// One signed-in HTTP 200 read; no redirect, refresh, replay, or anonymous fallback.
  /// For an explicit status check, not a replacement for ordinary authenticated reads.
  Future<dynamic> readExactSession(
    String path, {
    void Function(Map<String, String> headers)? onHeaders,
    bool fresh = false,
  }) async {
    final epoch = _credentialEpoch;
    if (!hasSession) return null;
    final result = await _send(
      'GET',
      path,
      expectedStatus: 200,
      retrying: true,
      exactSession: true,
      onHeaders: onHeaders,
      freshRead: fresh,
    );
    return hasSession && epoch == _credentialEpoch ? result : null;
  }

  /// [idempotencyKey] is sent as `Idempotency-Key`.
  ///
  /// The server scopes an entry to `{actor, route, key}` and fingerprints the body, so the same key with
  /// the same body replays the original response instead of executing again, and the same key with a
  /// *different* body is refused with 409 rather than quietly doing something else. That is what makes the
  /// outbox's retry safe: the ambiguous case — the request arrived and the response was lost — is exactly
  /// the case a retry has to handle, and without server-side dedupe it would double-post.
  ///
  /// Keys must be 8–128 characters of `[A-Za-z0-9-_:.]`; the server answers 400 otherwise.
  Future<dynamic> post(
    String path, {
    Object? body,
    bool anonymous = false,
    Map<String, Object?>? query,
    String? idempotencyKey,
    PostResponseObservation? observation,
  }) => _send(
    'POST',
    _withQuery(path, query),
    body: body,
    anonymous: anonymous,
    idempotencyKey: idempotencyKey,
    observation: observation,
  );

  /// A destructive action requiring its exact native receipt, without auth refresh or replay.
  Future<dynamic> postExactSession(
    String path, {
    required int expectedStatus,
    Object? body,
    String? idempotencyKey,
    PostResponseObservation? observation,
    void Function(Map<String, String> headers)? onHeaders,
    int? maxResponseBytes,
    void Function(Map<String, String> headers)? onErrorHeaders,
  }) async {
    final epoch = _credentialEpoch;
    if (!hasSession) return null;
    final result = await _send(
      'POST',
      path,
      body: body,
      idempotencyKey: idempotencyKey,
      observation: observation,
      expectedStatus: expectedStatus,
      retrying: true,
      exactSession: true,
      onHeaders: onHeaders,
      maxResponseBytes: maxResponseBytes,
      onErrorHeaders: onErrorHeaders,
    );
    return hasSession && epoch == _credentialEpoch ? result : null;
  }

  /// One authenticated HTTP 200 PATCH with no redirect or auth refresh/replay.
  Future<dynamic> patchExactSession(
    String path, {
    required Object body,
    void Function(Map<String, String> headers)? onHeaders,
  }) async {
    final epoch = _credentialEpoch;
    if (!hasSession) return null;
    final result = await _send(
      'PATCH',
      path,
      body: body,
      expectedStatus: 200,
      retrying: true,
      exactSession: true,
      onHeaders: onHeaders,
    );
    return hasSession && epoch == _credentialEpoch ? result : null;
  }

  /// One authenticated HTTP 200 PUT without redirect or credential refresh/replay.
  Future<dynamic> putExactSession(
    String path, {
    Object? body,
    void Function(Map<String, String> headers)? onHeaders,
  }) async {
    final epoch = _credentialEpoch;
    if (!hasSession) return null;
    final result = await _send(
      'PUT',
      path,
      body: body,
      expectedStatus: 200,
      retrying: true,
      exactSession: true,
      onHeaders: onHeaders,
    );
    return hasSession && epoch == _credentialEpoch ? result : null;
  }

  /// One authenticated HTTP 204 PUT, no redirect or credential replay.
  Future<bool> putExactSessionNoContent(
    String path, {
    required Object body,
  }) async {
    final epoch = _credentialEpoch;
    if (!hasSession) return false;
    await _send(
      'PUT',
      path,
      body: body,
      expectedStatus: 204,
      retrying: true,
      exactSession: true,
      requireEmptySuccess: true,
    );
    return hasSession && epoch == _credentialEpoch;
  }

  /// One authenticated HTTP 200 DELETE returning a current-session JSON view.
  Future<dynamic> deleteExactSessionJson(
    String path, {
    void Function(Map<String, String> headers)? onHeaders,
  }) async {
    final epoch = _credentialEpoch;
    if (!hasSession) return null;
    final result = await _send(
      'DELETE',
      path,
      expectedStatus: 200,
      retrying: true,
      exactSession: true,
      onHeaders: onHeaders,
    );
    return hasSession && epoch == _credentialEpoch ? result : null;
  }

  /// One authenticated POST requiring an exact empty 204 response.
  Future<bool> postExactSessionNoContent(String path, {Object? body}) async {
    final epoch = _credentialEpoch;
    if (!hasSession) return false;
    await _send(
      'POST',
      path,
      body: body,
      expectedStatus: 204,
      retrying: true,
      exactSession: true,
      requireEmptySuccess: true,
    );
    return hasSession && epoch == _credentialEpoch;
  }

  /// One private DELETE with an exact no-content receipt, without redirect or auth replay.
  Future<bool> deleteExactSessionNoContent(
    String path, {
    Map<String, Object?>? query,
    bool requireEmptyBody = false,
  }) async {
    final epoch = _credentialEpoch;
    if (!hasSession) return false;
    await _send(
      'DELETE',
      _withQuery(path, query),
      expectedStatus: 204,
      retrying: true,
      exactSession: true,
      requireEmptySuccess: requireEmptyBody,
    );
    return hasSession && epoch == _credentialEpoch;
  }

  Future<dynamic> patch(String path, {Object? body}) =>
      _send('PATCH', path, body: body);

  Future<dynamic> put(String path, {Object? body}) =>
      _send('PUT', path, body: body);

  /// [body] is for the few deletes that carry one — a required reason, or moderator text that must not travel in
  /// a query string (and so in access logs), e.g. `DELETE /communities/{id}/posts/{postId}`.
  /// If [expectedStatus] is specified, only that status from this endpoint confirms the mutation.
  Future<dynamic> delete(
    String path, {
    Map<String, Object?>? query,
    Object? body,
    int? expectedStatus,
  }) => _send(
    'DELETE',
    _withQuery(path, query),
    body: body,
    expectedStatus: expectedStatus,
  );

  /// One cheap anonymous request whose only purpose is to update [onReachabilityChanged].
  ///
  /// Used when the device reports a network interface again: the interface says a route *may* exist, and
  /// only a request that reaches the API can say whether Nexora answers. `/meta/status` is anonymous and
  /// uncached, so it neither needs a session nor spends a refresh.
  Future<bool> probe() async {
    try {
      await _send('GET', '/api/v1/meta/status', anonymous: true);
      return true;
    } on ApiException catch (error) {
      // Any HTTP answer at all — even a 5xx — proves the route; only a transport failure does not.
      return !error.isNetwork;
    }
  }

  /// Appends a query string, omitting null values.
  ///
  /// Null-omitting rather than null-sending, because `?before=null` is a string the server would have
  /// to parse and reject. A cursor that is absent means "the first page"; a cursor that is the literal
  /// text "null" means a 400 on the very first request of every list in the app.
  static String _withQuery(String path, Map<String, Object?>? query) {
    if (query == null || query.isEmpty) return path;
    final pairs = <String>[];
    query.forEach((key, value) {
      if (value == null) return;
      if (value is Iterable) {
        for (final item in value) {
          if (item != null) {
            pairs.add('$key=${Uri.encodeQueryComponent('$item')}');
          }
        }
        return;
      }
      pairs.add('$key=${Uri.encodeQueryComponent('$value')}');
    });
    if (pairs.isEmpty) return path;
    return '$path${path.contains('?') ? '&' : '?'}${pairs.join('&')}';
  }

  // ------------------------------------------------------------------ uploads

  /// Uploads raw bytes to a signed storage URL issued by `POST /api/v1/media/tickets`.
  ///
  /// Deliberately **not** routed through [_send]: this does not go to the API at all, it goes straight
  /// to object storage (brief §11 — never proxy large uploads through the application server). So it
  /// carries no bearer token, gets no refresh-on-401 (a 401 here means the signature expired, which a
  /// new ticket fixes and a new access token does not), and uses the method and headers the ticket
  /// named rather than any of this client's own.
  ///
  /// The signature is pinned to the byte length and content type, so sending anything other than
  /// exactly the bytes the ticket was issued for is refused by storage. That is the property the media
  /// design rests on, which is why the ticket's own [headers] are passed through untouched.
  Future<void> uploadToSignedUrl({
    required String url,
    required String method,
    required Map<String, String> headers,
    required Uint8List bytes,
    Duration timeout = const Duration(minutes: 5),
    void Function(int sent, int total)? onProgress,
  }) async {
    final request = http.Request(method.toUpperCase(), Uri.parse(url))
      ..headers.addAll(headers)
      ..bodyBytes = bytes;

    late http.StreamedResponse response;
    try {
      // Progress is reported as a single completion step rather than streamed. `http` cannot report
      // upload progress without replacing the request body with a chunked stream, and chunking breaks
      // a signature pinned to Content-Length. Honest coarse progress beats a smooth fake one.
      onProgress?.call(0, bytes.length);
      response = await _http.send(request).timeout(timeout);
      await response.stream.drain<void>();
      onProgress?.call(bytes.length, bytes.length);
    } on TimeoutException {
      _setReachable(false);
      throw ApiException.network();
    } catch (_) {
      _setReachable(false);
      throw ApiException.network();
    }

    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw ApiException(
        status: response.statusCode,
        code: 'UPLOAD_REJECTED',
        message: 'Storage rejected the upload. Start the upload again.',
      );
    }
    _setReachable(true);
  }

  /// [uploadToSignedUrl] for a body that should not sit in memory — a video read from disk.
  ///
  /// `contentLength` is set on the streamed request, so it goes out with a `Content-Length` header rather
  /// than chunked, which is what the signature is pinned to. That also makes byte-level progress honest:
  /// each chunk is counted as it is handed to the socket.
  Future<void> uploadStreamToSignedUrl({
    required String url,
    required String method,
    required Map<String, String> headers,
    required Stream<List<int>> body,
    required int length,
    Duration timeout = const Duration(minutes: 30),
    void Function(int sent, int total)? onProgress,
  }) async {
    final request = http.StreamedRequest(method.toUpperCase(), Uri.parse(url))
      ..headers.addAll(headers)
      ..contentLength = length;

    var sent = 0;
    onProgress?.call(0, length);
    final piping = body.listen(
      (chunk) {
        request.sink.add(chunk);
        sent += chunk.length;
        onProgress?.call(sent, length);
      },
      onError: request.sink.addError,
      onDone: request.sink.close,
      cancelOnError: true,
    );

    late http.StreamedResponse response;
    try {
      response = await _http.send(request).timeout(timeout);
      await response.stream.drain<void>();
    } on TimeoutException {
      await piping.cancel();
      _setReachable(false);
      throw ApiException.network();
    } catch (_) {
      await piping.cancel();
      _setReachable(false);
      throw ApiException.network();
    }

    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw ApiException(
        status: response.statusCode,
        code: 'UPLOAD_REJECTED',
        message: 'Storage rejected the upload. Start the upload again.',
      );
    }
    _setReachable(true);
  }

  /// One explicit document PUT with the native ticket's exact headers and
  /// bounded selected stream. No bearer token, redirect, retry or fallback.
  Future<void> putDocumentStream({
    required Uri uri,
    required Map<String, String> headers,
    required Stream<List<int>> body,
    required int length,
    required bool Function() current,
    required Future<void> retired,
  }) async {
    final normalized = <String, String>{
      for (final entry in headers.entries) entry.key.toLowerCase(): entry.value,
    };
    if (!current() ||
        length <= 0 ||
        length > 25 * 1024 * 1024 ||
        headers.length != 2 ||
        normalized.length != 2 ||
        normalized['content-length'] != '$length' ||
        !const {
          'application/pdf',
          'text/plain',
          'text/csv',
        }.contains(normalized['content-type'])) {
      throw ApiException.network();
    }
    final abort = Completer<void>();
    unawaited(
      retired.then((_) {
        if (!abort.isCompleted) abort.complete();
      }),
    );
    final timer = Timer(const Duration(minutes: 5), () {
      if (!abort.isCompleted) abort.complete();
    });
    var sent = 0;
    var complete = false;
    Stream<List<int>> checked() async* {
      final chunks = StreamIterator(body);
      try {
        while (await Future.any<bool>([
          chunks.moveNext(),
          abort.future.then((_) => false),
        ])) {
          final chunk = chunks.current;
          if (!current() ||
              abort.isCompleted ||
              chunk.isEmpty ||
              chunk.length > length - sent) {
            throw ApiException.network();
          }
          sent += chunk.length;
          yield chunk;
        }
        if (!current() || abort.isCompleted || sent != length) {
          throw ApiException.network();
        }
        complete = true;
      } finally {
        if (!complete) {
          unawaited(chunks.cancel().catchError((Object _) {}));
        }
      }
    }

    final request = _DocumentPutRequest(uri, checked(), abort.future)
      ..followRedirects = false
      ..headers.addAll(headers)
      ..contentLength = length;
    Future<void> transfer() async {
      final response = await _http.send(request);
      if (abort.isCompleted) {
        // A mock or transport that cannot abort immediately might still
        // complete; cancel its response without adopting any receipt.
        await response.stream.listen((_) {}).cancel();
        throw ApiException.network();
      }
      await response.stream.drain<void>();
      if (!current() ||
          abort.isCompleted ||
          !complete ||
          response.statusCode < 200 ||
          response.statusCode >= 300) {
        throw ApiException.network();
      }
    }

    try {
      await Future.any<void>([
        transfer(),
        abort.future.then<void>((_) => throw ApiException.network()),
      ]);
    } catch (_) {
      if (!abort.isCompleted) abort.complete();
      throw ApiException.network();
    } finally {
      timer.cancel();
    }
  }

  // ------------------------------------------------------------------ signed reads

  /// Reads a small text body — a WebVTT caption track — from a signed URL the API handed out.
  ///
  /// Like the uploads, not routed through [_send]: the URL is absolute and carries its own `exp`/`sig`,
  /// the endpoint is anonymous by design (a `<track>` element or an HLS player cannot send a bearer token),
  /// and a 401/403 here means the signature expired — which re-fetching the asset view fixes and a token
  /// refresh does not. So no Authorization header is sent: a session token has no business travelling to
  /// a URL that may sit behind a CDN. Decoded as UTF-8, which is what the server serves tracks as.
  Future<String> fetchSignedText(
    String url, {
    Duration timeout = const Duration(seconds: 20),
  }) async {
    final Uri uri;
    try {
      uri = Uri.parse(url);
    } on FormatException {
      throw ApiException(
        status: 0,
        code: 'BAD_URL',
        message: 'That file link is not valid.',
      );
    }
    late http.Response response;
    try {
      response = await _http.get(uri, headers: _clientHeaders).timeout(timeout);
    } catch (_) {
      _setReachable(false);
      throw ApiException.network();
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw ApiException(
        status: response.statusCode,
        code: 'SIGNED_READ_FAILED',
        message: 'That file could not be loaded. Try again.',
      );
    }
    _setReachable(true);
    return utf8.decode(response.bodyBytes, allowMalformed: true);
  }

  // ------------------------------------------------------------------ internals

  Future<dynamic> _send(
    String method,
    String path, {
    Object? body,
    bool anonymous = false,
    bool retrying = false,
    bool exactSession = false,
    String? idempotencyKey,
    int? expectedStatus,
    int? maxResponseBytes,
    void Function(Map<String, String> headers)? onErrorHeaders,
    void Function(Map<String, String> headers)? onHeaders,
    PostResponseObservation? observation,
    bool requireEmptySuccess = false,
    bool freshRead = false,
  }) async {
    final uri = Uri.parse('${Environment.apiBaseUrl}$path');
    final observedEpoch = observation == null ? null : _credentialEpoch;
    final generation = _sessionGeneration;
    final access = _tokens?.accessToken;
    bool retired() => !anonymous && generation != _sessionGeneration;
    final headers = <String, String>{..._clientHeaders};
    if (freshRead) {
      headers['Cache-Control'] = 'no-cache, no-store, max-age=0';
      headers['Pragma'] = 'no-cache';
    }
    if (body != null) headers['Content-Type'] = 'application/json';
    if (!anonymous && _tokens != null) {
      headers['Authorization'] = 'Bearer ${_tokens!.accessToken}';
    }
    if (idempotencyKey != null && idempotencyKey.isNotEmpty) {
      headers['Idempotency-Key'] = idempotencyKey;
    }

    late http.Response response;
    try {
      final request = http.Request(method, uri)..headers.addAll(headers);
      if (expectedStatus != null) request.followRedirects = false;
      if (body != null) request.body = jsonEncode(body);
      final streamed = await _http
          .send(request)
          .timeout(const Duration(seconds: 20));
      response = maxResponseBytes == null
          ? await http.Response.fromStream(streamed)
          : await _readExactResponse(streamed, maxResponseBytes);
    } on _ExactResponseTooLarge {
      if (retired()) throw _retiredSessionError();
      _setReachable(true);
      throw ApiException(
        status: 0,
        code: 'UNCONFIRMED',
        message: 'Request outcome could not be confirmed.',
      );
    } on TimeoutException {
      if (retired()) throw _retiredSessionError();
      _setReachable(false);
      throw ApiException.network();
    } catch (_) {
      if (retired()) throw _retiredSessionError();
      // Any transport-level failure (DNS, connection refused, TLS) is a network error, not a
      // rejected session — cookies/tokens are left alone so a blip does not sign the user out.
      _setReachable(false);
      throw ApiException.network();
    }

    // Never give an ordinary caller private data from, or replay a mutation
    // belonging to, a retired session. Exact receipt callers use their own
    // credential-epoch fence and already treat a null response as unconfirmed.
    if (retired()) {
      if (exactSession) return null;
      throw _retiredSessionError();
    }
    _setReachable(true);
    if (response.statusCode >= 400) onErrorHeaders?.call(response.headers);

    if (response.statusCode == 426) {
      // The server will refuse every request from this build until it is updated. Announce once and
      // still throw, so the caller's own error handling does not hang waiting for a result.
      onUpdateRequired?.call();
      throw _errorFrom(response);
    }

    if (response.statusCode == 401 && !anonymous && !retrying) {
      // Access token expired mid-session, which is expected rather than exceptional. Try one refresh.
      //
      // The same idempotency key is carried into the replay deliberately. A refreshed token does not make
      // this a different operation, and sending a fresh key would defeat the dedupe in the one case where
      // the original request may already have been executed.
      // A different request might already have rotated this session's token
      // while this 401 was in flight. Only reuse refreshed credentials within
      // the original session, never credentials adopted by a different user.
      final refreshed =
          access != _tokens?.accessToken || await _refresh(generation);
      if (refreshed && !retired()) {
        return _send(
          method,
          path,
          body: body,
          anonymous: anonymous,
          retrying: true,
          idempotencyKey: idempotencyKey,
          expectedStatus: expectedStatus,
          maxResponseBytes: maxResponseBytes,
          onErrorHeaders: onErrorHeaders,
          onHeaders: onHeaders,
          observation: observation,
        );
      }
    }

    if (retired() && hasSession) throw _retiredSessionError();
    if (response.statusCode >= 200 && response.statusCode < 300) {
      if (expectedStatus != null && response.statusCode != expectedStatus) {
        throw ApiException(
          status: response.statusCode,
          code: 'UNCONFIRMED',
          message: 'Request outcome could not be confirmed.',
        );
      }
      if (requireEmptySuccess &&
          (response.bodyBytes.isNotEmpty ||
              response.headers.containsKey('content-range') ||
              (response.headers['content-length'] != null &&
                  response.headers['content-length'] != '0'))) {
        throw ApiException(
          status: response.statusCode,
          code: 'UNCONFIRMED',
          message: 'Request outcome could not be confirmed.',
        );
      }
      onHeaders?.call(response.headers);
      if (response.statusCode == 204 || response.body.isEmpty) return null;
      final body = jsonDecode(utf8.decode(response.bodyBytes));
      if (observation != null) {
        observation._status = response.statusCode;
        observation._contentType = response.headers['content-type'];
        observation._credentialEpoch = observedEpoch;
      }
      return body;
    }

    throw _errorFrom(response);
  }

  // Limit retention before JSON decoding. Leaving the stream early cancels
  // this response subscription; there is no second request.
  static Future<http.Response> _readExactResponse(
    http.StreamedResponse response,
    int maxBytes,
  ) async {
    final buffer = BytesBuilder(copy: false);
    final chunks = StreamIterator(response.stream);
    final reading = Stopwatch()..start();
    try {
      while (true) {
        final remaining = const Duration(seconds: 20) - reading.elapsed;
        if (remaining <= Duration.zero) {
          throw TimeoutException('Exact response timed out');
        }
        if (!await chunks.moveNext().timeout(remaining)) break;
        final chunk = chunks.current;
        if (chunk.length > maxBytes - buffer.length) {
          throw const _ExactResponseTooLarge();
        }
        buffer.add(chunk);
      }
    } finally {
      // Cancel the individual read, without closing the shared client or replaying a POST.
      unawaited(chunks.cancel().catchError((Object _) {}));
    }
    return http.Response.bytes(
      buffer.takeBytes(),
      response.statusCode,
      headers: response.headers,
      request: response.request,
      isRedirect: response.isRedirect,
      persistentConnection: response.persistentConnection,
      reasonPhrase: response.reasonPhrase,
    );
  }

  void _setReachable(bool value) {
    if (_reachable == value) return;
    _reachable = value;
    onReachabilityChanged?.call(value);
  }

  ApiException _errorFrom(http.Response response) {
    String code = 'UNKNOWN';
    String message = 'Request failed with status ${response.statusCode}.';
    String? requestId;
    Object? details;
    try {
      final decoded = jsonDecode(utf8.decode(response.bodyBytes));
      if (decoded is Map && decoded['error'] is Map) {
        final error = decoded['error'] as Map;
        code = (error['code'] as String?) ?? code;
        message = (error['message'] as String?) ?? message;
        requestId = error['requestId'] as String?;
        details = error['details'];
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
      details: details,
    );
  }

  static ApiException _retiredSessionError() => ApiException(
    status: 409,
    code: 'SESSION_SCOPE_RETIRED',
    message:
        'The signed-in session changed. Try again from the current account.',
  );

  /// Refresh, guarded against concurrency within one session. An abandoned
  /// refresh must neither block a new account nor clear its in-flight refresh.
  Future<bool> _refresh(int generation) {
    if (generation != _sessionGeneration) return Future.value(false);
    final existing = _refreshInFlight;
    if (existing != null && _refreshGeneration == generation) return existing;
    _refreshGeneration = generation;
    final attempt = _doRefresh(generation);
    _refreshInFlight = attempt;
    return attempt.whenComplete(() {
      if (identical(_refreshInFlight, attempt)) _refreshInFlight = null;
    });
  }

  Future<bool> _doRefresh(int generation) async {
    final refreshToken = _tokens?.refreshToken;
    if (refreshToken == null || generation != _sessionGeneration) return false;

    try {
      final uri = Uri.parse('${Environment.apiBaseUrl}/api/v1/auth/refresh');
      final response = await _http
          .post(
            uri,
            headers: {'Content-Type': 'application/json', ..._clientHeaders},
            body: jsonEncode({'refreshToken': refreshToken}),
          )
          .timeout(const Duration(seconds: 20));

      if (generation != _sessionGeneration) return false;
      if (response.statusCode < 200 || response.statusCode >= 300) {
        // The refresh token is spent, expired, or its family was revoked. Dropping the session is the
        // honest response — there is nothing left to authenticate with.
        await clear();
        if (_sessionGeneration == generation + 1) onAuthLost?.call();
        return false;
      }

      final decoded =
          jsonDecode(utf8.decode(response.bodyBytes)) as Map<String, dynamic>;
      final access = decoded['accessToken'] as String?;
      final refresh = decoded['refreshToken'] as String?;
      if (access == null ||
          access.isEmpty ||
          refresh == null ||
          refresh.isEmpty) {
        return false;
      }
      await _replaceTokens(
        TokenPair(accessToken: access, refreshToken: refresh),
      );
      return generation == _sessionGeneration;
    } on TimeoutException {
      // A network failure is not a revoked session. Leave the tokens in place.
      return false;
    } catch (_) {
      return false;
    }
  }

  void dispose() {
    _http.close();
    unawaited(_credentialEpochChanges.close());
  }
}

/// Directly stream the selected body with transport backpressure instead of
/// accumulating it in an unbounded StreamedRequest sink.
final class _DocumentPutRequest extends http.BaseRequest with http.Abortable {
  _DocumentPutRequest(Uri uri, this.body, this.abortTrigger)
    : super('PUT', uri);
  final Stream<List<int>> body;
  @override
  final Future<void> abortTrigger;
  @override
  http.ByteStream finalize() {
    super.finalize();
    return http.ByteStream(body);
  }
}
