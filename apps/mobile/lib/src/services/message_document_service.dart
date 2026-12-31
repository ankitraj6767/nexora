import '../config/environment.dart';
import '../core/api_client.dart';
import '../models/document_original.dart';
import '../models/media.dart';
import '../models/message.dart';

/// Local bound is fixed even when a server permits larger documents.
const maxNativeDocumentBytes = 25 * 1024 * 1024;

class DocumentLimits {
  const DocumentLimits(this.types, this.maxBytes);
  final Set<String> types;
  final int maxBytes;

  static DocumentLimits? parse(Object? raw) {
    if (raw is! Map<String, dynamic> ||
        raw['attachments'] is! Map<String, dynamic>) {
      return null;
    }
    final config = raw['attachments'] as Map<String, dynamic>;
    final types = config['allowedDocumentTypes'];
    final size = config['maxDocumentBytes'];
    if (size is! int ||
        size <= 0 ||
        size > 9007199254740991 ||
        types is! List ||
        types.isEmpty ||
        types.length > 64) {
      return null;
    }
    final seen = <String>{};
    final mime = RegExp(
      r'^[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*$',
    );
    for (final t in types) {
      if (t is! String ||
          t.length > 128 ||
          !mime.hasMatch(t) ||
          t.startsWith('image/') ||
          t.startsWith('video/') ||
          t.startsWith('audio/') ||
          !seen.add(t)) {
        return null;
      }
    }
    final allowed = seen.intersection(documentMimes);
    return allowed.isEmpty
        ? null
        : DocumentLimits(
            allowed,
            size < maxNativeDocumentBytes ? size : maxNativeDocumentBytes,
          );
  }

  bool permits(String mime, int bytes) =>
      types.contains(mime) && bytes > 0 && bytes <= maxBytes;
}

class DocumentSelection {
  const DocumentSelection({
    required this.name,
    required this.byteSize,
    required this.bytes,
  });
  final String name;
  final int byteSize;
  final Stream<List<int>> bytes;

  String? get mime => switch (name.split('.').last.toLowerCase()) {
    'pdf' => name.contains('.') ? 'application/pdf' : null,
    'txt' => name.contains('.') ? 'text/plain' : null,
    'csv' => name.contains('.') ? 'text/csv' : null,
    _ => null,
  };

  bool allowed(DocumentLimits limits) =>
      mime != null &&
      limits.permits(mime!, byteSize) &&
      name.isNotEmpty &&
      name.length <= 255 &&
      !name.contains(RegExp(r'[\/\\\x00-\x1f\x7f]'));
}

class DocumentAttempt {
  const DocumentAttempt({
    required this.key,
    required this.mime,
    required this.byteSize,
    required this.assetId,
  });
  final String key;
  final String mime;
  final int byteSize;
  final String assetId;
}

class DocumentTicket {
  const DocumentTicket({
    required this.assetId,
    required this.uri,
    required this.headers,
    required this.expires,
  });
  final String assetId;
  final Uri uri;
  final Map<String, String> headers;
  final DateTime expires;

  static DocumentTicket? parse(
    Object? raw,
    DocumentSelection selection,
    DateTime now,
  ) {
    if (raw is! Map<String, dynamic> ||
        raw['assetId'] is! String ||
        !documentUuid.hasMatch(raw['assetId'] as String) ||
        raw['ticketId'] is! String ||
        !documentUuid.hasMatch(raw['ticketId'] as String) ||
        raw['method'] != 'PUT' ||
        raw['url'] is! String ||
        raw['headers'] is! Map<String, dynamic>) {
      return null;
    }
    final uri = documentSafeUri(
      raw['url'] as String,
      apiBaseUrl: Environment.apiBaseUrl,
    );
    final expires = _instant(raw['expiresAt']);
    final headers = <String, String>{};
    final normalized = <String>{};
    for (final entry in (raw['headers'] as Map<String, dynamic>).entries) {
      final key = entry.key.toLowerCase();
      final value = entry.value;
      // Both actual storage implementations return exactly these two headers.
      // Never forward unexpected credentials or reinterpret a duplicate name.
      if (!normalized.add(key) ||
          value is! String ||
          (key == 'content-type' && value != selection.mime) ||
          (key == 'content-length' && value != '${selection.byteSize}') ||
          !const {'content-type', 'content-length'}.contains(key)) {
        return null;
      }
      headers[entry.key] = value;
    }
    if (uri == null ||
        expires == null ||
        !expires.isAfter(now) ||
        normalized.length != 2) {
      return null;
    }
    return DocumentTicket(
      assetId: raw['assetId'] as String,
      uri: uri,
      headers: Map.unmodifiable(headers),
      expires: expires,
    );
  }
}

