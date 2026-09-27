import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/story.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';

/// The story tray above the feed.
///
/// Fails **silently and invisibly**. A tray that cannot load collapses to nothing rather than showing an
/// error, because it is a secondary surface sitting on top of the primary one — an error strip above the
/// feed would imply the feed itself is broken. The feed is unaffected either way.
class StoryTray extends StatefulWidget {
  const StoryTray({super.key});

  @override
  State<StoryTray> createState() => _StoryTrayState();
}

class _StoryTrayState extends State<StoryTray> {
  List<StoryTrayEntry>? _entries;
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final entries = await NexoraScope.of(context).stories.tray();
      if (!mounted) return;
      setState(() {
        _entries = entries;
        _failed = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _failed = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final entries = _entries;

    // Nothing to show and nothing to say: no stories from anybody, or the tray failed. In both cases the
    // honest answer is to give the space back to the feed. "Your story" alone is not worth a strip.
    if (_failed) return const SizedBox.shrink();
    if (entries != null && entries.isEmpty) return const SizedBox.shrink();

    return Container(
      height: 104,
      decoration: BoxDecoration(
        color: colors.surface,
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      child: entries == null
          ? const SizedBox.shrink()
          : ListView.builder(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x12),
              itemCount: entries.length + 1,
              itemBuilder: (context, index) {
                if (index == 0) return const _AddStoryButton();
                return _TrayEntry(entry: entries[index - 1]);
              },
            ),
    );
  }
}

class _AddStoryButton extends StatelessWidget {
  const _AddStoryButton();

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Padding(
      padding: const EdgeInsetsDirectional.only(end: Space.x12),
      child: Semantics(
        button: true,
        label: l10n.storyTrayAddLabel,
        child: InkWell(
          onTap: () => context.push('/stories/new'),
          borderRadius: BorderRadius.circular(Radii.md),
          child: SizedBox(
            width: 60,
            child: Column(
              children: [
                Container(
                  width: 52,
                  height: 52,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: colors.accentSubtle,
                    border: Border.all(color: colors.border),
                  ),
                  child: Icon(Icons.add, color: colors.accent, size: 22),
                ),
                const SizedBox(height: Space.x6),
                Text(
                  l10n.storiesYourStory,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 11, color: colors.textMuted),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _TrayEntry extends StatelessWidget {
  const _TrayEntry({required this.entry});

  final StoryTrayEntry entry;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Padding(
      padding: const EdgeInsetsDirectional.only(end: Space.x12),
      child: Semantics(
        button: true,
        label: entry.hasUnwatched
            ? l10n.storyTrayUnwatchedLabel(entry.title, entry.unwatchedCount)
            : entry.title,
        child: InkWell(
          onTap: () => context.push('/stories/${entry.authorId}'),
          borderRadius: BorderRadius.circular(Radii.md),
          child: SizedBox(
            width: 60,
            child: Column(
              children: [
                Container(
                  padding: const EdgeInsets.all(2),
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    // The ring is the whole point of the tray: it is the only signal distinguishing
                    // "something new" from "already seen", so an unwatched entry gets the accent and a
                    // watched one gets a flat border rather than a dimmer accent.
                    border: Border.all(
                      color: entry.hasUnwatched ? colors.accent : colors.border,
                      width: entry.hasUnwatched ? 2 : 1,
                    ),
                  ),
                  child: Avatar(label: entry.title, seed: entry.authorId, size: 46),
                ),
                const SizedBox(height: Space.x6),
                Text(
                  entry.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 11,
                    color: entry.hasUnwatched ? colors.text : colors.textMuted,
                    fontWeight: entry.hasUnwatched ? FontWeight.w600 : FontWeight.w400,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
