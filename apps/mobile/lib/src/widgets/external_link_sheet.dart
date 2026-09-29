import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../l10n/generated/app_localizations.dart';
import '../theme/tokens.dart';
import '../util/external_links.dart';
import 'states.dart';

/// Shows where a link goes, then opens it in another app or copies it.
///
/// For links somebody else wrote (a profile's website): the destination is shown before anything leaves the
/// app, Open is the primary action and Copy the secondary one. A link [ExternalLinks] refuses gets Copy only.
Future<void> showExternalLinkSheet(BuildContext context, {required Uri target, String? shown}) async {
  final l10n = L10n.of(context);
  final text = shown ?? target.toString();
  final openable = ExternalLinks.isOpenable(target);
  final action = await showModalBottomSheet<String>(
    context: context,
    builder: (context) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(Space.x16, Space.x16, Space.x16, Space.x8),
            child: SelectableText(text, style: const TextStyle(fontSize: 14)),
          ),
          if (openable)
            ListTile(
              key: const Key('external-link-open'),
              leading: const Icon(Icons.open_in_new),
              title: Text(l10n.externalLinkOpen),
              subtitle: Text(l10n.externalLinkOpenHint),
              onTap: () => Navigator.of(context).pop('open'),
            ),
          ListTile(
            key: const Key('external-link-copy'),
            leading: const Icon(Icons.copy),
            title: Text(l10n.pageDetailCopy),
            onTap: () => Navigator.of(context).pop('copy'),
          ),
        ],
      ),
    ),
  );
  if (!context.mounted) return;
  switch (action) {
    case 'open':
      final opened = await ExternalLinks.open(target);
      if (!opened && context.mounted) showMessage(context, l10n.externalLinkFailed, isError: true);
    case 'copy':
      await Clipboard.setData(ClipboardData(text: text));
      if (context.mounted) showMessage(context, l10n.pageDetailLinkCopied);
  }
}
