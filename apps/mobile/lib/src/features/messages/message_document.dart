import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/message.dart';
import '../../util/l10n_format.dart';

const _supportedMimes = {'application/pdf', 'text/plain', 'text/csv'};
final _uuid = RegExp(r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$');

bool _loopback(String host) =>
    const {'localhost', '127.0.0.1', '::1'}.contains(host);

/// A receiver uses only the already authorized current message projection.
/// Do not look up another person's asset by id or cache the capability.
Uri? documentOpenUri(
  Message message, {
  required DateTime now,
  required String apiBaseUrl,
}) {
  if (message.kind != 'DOCUMENT' ||
      message.isOptimistic ||
      message.deletedForEveryone ||
      message.media.length != 1 ||
      !_uuid.hasMatch(message.id) ||
      message.pendingReview) {
    return null;
  }
  final asset = message.media.single;
  if (!_uuid.hasMatch(asset.id) ||
      asset.kind != 'DOCUMENT' ||
      !asset.isReady ||
      !_supportedMimes.contains(asset.contentType) ||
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
  final raw = rendition.url;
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

class MessageDocumentCard extends StatelessWidget {
  const MessageDocumentCard({
    super.key,
    required this.message,
    required this.apiBaseUrl,
    this.onOpen,
  });
  final Message message;
  final String apiBaseUrl;
  final VoidCallback? onOpen;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final asset =
        message.kind == 'DOCUMENT' &&
            message.media.length == 1 &&
            message.media.single.kind == 'DOCUMENT'
        ? message.media.single
        : null;
    final url = documentOpenUri(
      message,
      now: DateTime.now(),
      apiBaseUrl: apiBaseUrl,
    );
    final label = switch (asset?.contentType) {
      'application/pdf' => l10n.messagesDocumentPdf,
      'text/plain' => l10n.messagesDocumentText,
      'text/csv' => l10n.messagesDocumentCsv,
      _ => l10n.messagesDocument,
    };
    final ready = url != null && onOpen != null;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.description_outlined),
            const SizedBox(width: 8),
            Flexible(child: Text(label)),
          ],
        ),
        if (url != null)
          Text(
            l10n.messagesDocumentBytes(
              countOf(context, asset!.renditions.single.byteSize!),
            ),
          ),
        if (ready) ...[
          TextButton(onPressed: onOpen, child: Text(l10n.messagesDocumentOpen)),
          Text(
            l10n.messagesDocumentExternalNote,
            style: Theme.of(context).textTheme.bodySmall,
          ),
        ] else
          Text(
            asset?.isPending == true
                ? l10n.messagesDocumentProcessing
                : l10n.messagesDocumentUnavailable,
          ),
      ],
    );
  }
}
