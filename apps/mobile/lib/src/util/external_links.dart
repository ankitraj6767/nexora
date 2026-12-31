import 'package:flutter/foundation.dart';
import 'package:url_launcher/url_launcher.dart';

import '../models/export_download_receipt.dart';

/// Hands a link that leaves the app — a page's call-to-action or contact detail, a profile's website — to the
/// platform: the browser for `http(s)`, the dialler for `tel`, the mail app for `mailto`.
///
/// **Only those four schemes, ever.** The values come from other people's profiles and pages. The server
/// validates them when they are saved, but this is the last place a `javascript:`, `intent:`, `file:` or a
/// custom app scheme could be turned into an action on this device, so anything else is refused here rather
/// than trusted to have been caught upstream. A web link must also have a host and carry no credentials, the
/// same rule `PageContactRules` applies (`https://bank.example@evil.example` is not a link to the bank).
///
/// Always [LaunchMode.externalApplication]: an in-app web view would draw somebody else's page inside our
/// chrome, where it could pass for part of the product.
class ExternalLinks {
  const ExternalLinks._();

  static const Set<String> allowedSchemes = {'http', 'https', 'tel', 'mailto'};

  /// Replaced in tests, which have no platform channel to open anything with.
  @visibleForTesting
  static Future<bool> Function(Uri uri) launcher = _platformLaunch;

  static Future<bool> _platformLaunch(Uri uri) =>
      launchUrl(uri, mode: LaunchMode.externalApplication);

  /// Whether [uri] may be opened at all.
  static bool isOpenable(Uri? uri) {
    if (uri == null) return false;
    final scheme = uri.scheme.toLowerCase();
    if (!allowedSchemes.contains(scheme)) return false;
    if (scheme == 'http' || scheme == 'https') {
      return uri.host.isNotEmpty &&
          uri.host.contains('.') &&
          uri.userInfo.isEmpty;
    }
    // tel: and mailto: carry their target in the path.
    return uri.path.trim().isNotEmpty;
  }

  /// [raw] as an openable web link, or null. For free text such as a profile's website field.
  static Uri? webLink(String? raw) {
    final trimmed = raw?.trim() ?? '';
    if (trimmed.isEmpty || trimmed.contains(RegExp(r'\s'))) return null;
    final uri = Uri.tryParse(trimmed);
    if (uri == null) return null;
    final scheme = uri.scheme.toLowerCase();
    if (scheme != 'http' && scheme != 'https') return null;
    return isOpenable(uri) ? uri : null;
  }

  /// Opens only an already validated, current export capability. This
  /// dedicated path permits the local development archive host without
  /// relaxing checks for arbitrary links from other users.
  static Future<bool> openExportArchive(ExportDownloadReceipt receipt) async {
    if (!receipt.isUsableAt(DateTime.now())) return false;
    try {
      return await launcher(receipt.uri);
    } catch (_) {
      return false;
    }
  }

  /// Explicit handoff of a document's already checked signed ORIGINAL.
  /// Never relax the generic profile/page link checks or accept a custom URI.
  static Future<bool> openMessageDocument(
    Uri uri, {
    required String apiBaseUrl,
  }) async {
    const loopback = {'localhost', '127.0.0.1', '::1'};
    final api = Uri.tryParse(apiBaseUrl);
    if (!uri.hasAuthority ||
        uri.host.isEmpty ||
        uri.userInfo.isNotEmpty ||
        uri.authority.contains('@') ||
        uri.hasFragment ||
        (uri.scheme != 'https' &&
            !(uri.scheme == 'http' &&
                loopback.contains(uri.host) &&
                api?.scheme == 'http' &&
                loopback.contains(api?.host)))) {
      return false;
    }
    try {
      return await launcher(uri);
    } catch (_) {
      return false;
    }
  }

  /// Opens [uri] in another app. False when it was refused here, no app could take it, or the platform threw —
  /// the caller then says so and leaves Copy as the way through.
  static Future<bool> open(Uri uri) async {
    if (!isOpenable(uri)) return false;
    try {
      return await launcher(uri);
    } catch (_) {
      return false;
    }
  }
}
