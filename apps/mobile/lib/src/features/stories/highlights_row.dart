import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/story.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import 'story_thumbnail.dart';

/// A profile's story highlights, in the owner's order.
///
/// `GET /stories/users/{id}/highlights` is gated server-side by profile visibility and blocks, and each
/// highlight's count and cover are already narrowed to what this viewer may watch — so the row renders what
/// it is given and never filters. For somebody else's profile an empty list draws nothing (no highlights and
/// "not allowed to see them" look the same, deliberately); on your own profile a "New" tile leads to the
/// archive, where highlights are made and managed. A failed load says so with a retry, because "has no
/// highlights" and "could not load them" are different.
class HighlightsRow extends StatefulWidget {
  const HighlightsRow({super.key, required this.userId, required this.isSelf});

  final String userId;
  final bool isSelf;

  @override
  State<HighlightsRow> createState() => _HighlightsRowState();
}

class _HighlightsRowState extends State<HighlightsRow> {
  List<StoryHighlight>? _highlights;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(HighlightsRow oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.userId != widget.userId) _load();
  }

  Future<void> _load() async {
    setState(() {
      _error = null;
      _highlights = null;
    });
    try {
      final highlights = await NexoraScope.of(context).stories.highlights(widget.userId);
      if (mounted) setState(() => _highlights = highlights);
    } catch (error) {
      if (mounted) setState(() => _error = error);
    }
  }

  Future<void> _openArchive() async {
    await context.push('/stories/archive');
    if (mounted) _load();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final highlights = _highlights;

    if (_error != null) {
      return Padding(
        padding: const EdgeInsets.symmetric(horizontal: Space.x16, vertical: Space.x8),
        child: Row(
          children: [
            Expanded(
              child: Text(l10n.highlightsLoadError, style: TextStyle(color: colors.textMuted, fontSize: 13)),
            ),
            TextButton(onPressed: _load, child: Text(l10n.actionRetry)),
          ],
        ),
      );
    }
    if (highlights == null) {
      return Semantics(
        label: l10n.highlightsTitle,
        child: const SizedBox(height: 96, child: Center(child: CircularProgressIndicator(strokeWidth: 2))),
      );
    }
    if (highlights.isEmpty && !widget.isSelf) return const SizedBox.shrink();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x8, Space.x16, Space.x4),
          child: Semantics(
            header: true,
            child: Text(
              l10n.highlightsTitle,
              style: TextStyle(color: colors.textSubtle, fontSize: 11, fontWeight: FontWeight.w600, letterSpacing: 0.6),
            ),
          ),
        ),
        SizedBox(
          height: 96,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: Space.x12),
            children: [
              if (widget.isSelf)
                _Tile(
                  label: l10n.highlightsNew,
                  semanticLabel: l10n.highlightsManage,
                  onTap: _openArchive,
                  child: Container(
                    width: 60,
                    height: 60,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      border: Border.all(color: colors.border),
                    ),
                    child: Icon(Icons.add, color: colors.textMuted),
                  ),
                ),
              for (final highlight in highlights)
                _Tile(
                  label: highlight.title,
                  semanticLabel: l10n.highlightsOpenLabel(highlight.title, highlight.storyCount),
                  onTap: () => context.push('/stories/highlights/${Uri.encodeComponent(highlight.id)}'),
                  child: Container(
                    padding: const EdgeInsets.all(2),
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      border: Border.all(color: colors.border),
                    ),
                    child: StoryThumbnail(
                      media: highlight.coverMedia,
                      background: highlight.coverBackground,
                      kind: highlight.coverKind,
                      size: 56,
                      round: true,
                    ),
                  ),
                ),
            ],
          ),
        ),
      ],
    );
  }
}

class _Tile extends StatelessWidget {
  const _Tile({required this.label, required this.semanticLabel, required this.onTap, required this.child});

  final String label;
  final String semanticLabel;
  final VoidCallback onTap;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: semanticLabel,
      excludeSemantics: true,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(Radii.md),
        child: SizedBox(
          width: 76,
          child: Column(
            children: [
              const SizedBox(height: Space.x4),
              child,
              const SizedBox(height: Space.x4),
              Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 11, color: context.colors.text),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