DateTime? _instant(Object? value) {
  if (value is! String ||
      !RegExp(
        r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$',
      ).hasMatch(value)) {
    return null;
  }
  final time = DateTime.tryParse(value);
  return time != null &&
          time.toIso8601String().substring(0, 19) == value.substring(0, 19)
      ? time
      : null;
}

String? exactDocumentStatus(Object? raw, DocumentAttempt attempt) {
  if (raw is! Map<String, dynamic> ||
      raw['id'] != attempt.assetId ||
      raw['kind'] != 'DOCUMENT' ||
      raw['contentType'] != attempt.mime ||
      !const {
        'PENDING',
        'UPLOADED',
        'PROCESSING',
        'READY',
        'FAILED',
        'REJECTED',
      }.contains(raw['status'])) {
    return null;
  }
  final status = raw['status'] as String;
  if (status == 'READY') {
    final asset = MediaAsset.fromJson({
      'id': raw['id'],
      'kind': raw['kind'],
      'status': status,
      'contentType': raw['contentType'],
      'renditions': raw['renditions'],
    });
    if (documentOriginalUri(
              asset,
              now: DateTime.now(),
              apiBaseUrl: Environment.apiBaseUrl,
            ) ==
            null ||
        asset.renditions.single.byteSize != attempt.byteSize) {
      return null;
    }
  }
  return status;
}

Message? exactDocumentMessage(
  Object? raw,
  String owner,
  String conversation,
  DocumentAttempt attempt,
) {
  if (raw is! Map<String, dynamic> ||
      raw['id'] is! String ||
      !documentUuid.hasMatch(raw['id'] as String) ||
      raw['senderId'] != owner ||
      raw['conversationId'] != conversation ||
      raw['clientId'] != attempt.key ||
      raw['kind'] != 'DOCUMENT' ||
      (raw['body'] != null && raw['body'] != '') ||
      raw['replyToMessageId'] != null ||
      raw['editedFlag'] != false ||
      raw['deletedForEveryone'] != false ||
      raw['pendingReview'] != false ||
      raw['fromBlockedAccount'] != false ||
      _instant(raw['sentAt']) == null) {
    return null;
  }
  for (final field in ['media', 'attachments']) {
    final items = raw[field];
    if (items is! List ||
        items.length != 1 ||
        exactDocumentStatus(items.single, attempt) != 'READY') {
      return null;
    }
  }
  return Message.fromJson(raw);
}

/// Dedicated current-route document protocol. It does not use Outbox or
/// OutgoingMedia and cannot replay an attempted message.
class MessageDocumentService {
  MessageDocumentService({
    required this.api,
    required this.owner,
    required this.conversation,
    required this.current,
  });
  final NexoraApiClient api;
  final String owner;
  final String conversation;
  final bool Function() current;
  String get _thread =>
      '/api/v1/conversations/${Uri.encodeComponent(conversation)}';

  static bool _whole(Map<String, String> headers) =>
      headers['content-type']?.contains(',') == false &&
      headers['content-type']?.split(';').first.trim().toLowerCase() ==
          'application/json' &&
      !headers.containsKey('content-range') &&
      !headers.containsKey('x-next-cursor');

  void check() {
    if (!current() ||
        !documentUuid.hasMatch(conversation) ||
        !documentUuid.hasMatch(owner)) {
      throw StateError('Document operation retired');
    }
  }

  Future<Object?> _get(String path) async {
    check();
    var whole = false;
    final raw = await api.readExactSession(
      path,
      fresh: true,
      onHeaders: (h) => whole = _whole(h),
    );
    check();
    if (!whole) throw const FormatException('Document receipt unavailable');
    return raw;
  }

  Future<Object?> _post(String path, int status, {Object? body}) async {
    check();
    var whole = false;
    final raw = await api.postExactSession(
      path,
      expectedStatus: status,
      body: body,
      onHeaders: (h) => whole = _whole(h),
    );
    check();
    if (!whole) throw const FormatException('Document receipt unavailable');
    return raw;
  }

