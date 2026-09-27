import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';

import '../l10n/generated/app_localizations.dart';
import '../models/post.dart';
import '../theme/theme.dart';

/// Renders a post body with its mentions, hashtags and links as tappable spans.
///
/// **The spans come from the server**, not from a local regex, and that is a privacy property rather
/// than a convenience. A mention is only a link if the server resolved it to an account the *viewer* may
/// see; re-deriving `@name` locally would render links to accounts that have blocked the reader, and
/// tapping one would 404 in a way that confirms the account exists.
///
/// Unresolved entities are therefore rendered as plain text. An `@name` that did not resolve is just
/// text, because that is exactly what it is.
class PostBody extends StatelessWidget {
  const PostBody({
    super.key,
    required this.body,
    required this.entities,
    this.onOpenUser,
    this.onOpenHashtag,
    this.onOpenLink,
    this.maxLines,
    this.style,
  });

  final String body;
  final List<PostEntity> entities;
  final void Function(String userId)? onOpenUser;
  final void Function(String hashtag)? onOpenHashtag;
  final void Function(String url)? onOpenLink;
  final int? maxLines;
  final TextStyle? style;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final baseStyle = style ?? const TextStyle(fontSize: 15, height: 1.45);

    if (body.isEmpty) return const SizedBox.shrink();

    final spans = _buildSpans(context, baseStyle, colors.accentText);

    return Text.rich(
      TextSpan(children: spans, style: baseStyle),
      maxLines: maxLines,
      overflow: maxLines == null ? TextOverflow.clip : TextOverflow.ellipsis,
    );
  }

  List<InlineSpan> _buildSpans(BuildContext context, TextStyle baseStyle, Color linkColor) {
    // Offsets are into the *code units* of the body as the server counted them. Sorting and clamping
    // rather than trusting the order or the bounds: a malformed span must degrade to plain text, never
    // throw a range error inside a build.
    final usable = entities
        .where((entity) =>
            entity.resolved &&
            entity.start >= 0 &&
            entity.end > entity.start &&
            entity.end <= body.length)
        .toList()
      ..sort((a, b) => a.start.compareTo(b.start));

    if (usable.isEmpty) return [TextSpan(text: body)];

    final spans = <InlineSpan>[];
    var cursor = 0;

    for (final entity in usable) {
      // Overlapping spans are dropped rather than nested. Two entities claiming the same characters is a
      // server-side inconsistency, and rendering the first is a better answer than rendering neither.
      if (entity.start < cursor) continue;

      if (entity.start > cursor) {
        spans.add(TextSpan(text: body.substring(cursor, entity.start)));
      }

      final text = body.substring(entity.start, entity.end);
      final handler = _handlerFor(entity);

      if (handler == null) {
        spans.add(TextSpan(text: text));
      } else {
        spans.add(TextSpan(
          text: text,
          style: baseStyle.copyWith(color: linkColor, fontWeight: FontWeight.w500),
          recognizer: TapGestureRecognizer()..onTap = handler,
          // Announced as a link so a screen reader offers it as an actionable element rather than
          // reading it as part of the surrounding sentence.
          semanticsLabel: text,
        ));
      }

      cursor = entity.end;
    }

    if (cursor < body.length) {
      spans.add(TextSpan(text: body.substring(cursor)));
    }

    return spans;
  }

  VoidCallback? _handlerFor(PostEntity entity) {
    switch (entity.kind) {
      case 'MENTION':
        final userId = entity.targetUserId;
        if (userId == null || onOpenUser == null) return null;
        return () => onOpenUser!(userId);
      case 'HASHTAG':
        final hashtag = entity.hashtag;
        if (hashtag == null || onOpenHashtag == null) return null;
        return () => onOpenHashtag!(hashtag);
      case 'LINK':
        final url = entity.url;
        if (url == null || onOpenLink == null) return null;
        return () => onOpenLink!(url);
      default:
        return null;
    }
  }
}

/// A poll, rendered as results once the viewer has voted or the poll has closed, and as choices before.
///
/// Results are hidden until the viewer votes because showing them first measurably biases the answer.
/// A closed poll always shows results, since there is nothing left to bias.
class PollView extends StatelessWidget {
  const PollView({super.key, required this.poll, this.onVote});

  final Poll poll;
  final void Function(String optionId)? onVote;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    final showResults = poll.viewerHasVoted || poll.isClosed;
    final total = poll.totalVotes;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        for (final option in poll.options) ...[
          if (showResults)
            _ResultRow(
              label: option.label,
              votes: option.voteCount,
              fraction: total == 0 ? 0 : option.voteCount / total,
              chosen: option.viewerChose,
            )
          else
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: OutlinedButton(
                onPressed: onVote == null ? null : () => onVote!(option.id),
                style: OutlinedButton.styleFrom(
                  alignment: AlignmentDirectional.centerStart,
                  minimumSize: const Size.fromHeight(44),
                ),
                child: Align(alignment: AlignmentDirectional.centerStart, child: Text(option.label)),
              ),
            ),
        ],
        const SizedBox(height: 4),
        Text(
          [
            l10n.pollVotes(total),
            if (poll.isClosed)
              l10n.pollFinalResult
            else if (poll.closesAt != null)
              l10n.pollOpen,
          ].join(' · '),
          style: TextStyle(color: colors.textSubtle, fontSize: 12),
        ),
      ],
    );
  }
}

class _ResultRow extends StatelessWidget {
  const _ResultRow({
    required this.label,
    required this.votes,
    required this.fraction,
    required this.chosen,
  });

  final String label;
  final int votes;
  final double fraction;
  final bool chosen;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final percent = (fraction * 100).round();
    final l10n = L10n.of(context);

    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: Semantics(
        label: chosen
            ? l10n.pollResultLabelChosen(label, percent, votes)
            : l10n.pollResultLabel(label, percent, votes),
        child: Stack(
          children: [
            Container(
              height: 40,
              decoration: BoxDecoration(
                color: colors.surfaceSunken,
                borderRadius: BorderRadius.circular(8),
              ),
            ),
            FractionallySizedBox(
              widthFactor: fraction.clamp(0.0, 1.0),
              child: Container(
                height: 40,
                decoration: BoxDecoration(
                  color: chosen ? colors.accentSubtle : colors.surfaceHover,
                  borderRadius: BorderRadius.circular(8),
                ),
              ),
            ),
            Container(
              height: 40,
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: Row(
                children: [
                  if (chosen) ...[
                    Icon(Icons.check_circle, size: 15, color: colors.accent),
                    const SizedBox(width: 6),
                  ],
                  Expanded(
                    child: Text(
                      label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: chosen ? FontWeight.w600 : FontWeight.w400,
                      ),
                    ),
                  ),
                  Text('$percent%', style: TextStyle(color: colors.textMuted, fontSize: 13)),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
