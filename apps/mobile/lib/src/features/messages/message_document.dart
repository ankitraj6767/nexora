import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/message.dart';
import '../../models/document_original.dart';
import '../../util/l10n_format.dart';

Uri? documentOpenUri(
  Message message, {
  required DateTime now,
  required String apiBaseUrl,
}) {
  if (message.kind != 'DOCUMENT' ||
      message.isOptimistic ||
      message.deletedForEveryone ||
      message.media.length != 1 ||
      !documentUuid.hasMatch(message.id) ||
      message.pendingReview) {
    return null;
  }
  return documentOriginalUri(
    message.media.single,
    now: now,
    apiBaseUrl: apiBaseUrl,
  );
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
