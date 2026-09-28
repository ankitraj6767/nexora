import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import '../l10n/generated/app_localizations.dart';
import '../models/post.dart';
import '../services/services.dart';
import '../theme/theme.dart';
import '../theme/tokens.dart';

/// The card for a post's first link — `PostView.linkPreview`, fetched once by the server.
///
/// Every text is a third party's plain text and is rendered as text, never as markup. The image loads from
/// the linked site itself (the server does not proxy it), so a failed load simply drops the image rather
/// than leaving a broken frame. Tapping calls [onOpen] with the url as the author posted it; the post card
/// uses the same link handling as links in the body.
class LinkPreviewCard extends StatelessWidget {
  const LinkPreviewCard({super.key, required this.preview, required this.onOpen});

  final LinkPreview preview;
  final ValueChanged<String> onOpen;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final title = preview.title;
    final description = preview.description;
    // Under data saver the image is not fetched: it is a download of unknown size from an arbitrary host, and
    // the card reads fine as text.
    final image = NexoraScope.of(context).dataSaver.active ? null : preview.imageUrl;
    return Semantics(
      button: true,
      link: true,
      hint: l10n.linkPreviewHint,
      child: Material(
        color: colors.surface,
        shape: RoundedRectangleBorder(
          side: BorderSide(color: colors.border),
          borderRadius: BorderRadius.circular(Radii.lg),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          key: const Key('link-preview'),
          onTap: () => onOpen(preview.url),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (image != null)
                ExcludeSemantics(
                  child: AspectRatio(
                    // The Open Graph image ratio most sites publish for.
                    aspectRatio: 1.91,
                    child: CachedNetworkImage(
                      imageUrl: image,
                      fit: BoxFit.cover,
                      placeholder: (_, _) => ColoredBox(color: colors.surfaceSunken),
                      errorWidget: (_, _, _) => ColoredBox(color: colors.surfaceSunken),
                    ),
                  ),
                ),
              Padding(
                padding: const EdgeInsets.all(Space.x12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Icon(Icons.link, size: 14, color: colors.textSubtle),
                        const SizedBox(width: Space.x4),
                        Flexible(
                          child: Text(
                            preview.displaySite,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(color: colors.textSubtle, fontSize: 12),
                          ),
                        ),
                      ],
                    ),
                    if (title != null) ...[
                      const SizedBox(height: Space.x4),
                      Text(
                        title,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14, height: 1.3),
                      ),
                    ],
                    if (description != null) ...[
                      const SizedBox(height: Space.x4),
                      Text(
                        description,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: colors.textMuted, fontSize: 13, height: 1.35),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
