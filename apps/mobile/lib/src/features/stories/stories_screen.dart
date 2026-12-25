import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/story.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// The stories index: everybody with live stories, plus the author's own archive.
///
/// The archive is on this screen rather than buried in settings because it is the answer to "where did my
/// story go" — which is the question a 24-hour expiry produces.
class StoriesScreen extends StatefulWidget {
  const StoriesScreen({super.key});

  @override
  State<StoriesScreen> createState() => _StoriesScreenState();
}

class _StoriesScreenState extends State<StoriesScreen> {
  List<StoryTrayEntry> _tray = const [];
  List<Story> _archive = const [];
  Object? _error;
  bool _loading = true;
  late final Services _services;
  String? _owner;
  late int _session;
  int _sequence = 0;
  StreamSubscription<void>? _epoch;
  bool get _ownsScope => mounted && _owner != null &&
      _owner == _services.session.profileCacheOwner && _session == _services.api.sessionGeneration;

  void _syncScope() {
    if (!mounted) return;
    final owner = _services.session.profileCacheOwner;
    final session = _services.api.sessionGeneration;
    if (owner == _owner && session == _session) return;
    _owner = owner;
    _session = session;
    _sequence++;
    setState(() {
      _tray = const [];
      _archive = const [];
      _error = null;
      _loading = true;
    });
    if (owner != null) _load();
  }


  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_syncScope);
    _epoch = _services.api.credentialEpochChanges.listen((_) => _syncScope());
    _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _epoch?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    if (!_ownsScope) return;
    final sequence = ++_sequence;
    bool current() => _ownsScope && sequence == _sequence;
    setState(() {
      _loading = true;
      _error = null;
    });
    final services = _services;
    try {
      final tray = await services.stories.tray();
      if (!current()) return;
      // The archive is author-only and may be refused by policy, so it degrades to empty rather than
      // failing the screen.
      final archive = await services.stories.archive().catchError((_) => <Story>[]);
      if (!current()) return;
      setState(() {
        _tray = tray;
        _archive = archive.where((story) => story.authorId == _owner).toList(growable: false);
        _loading = false;
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final owner = _owner;
    final session = _session;
    bool current() => _ownsScope && owner == _owner && session == _session;
    final dateFormat = DateFormat.yMMMd(Localizations.localeOf(context).toLanguageTag());

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.storiesTitle),
        actions: [
          IconButton(
            onPressed: () async {
              await context.push('/stories/archive');
              if (mounted) _load();
            },
            icon: const Icon(Icons.inventory_2_outlined),
            tooltip: l10n.storyArchiveTitle,
          ),
          IconButton(
            onPressed: () => context.push('/stories/new'),
            icon: const Icon(Icons.add_circle_outline),
            tooltip: l10n.storiesAdd,
          ),
        ],
      ),
      body: !_ownsScope || _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : RefreshIndicator(
                  onRefresh: _load,
                  child: ListView(
                    children: [
                      if (_tray.isEmpty)
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: Space.x40),
                          child: EmptyStateView(
                            title: l10n.storyListEmptyTitle,
                            message: l10n.storyListEmptyBody,
                            icon: Icons.auto_stories_outlined,
                            action: FilledButton(
                              onPressed: () => context.push('/stories/new'),
                              child: Text(l10n.storiesAdd),
                            ),
                          ),
                        )
                      else
                        for (final entry in _tray)
                          ListTile(
                            onTap: () { if (current()) context.push('/stories/${entry.authorId}'); },
                            leading: Container(
                              padding: const EdgeInsets.all(2),
                              decoration: BoxDecoration(
                                shape: BoxShape.circle,
                                border: Border.all(
                                  color: entry.hasUnwatched ? colors.accent : colors.border,
                                  width: entry.hasUnwatched ? 2 : 1,
                                ),
                              ),
                              child: Avatar(label: entry.title, seed: entry.authorId, size: 40),
                            ),
                            title: Text(
                              entry.title,
                              style: TextStyle(
                                fontSize: 14,
                                fontWeight: entry.hasUnwatched ? FontWeight.w700 : FontWeight.w600,
                              ),
                            ),
                            subtitle: Text(
                              [
                                l10n.storyListStoryCount(entry.storyCount),
                                if (entry.unwatchedCount > 0) l10n.storyListNewCount(entry.unwatchedCount),
                                relativeTime(entry.newestAt),
                              ].where((part) => part.isNotEmpty).join(' · '),
                              style: TextStyle(color: colors.textMuted, fontSize: 12),
                            ),
                          ),
                      if (_archive.isNotEmpty) ...[
                        Padding(
                          padding: const EdgeInsetsDirectional.fromSTEB(
                              Space.x16, Space.x24, Space.x16, Space.x8),
                          child: Text(
                            l10n.storiesArchive,
                            style: TextStyle(
                              color: colors.textSubtle,
                              fontSize: 11,
                              fontWeight: FontWeight.w600,
                              letterSpacing: 0.6,
                            ),
                          ),
                        ),
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                          child: Wrap(
                            spacing: Space.x8,
                            runSpacing: Space.x8,
                            children: [
                              for (final story in _archive)
                                Container(
                                  width: 84,
                                  height: 112,
                                  padding: const EdgeInsets.all(Space.x8),
                                  decoration: BoxDecoration(
                                    color: colors.surfaceSunken,
                                    borderRadius: BorderRadius.circular(Radii.md),
                                    border: Border.all(color: colors.border),
                                  ),
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Icon(
                                        story.isText
                                            ? Icons.text_fields
                                            : story.isVideo
                                                ? Icons.videocam_outlined
                                                : Icons.image_outlined,
                                        size: 16,
                                        color: colors.textMuted,
                                      ),
                                      const Spacer(),
                                      Text(
                                        dateFormat.format(story.createdAt.toLocal()),
                                        style: TextStyle(fontSize: 10, color: colors.textMuted),
                                      ),
                                      Text(
                                        l10n.storyViewerViewCount(story.viewCount),
                                        style: TextStyle(fontSize: 10, color: colors.textSubtle),
                                      ),
                                    ],
                                  ),
                                ),
                            ],
                          ),
                        ),
                      ],
                      const SizedBox(height: Space.x32),
                    ],
                  ),
                ),
    );
  }
}
