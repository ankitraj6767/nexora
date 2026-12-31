import 'media.dart';

const documentMimes = {'application/pdf', 'text/plain', 'text/csv'};
final documentUuid = RegExp(
  r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
);
bool _loopback(String host) =>
    const {'localhost', '127.0.0.1', '::1'}.contains(host);

Uri? documentOriginalUri(
  MediaAsset asset, {
  required DateTime now,
  required String apiBaseUrl,
}) {
  if (!documentUuid.hasMatch(asset.id) ||
      asset.kind != 'DOCUMENT' ||
      !asset.isReady ||
      !documentMimes.contains(asset.contentType) ||
      asset.renditions.length != 1) {
    return null;
  }
  final rendition = asset.renditions.single;
  final bytes = rendition.byteSize;
  if (rendition.variant != 'ORIGINAL' ||
      rendition.contentType != asset.contentType ||
      bytes == null ||
      bytes <= 0 ||
      bytes > 9007199254740991 ||
      rendition.expiresAt?.isAfter(now) != true) {
    return null;
  }
  return documentSafeUri(rendition.url, apiBaseUrl: apiBaseUrl);
}

Uri? documentSafeUri(String raw, {required String apiBaseUrl}) {
  if (raw.isEmpty ||
      raw.length > 8192 ||
      raw.contains(RegExp(r'[\s\x00-\x1F\x7F\\]'))) {
    return null;
  }
  final uri = Uri.tryParse(raw);
  if (uri == null ||
      !uri.hasAuthority ||
      uri.host.isEmpty ||
      uri.userInfo.isNotEmpty ||
      uri.authority.contains('@') ||
      uri.hasFragment ||
      uri.toString() != raw) {
    return null;
  }
  if (uri.scheme == 'https') return uri;
  final api = Uri.tryParse(apiBaseUrl);
  if (uri.scheme == 'http' &&
      api?.scheme == 'http' &&
      _loopback(api!.host) &&
      _loopback(uri.host)) {
    return uri;
  }
  return null;
}
