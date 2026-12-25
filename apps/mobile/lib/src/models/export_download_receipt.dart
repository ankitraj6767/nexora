/// A short-lived capability for one particular, password-confirmed export part.
/// Never serialize this object or render the signed URL in a status list.
class ExportDownloadReceipt {
  const ExportDownloadReceipt._({
    required this.requestId,
    required this.uri,
    required this.rawUrl,
    required this.urlExpiresAt,
    required this.archiveExpiresAt,
    required this.part,
    required this.partCount,
  });

  final String requestId;
  final Uri uri;
  final String rawUrl;
  final DateTime urlExpiresAt;
  final DateTime archiveExpiresAt;
  final int part;
  final int partCount;

  bool isUsableAt(DateTime now) =>
      urlExpiresAt.isAfter(now) && archiveExpiresAt.isAfter(now);

  static final _uuid = RegExp(r'^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$');
  static final _utc = RegExp(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$');
  static final _sha = RegExp(r'^[0-9a-fA-F]{64}$');

  static DateTime? _instant(Object? value) {
    if (value is! String || _utc.firstMatch(value)?.end != value.length) return null;
    final parsed = DateTime.tryParse(value);
    if (parsed == null || !parsed.isUtc ||
        parsed.toIso8601String().substring(0, 19) != value.substring(0, 19)) {
      return null;
    }
    return parsed;
  }

  static bool _localHost(String host) {
    if (host == 'localhost' || host == '::1' || host == 'minio' ||
        host.endsWith('.localhost') || host.endsWith('.local')) {
      return true;
    }
    final pieces = host.split('.');
    if (pieces.length != 4) return false;
    final numbers = pieces.map(int.tryParse).toList();
    if (numbers.any((n) => n == null || n < 0 || n > 255)) return false;
    final a = numbers[0]!;
    final b = numbers[1]!;
    return a == 127 || a == 10 || (a == 192 && b == 168) || (a == 172 && b >= 16 && b <= 31);
  }

  static Uri? _url(String raw, {required bool allowLocalHttp}) {
    if (raw.isEmpty || raw.length > 8192 ||
        raw.contains(RegExp(r'[\s\x00-\x1F\x7F\\]'))) {
      return null;
    }
    final uri = Uri.tryParse(raw);
    if (uri == null || !uri.hasAuthority || uri.host.isEmpty ||
        uri.userInfo.isNotEmpty || uri.authority.contains('@') || uri.hasFragment ||
        uri.toString() != raw) {
      return null;
    }
    if (uri.scheme == 'https') return uri;
    if (uri.scheme == 'http' && allowLocalHttp && _localHost(uri.host)) return uri;
    return null;
  }

  static bool allowDevelopmentHttp(String apiBaseUrl) {
    final uri = Uri.tryParse(apiBaseUrl);
    return uri != null && uri.scheme == 'http' && _localHost(uri.host);
  }

  static ExportDownloadReceipt? parse(
    Object? json, {
    required String expectedRequestId,
    required int expectedPart,
    required int expectedPartCount,
    required DateTime now,
    required bool allowLocalHttp,
  }) {
    if (json is! Map<String, dynamic> || expectedRequestId.length != 36 ||
        !_uuid.hasMatch(expectedRequestId) || json['requestId'] != expectedRequestId) {
      return null;
    }
    final rawUrl = json['url'];
    final part = json['part'];
    final count = json['partCount'];
    final linkExpiry = _instant(json['urlExpiresAt']);
    final archiveExpiry = _instant(json['archiveExpiresAt']);
    final digest = json['manifestSha256'];
    final bytes = json['partBytes'];
    if (rawUrl is! String || part is! int || count is! int ||
        part != expectedPart || count != expectedPartCount ||
        count < 1 || count > 10000 || part < 1 || part > count ||
        linkExpiry == null || archiveExpiry == null ||
        !linkExpiry.isAfter(now) || !archiveExpiry.isAfter(now) ||
        (digest != null && (digest is! String || digest.length != 64 || !_sha.hasMatch(digest))) ||
        (bytes != null && (bytes is! int || bytes < 0 || bytes > 9007199254740991))) {
      return null;
    }
    final uri = _url(rawUrl, allowLocalHttp: allowLocalHttp);
    if (uri == null) return null;
    return ExportDownloadReceipt._(
      requestId: expectedRequestId, uri: uri, rawUrl: rawUrl,
      urlExpiresAt: linkExpiry, archiveExpiresAt: archiveExpiry,
      part: part, partCount: count,
    );
  }
}