  Future<void> conversationCheck({required bool write}) async {
    final raw = await _get(_thread);
    if (raw is! Map<String, dynamic> ||
        raw['id'] != conversation ||
        !const {'DIRECT', 'GROUP'}.contains(raw['type']) ||
        !const {'MEMBER', 'ADMIN'}.contains(raw['ownRole']) ||
        raw['readOnly'] is! bool) {
      throw const FormatException('Conversation unavailable');
    }
    final request = raw['request'];
    if (request != null &&
        (request is! Map<String, dynamic> ||
            request['requestId'] is! String ||
            !documentUuid.hasMatch(request['requestId'] as String) ||
            request['incoming'] is! bool ||
            !const {'PENDING', 'ACCEPTED'}.contains(request['state']) ||
            (request['state'] == 'PENDING' && request['incoming'] == true))) {
      throw const FormatException('Conversation unavailable');
    }
    if (write && raw['readOnly'] == true) {
      throw const FormatException('Conversation unavailable');
    }
  }

  Future<DocumentLimits> limits() async {
    await conversationCheck(write: true);
    final result = DocumentLimits.parse(await _get('/api/v1/meta/config'));
    if (result == null) {
      throw const FormatException('Document selection unavailable');
    }
    return result;
  }

  Future<DocumentTicket> ticket(DocumentSelection selection) async {
    await conversationCheck(write: true);
    final raw = await _post(
      '/api/v1/media/tickets',
      201,
      body: {'contentType': selection.mime, 'byteSize': selection.byteSize},
    );
    final ticket = DocumentTicket.parse(raw, selection, DateTime.now());
    if (ticket == null) {
      throw const FormatException('Document ticket unavailable');
    }
    return ticket;
  }

  Future<void> upload(
    DocumentTicket ticket,
    DocumentSelection selection,
    Future<void> retired,
  ) async {
    await conversationCheck(write: true);
    check();
    if (!ticket.expires.isAfter(DateTime.now())) {
      throw const FormatException('Expired ticket');
    }
    await api.putDocumentStream(
      uri: ticket.uri,
      headers: ticket.headers,
      body: selection.bytes,
      length: selection.byteSize,
      current: () => current() && ticket.expires.isAfter(DateTime.now()),
      retired: retired,
    );
    check();
  }

  String _asset(DocumentAttempt attempt) =>
      '/api/v1/media/${Uri.encodeComponent(attempt.assetId)}';

  Future<String> status(DocumentAttempt attempt) async {
    await conversationCheck(write: false);
    final status = exactDocumentStatus(await _get(_asset(attempt)), attempt);
    if (status == null) {
      throw const FormatException('Document status unavailable');
    }
    return status;
  }

  Future<String> complete(DocumentAttempt attempt) async {
    await conversationCheck(write: true);
    final result = exactDocumentStatus(
      await _post('${_asset(attempt)}/complete', 200),
      attempt,
    );
    if (result == null) {
      throw const FormatException('Document status unavailable');
    }
    return result;
  }

  Future<Message> send(
    DocumentAttempt attempt, {
    required void Function() onDispatch,
  }) async {
    final config = await limits();
    if (!config.permits(attempt.mime, attempt.byteSize) ||
        await status(attempt) != 'READY') {
      throw const FormatException('Document not ready');
    }
    await conversationCheck(write: true);
    check();
    onDispatch();
    final raw = await _post(
      '$_thread/messages',
      201,
      body: {
        'mediaAssetIds': [attempt.assetId],
        'clientId': attempt.key,
      },
    );
    if (raw is! Map<String, dynamic> ||
        raw['delivered'] is! bool ||
        (raw['requestId'] != null &&
            (raw['requestId'] is! String ||
                !documentUuid.hasMatch(raw['requestId'] as String)))) {
      throw const FormatException('Document send unconfirmed');
    }
    final message = exactDocumentMessage(
      raw['message'],
      owner,
      conversation,
      attempt,
    );
    if (message == null) {
      throw const FormatException('Document send unconfirmed');
    }
    return message;
  }

  Future<Message?> review(DocumentAttempt attempt) async {
    await conversationCheck(write: false);
    final raw = await _get('$_thread/messages?limit=50');
    if (raw is! List || raw.length > 50) {
      throw const FormatException('Document review unavailable');
    }
    final matches = raw
        .where(
          (row) =>
              row is Map<String, dynamic> && row['clientId'] == attempt.key,
        )
        .toList();
    return matches.length == 1
        ? exactDocumentMessage(matches.single, owner, conversation, attempt)
        : null;
  }
}
