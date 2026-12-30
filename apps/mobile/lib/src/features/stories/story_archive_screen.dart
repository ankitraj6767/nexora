import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/story.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';
import '../../widgets/step_up.dart';
import 'story_thumbnail.dart';

/// The caller's own story archive and highlight manager.
///
/// Two tabs. **Archive** is `GET /stories/archive` (newest first, cursor-paged — there is no parameter for
/// whose archive, the server only returns the caller's); select stories and add them to an existing highlight
/// or a new one. **Highlights** lists the caller's highlights in profile order to rename, reorder, re-cover,
/// trim or delete. Every write is ownership-checked server-side; this screen only offers the caller's own.
class StoryArchiveScreen extends StatefulWidget {
  const StoryArchiveScreen({super.key, this.initialTab = 0});

  final int initialTab;

  @override
  State<StoryArchiveScreen> createState() => _StoryArchiveScreenState();
}

class _StoryArchiveScreenState extends State<StoryArchiveScreen> {
  // ------------------------------------------------------------ archive state
  final List<Story> _stories = [];
  String? _cursor;
  final _consumedArchiveCursors = <String>{};
  bool _hasMore = true;
  bool _loading = true;
  bool _loadingMore = false;
  Object? _error;
  Object? _moreError;
  final Set<String> _selected = {};

  // --------------------------------------------------------- highlights state
  List<StoryHighlight> _highlights = const [];
  bool _highlightsLoading = true;
  Object? _highlightsError;
  bool _busy = false;
  late final Services _services;
  String? _owner;
  late int _session;
  int _archiveSequence = 0;
  int _highlightSequence = 0;
  StreamSubscription<void>? _epoch;

  bool get _ownsScope =>
      mounted &&
      _owner != null &&
      _owner == _services.session.profileCacheOwner &&
      _session == _services.api.sessionGeneration;
  bool _sameSession(SensitiveActionScope scope) =>
      _ownsScope && scope.actor == _owner && scope.session == _session;
  bool _current(SensitiveActionScope scope) =>
      _sameSession(scope) && scope.current;
  bool _ownHighlight(StoryHighlight h) =>
      _ownsScope &&
      h.ownerId == _owner &&
      _highlights.any((row) => identical(row, h));

  void _syncScope() {
    if (!mounted) return;
    final owner = _services.session.profileCacheOwner;
    final session = _services.api.sessionGeneration;
    if (_owner == owner && _session == session) return;
    _owner = owner;
    _session = session;
    _archiveSequence++;
    _highlightSequence++;
    setState(() {
      _stories.clear();
      _selected.clear();
      _cursor = null;
      _consumedArchiveCursors.clear();
      _hasMore = true;
      _loading = true;
      _loadingMore = false;
      _error = null;
      _moreError = null;
      _highlights = const [];
      _highlightsLoading = true;
      _highlightsError = null;
      _busy = false;
    });
    if (owner != null) {
      _loadArchive();
      _loadHighlights();
    }
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_syncScope);
    _epoch = _services.api.credentialEpochChanges.listen((_) => _syncScope());
    _loadArchive();
    _loadHighlights();
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _epoch?.cancel();
    super.dispose();
  }

  Future<void> _loadArchive() async {
    if (!_ownsScope) return;
    final sequence = ++_archiveSequence;
    _consumedArchiveCursors.clear();
    bool current() => _ownsScope && sequence == _archiveSequence;
    setState(() {
      _loading = true;
      _loadingMore = false;
      _error = null;
      _moreError = null;
    });
    try {
      final page = await _services.stories.archivePage();
      if (!current()) return;
      if (page.items.any((story) => story.authorId != _owner)) {
        throw const FormatException('Invalid own story archive.');
      }
      setState(() {
        _stories
          ..clear()
          ..addAll(page.items);
        _cursor = page.nextCursor;
        _hasMore = page.hasMore;
        _loading = false;
        _selected.removeWhere((id) => !_stories.any((story) => story.id == id));
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _loadMore() async {
    if (!_ownsScope ||
        _loading ||
        _loadingMore ||
        !_hasMore ||
        _cursor == null) {
      return;
    }
    final sequence = _archiveSequence;
    final cursor = _cursor;
    bool current() =>
        _ownsScope && sequence == _archiveSequence && cursor == _cursor;
    setState(() {
      _loadingMore = true;
      _moreError = null;
    });
    try {
      final page = await _services.stories.archivePage(cursor: cursor);
      if (!current()) return;
      if (page.items.any((story) => story.authorId != _owner) ||
          page.nextCursor == cursor ||
          _consumedArchiveCursors.contains(page.nextCursor)) {
        throw const FormatException('Invalid own story archive page.');
      }
      setState(() {
        _consumedArchiveCursors.add(cursor!);
        final known = _stories.map((story) => story.id).toSet();
        _stories.addAll(page.items.where((story) => known.add(story.id)));
        _cursor = page.nextCursor;
        _hasMore = page.hasMore;
        _loadingMore = false;
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        _moreError = error;
        _loadingMore = false;
      });
    }
  }

  Future<void> _loadHighlights() async {
    final me = _owner;
    if (!_ownsScope || me == null) return;
    final sequence = ++_highlightSequence;
    bool current() => _ownsScope && sequence == _highlightSequence;
    setState(() {
      _highlightsLoading = true;
      _highlightsError = null;
    });
    try {
      final highlights = await _services.stories.highlights(me);
      if (!current()) return;
      if (highlights.any((row) => row.ownerId != me) ||
          highlights.map((h) => h.id).toSet().length != highlights.length) {
        throw const FormatException('Invalid own highlights.');
      }
      setState(() {
        _highlights = highlights;
        _highlightsLoading = false;
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        _highlightsError = error;
        _highlightsLoading = false;
      });
    }
  }

  /// Runs one highlight write with the screen marked busy, reporting the outcome.
  Future<bool> _write(
    SensitiveActionScope scope,
    Future<void> Function() action,
    String done,
  ) async {
    if (_busy || !_current(scope)) return false;
    setState(() => _busy = true);
    try {
      await action();
      if (!mounted || !_current(scope)) return false;
      showMessage(context, done);
      return true;
    } catch (error) {
      if (mounted && _current(scope)) {
        showMessage(context, describeError(error), isError: true);
      }
      return false;
    } finally {
      if (_sameSession(scope)) setState(() => _busy = false);
    }
  }

  Widget _retiredContent(BuildContext context) => SafeArea(
    child: Padding(
      padding: const EdgeInsets.all(Space.x24),
      child: Text(L10n.of(context).storyUnavailableBody),
    ),
  );

  /// Selected stories in the order they were posted, which is the order a highlight plays them in.
  List<String> get _selectedInPlayOrder {
    final chosen =
        _stories.where((story) => _selected.contains(story.id)).toList()
          ..sort((a, b) {
            final order = a.createdAt.compareTo(b.createdAt);
            return order == 0 ? a.id.compareTo(b.id) : order;
          });
    return chosen.map((story) => story.id).toList();
  }

  Future<void> _addSelected() async {
    final scope = SensitiveActionScope(_services);
    final ids = List<String>.unmodifiable(_selectedInPlayOrder);
    if (!_current(scope) || ids.isEmpty) return;
    final l10n = L10n.of(context);
    final choice = await showModalBottomSheet<_HighlightChoice>(
      context: context,
      isScrollControlled: true,
      builder: (context) => ScopedSensitiveContent(
        scope: scope,
        retired: _retiredContent(context),
        child: _ChooseHighlightSheet(highlights: _highlights),
      ),
    );
    if (choice == null ||
        !_current(scope) ||
        ids.any(
          (id) => !_selected.contains(id) || !_stories.any((s) => s.id == id),
        )) {
      return;
    }
    final service = _services.stories;
    final owner = scope.actor!;
    final existing = choice.existing;
    if (existing != null && !_ownHighlight(existing)) return;
    final ok = await _write(
      scope,
      () async {
        String highlightId;
        if (existing != null) {
          highlightId = existing.id;
          for (final id in ids) {
            // Retiring between two HTTP calls must not send the next old
            // selected story under replacement credentials.
            if (!_current(scope)) throw StateError('Highlight scope retired');
            await service.addToHighlight(highlightId, id, owner: owner);
          }
        } else {
          final created = await service.createHighlight(
            owner: owner,
            title: choice.newTitle!,
            storyIds: ids,
          );
          highlightId = created.id;
        }
        if (!_current(scope)) throw StateError('Highlight scope retired');
        final detail = await service.ownHighlight(highlightId, owner: owner);
        final actual = detail.stories.map((story) => story.id).toSet();
        if (!actual.containsAll(ids) ||
            (existing == null &&
                (detail.stories.length != ids.length ||
                    !List.generate(
                      ids.length,
                      (i) => detail.stories[i].id == ids[i],
                    ).every((same) => same)))) {
          throw const FormatException(
            'Highlight story membership or order unconfirmed.',
          );
        }
      },
      existing != null
          ? l10n.highlightAdded(existing.title)
          : l10n.highlightCreated,
    );
    if (_sameSession(scope)) {
      if (ok) setState(_selected.clear);
      // A partial/ambiguous batch can already have written some rows. Refresh
      // only this owner's actual list rather than blindly resubmitting it.
      _loadHighlights();
    }
  }

  Future<void> _move(StoryHighlight highlight, int delta) async {
    final scope = SensitiveActionScope(_services);
    if (!_current(scope) || !_ownHighlight(highlight)) return;
    final l10n = L10n.of(context);
    final index = _highlights.indexOf(highlight);
    final ids = HighlightOrder.move(
      _highlights.map((h) => h.id).toList(),
      index,
      delta,
    );
    List<StoryHighlight>? reordered;
    final ok = await _write(scope, () async {
      reordered = await _services.stories.reorderHighlights(
        ids,
        owner: scope.actor!,
      );
    }, l10n.highlightSaved);
    if (ok && _current(scope) && reordered != null) {
      setState(() => _highlights = reordered!);
    }
  }

  Future<void> _rename(StoryHighlight highlight) async {
    final scope = SensitiveActionScope(_services);
    if (!_current(scope) || !_ownHighlight(highlight)) return;
    final l10n = L10n.of(context);
    final title = await showDialog<String>(
      context: context,
      builder: (context) => ScopedSensitiveContent(
        scope: scope,
        retired: _retiredContent(context),
        child: _NameDialog(
          title: l10n.highlightRename,
          initial: highlight.title,
        ),
      ),
    );
    if (title == null ||
        title == highlight.title ||
        !_current(scope) ||
        !_ownHighlight(highlight)) {
      return;
    }
    await _write(
      scope,
      () => _services.stories.updateHighlight(
        highlight.id,
        owner: scope.actor!,
        title: title,
      ),
      l10n.highlightSaved,
    );
    if (_sameSession(scope)) _loadHighlights();
  }

  Future<void> _delete(StoryHighlight highlight) async {
    final scope = SensitiveActionScope(_services);
    if (!_current(scope) || !_ownHighlight(highlight)) return;
    final l10n = L10n.of(context);
    final ok =
        await showDialog<bool>(
          context: context,
          builder: (context) => ScopedSensitiveContent(
            scope: scope,
            retired: _retiredContent(context),
            child: AlertDialog(
              title: Text(l10n.highlightDeleteTitle),
              content: Text(l10n.highlightDeleteBody),
              actions: [
                TextButton(
                  onPressed: () => Navigator.of(context).pop(false),
                  child: Text(l10n.actionCancel),
                ),
                TextButton(
                  onPressed: () {
                    if (scope.current) Navigator.of(context).pop(true);
                  },
                  style: TextButton.styleFrom(
                    foregroundColor: context.colors.danger,
                  ),
                  child: Text(l10n.actionDelete),
                ),
              ],
            ),
          ),
        ) ??
        false;
    if (!ok || !_current(scope) || !_ownHighlight(highlight)) return;
    await _write(
      scope,
      () => _services.stories.deleteHighlight(highlight.id),
      l10n.highlightDeleted,
    );
    if (_sameSession(scope)) _loadHighlights();
  }

  Future<void> _editStories(StoryHighlight highlight) async {
    final scope = SensitiveActionScope(_services);
    if (!_current(scope) || !_ownHighlight(highlight)) return;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (context) => ScopedSensitiveContent(
        scope: scope,
        retired: _retiredContent(context),
        child: _HighlightStoriesSheet(highlight: highlight, scope: scope),
      ),
    );
    if (_sameSession(scope)) _loadHighlights();
  }

  // ---------------------------------------------------------------- build

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return DefaultTabController(
      length: 2,
      initialIndex: widget.initialTab.clamp(0, 1),
      child: Scaffold(
        appBar: AppBar(
          title: Text(l10n.storyArchiveTitle),
          bottom: TabBar(
            tabs: [
              Tab(text: l10n.storiesArchive),
              Tab(text: l10n.highlightsTitle),
            ],
          ),
        ),
        body: TabBarView(
          children: [_archiveTab(context), _highlightsTab(context)],
        ),
      ),
    );
  }

  Widget _archiveTab(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    if (!_ownsScope || _loading) return const LoadingState();
    if (_error != null) {
      return ErrorStateView(error: _error!, onRetry: _loadArchive);
    }
    if (_stories.isEmpty && !_hasMore) {
      return RefreshIndicator(
        onRefresh: _loadArchive,
        child: ListView(
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(vertical: Space.x40),
              child: EmptyStateView(
                title: l10n.storyArchiveEmptyTitle,
                message: l10n.storyArchiveEmptyBody,
                icon: Icons.inventory_2_outlined,
              ),
            ),
          ],
        ),
      );
    }
    final dateFormat = DateFormat.yMMMd(
      Localizations.localeOf(context).toLanguageTag(),
    );
    return Column(
      children: [
        Expanded(
          child: RefreshIndicator(
            onRefresh: _loadArchive,
            child: CustomScrollView(
              slivers: [
                SliverPadding(
                  padding: const EdgeInsets.all(Space.x16),
                  sliver: SliverToBoxAdapter(
                    child: Text(
                      l10n.storyArchiveLead,
                      style: TextStyle(color: colors.textMuted, fontSize: 13),
                    ),
                  ),
                ),
                SliverPadding(
                  padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                  sliver: SliverGrid(
                    gridDelegate:
                        const SliverGridDelegateWithMaxCrossAxisExtent(
                          maxCrossAxisExtent: 120,
                          mainAxisSpacing: Space.x8,
                          crossAxisSpacing: Space.x8,
                          childAspectRatio: 9 / 18,
                        ),
                    delegate: SliverChildBuilderDelegate((context, index) {
                      final story = _stories[index];
                      final selected = _selected.contains(story.id);
                      final date = dateFormat.format(story.createdAt.toLocal());
                      return Semantics(
                        button: true,
                        selected: selected,
                        label: l10n.storyArchiveStoryLabel(date),
                        excludeSemantics: true,
                        child: InkWell(
                          borderRadius: BorderRadius.circular(Radii.md),
                          onTap: () {
                            if (!_ownsScope ||
                                story.authorId != _owner ||
                                !_stories.contains(story)) {
                              return;
                            }
                            setState(() {
                              if (!_selected.remove(story.id)) {
                                _selected.add(story.id);
                              }
                            });
                          },
                          child: Column(
                            children: [
                              Expanded(
                                child: Stack(
                                  fit: StackFit.expand,
                                  children: [
                                    LayoutBuilder(
                                      builder: (context, constraints) =>
                                          StoryThumbnail(
                                            media: story.media,
                                            background: story.background,
                                            kind: story.kind,
                                            size: constraints.maxWidth,
                                          ),
                                    ),
                                    if (selected)
                                      DecoratedBox(
                                        decoration: BoxDecoration(
                                          borderRadius: BorderRadius.circular(
                                            8,
                                          ),
                                          border: Border.all(
                                            color: colors.accent,
                                            width: 3,
                                          ),
                                        ),
                                      ),
                                    PositionedDirectional(
                                      top: Space.x4,
                                      end: Space.x4,
                                      child: Icon(
                                        selected
                                            ? Icons.check_circle
                                            : Icons.radio_button_unchecked,
                                        color: selected
                                            ? colors.accent
                                            : Colors.white,
                                        size: 22,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              const SizedBox(height: Space.x4),
                              Text(
                                date,
                                style: TextStyle(
                                  fontSize: 11,
                                  color: colors.textMuted,
                                ),
                              ),
                            ],
                          ),
                        ),
                      );
                    }, childCount: _stories.length),
                  ),
                ),
                SliverToBoxAdapter(
                  child: _hasMore && !_loadingMore && _moreError == null
                      ? Padding(
                          padding: const EdgeInsets.all(Space.x16),
                          child: Center(
                            child: OutlinedButton(
                              onPressed: _loadMore,
                              child: Text(l10n.storyArchiveLoadMore),
                            ),
                          ),
                        )
                      : PaginationFooter(
                          isLoading: _loadingMore,
                          error: _moreError,
                          onRetry: _loadMore,
                          hasMore: _hasMore,
                        ),
                ),
              ],
            ),
          ),
        ),
        if (_selected.isNotEmpty)
          SafeArea(
            top: false,
            child: Container(
              padding: const EdgeInsets.symmetric(
                horizontal: Space.x16,
                vertical: Space.x8,
              ),
              decoration: BoxDecoration(
                color: colors.surfaceRaised,
                border: Border(top: BorderSide(color: colors.border)),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (_selected.length == 1)
                    SizedBox(
                      width: double.infinity,
                      child: OutlinedButton(
                        onPressed: _busy
                            ? null
                            : () {
                                if (!_ownsScope || _selected.length != 1) {
                                  return;
                                }
                                final id = _selected.single;
                                if (!_stories.any(
                                  (story) =>
                                      story.id == id &&
                                      story.authorId == _owner,
                                )) {
                                  return;
                                }
                                context.push(
                                  '/stories/view/${Uri.encodeComponent(id)}',
                                );
                              },
                        child: Text(l10n.storyArchiveViewStory),
                      ),
                    ),
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          l10n.storyArchiveSelected(_selected.length),
                        ),
                      ),
                      Flexible(
                        flex: 2,
                        child: FilledButton(
                          style: FilledButton.styleFrom(
                            minimumSize: const Size(0, 44),
                          ),
                          onPressed: _busy ? null : _addSelected,
                          child: Text(
                            l10n.storyArchiveAddToHighlight,
                            textAlign: TextAlign.center,
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
      ],
    );
  }

  Widget _highlightsTab(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    if (!_ownsScope || _highlightsLoading) return const LoadingState();
    if (_highlightsError != null) {
      return ErrorStateView(error: _highlightsError!, onRetry: _loadHighlights);
    }
    if (_highlights.isEmpty) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: Space.x40),
        child: EmptyStateView(
          title: l10n.highlightsTitle,
          message: l10n.highlightsEmptyManage,
          icon: Icons.bookmarks_outlined,
        ),
      );
    }
    return RefreshIndicator(
      onRefresh: _loadHighlights,
      child: ListView.separated(
        padding: const EdgeInsets.symmetric(vertical: Space.x8),
        itemCount: _highlights.length,
        separatorBuilder: (_, _) => Divider(height: 1, color: colors.border),
        itemBuilder: (context, index) {
          final highlight = _highlights[index];
          return Padding(
            padding: const EdgeInsets.symmetric(
              horizontal: Space.x16,
              vertical: Space.x8,
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    StoryThumbnail(
                      media: highlight.coverMedia,
                      background: highlight.coverBackground,
                      kind: highlight.coverKind,
                      size: 48,
                      round: true,
                    ),
                    const SizedBox(width: Space.x12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            highlight.title,
                            style: const TextStyle(fontWeight: FontWeight.w600),
                          ),
                          Text(
                            l10n.storyListStoryCount(highlight.storyCount),
                            style: TextStyle(
                              color: colors.textMuted,
                              fontSize: 12,
                            ),
                          ),
                        ],
                      ),
                    ),
                    IconButton(
                      onPressed: _busy || index == 0
                          ? null
                          : () => _move(highlight, -1),
                      icon: const Icon(Icons.arrow_upward),
                      tooltip: l10n.highlightMoveEarlier(highlight.title),
                    ),
                    IconButton(
                      onPressed: _busy || index == _highlights.length - 1
                          ? null
                          : () => _move(highlight, 1),
                      icon: const Icon(Icons.arrow_downward),
                      tooltip: l10n.highlightMoveLater(highlight.title),
                    ),
                  ],
                ),
                Wrap(
                  spacing: Space.x4,
                  children: [
                    TextButton(
                      onPressed: () {
                        if (_ownHighlight(highlight)) {
                          context.push(
                            '/stories/highlights/${Uri.encodeComponent(highlight.id)}',
                          );
                        }
                      },
                      child: Text(l10n.highlightPlay),
                    ),
                    TextButton(
                      onPressed: _busy ? null : () => _editStories(highlight),
                      child: Text(l10n.highlightEditStories),
                    ),
                    TextButton(
                      onPressed: _busy ? null : () => _rename(highlight),
                      child: Text(l10n.highlightRename),
                    ),
                    TextButton(
                      onPressed: _busy ? null : () => _delete(highlight),
                      style: TextButton.styleFrom(
                        foregroundColor: colors.danger,
                      ),
                      child: Text(l10n.highlightDelete),
                    ),
                  ],
                ),
              ],
            ),
          );
        },
      ),
    );
  }
}

/// The outcome of the "add to highlight" sheet: an existing highlight, or a title for a new one.
class _HighlightChoice {
  const _HighlightChoice.existing(StoryHighlight this.existing)
    : newTitle = null;
  const _HighlightChoice.create(String this.newTitle) : existing = null;

  final StoryHighlight? existing;
  final String? newTitle;
}

class _ChooseHighlightSheet extends StatefulWidget {
  const _ChooseHighlightSheet({required this.highlights});

  final List<StoryHighlight> highlights;

  @override
  State<_ChooseHighlightSheet> createState() => _ChooseHighlightSheetState();
}

class _ChooseHighlightSheetState extends State<_ChooseHighlightSheet> {
  final _title = TextEditingController();

  @override
  void dispose() {
    _title.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Padding(
      padding: EdgeInsets.only(
        bottom: MediaQuery.of(context).viewInsets.bottom,
      ),
      child: SafeArea(
        child: ListView(
          shrinkWrap: true,
          padding: const EdgeInsets.all(Space.x16),
          children: [
            Text(
              l10n.highlightChooseTitle,
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: Space.x8),
            for (final highlight in widget.highlights)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: StoryThumbnail(
                  media: highlight.coverMedia,
                  background: highlight.coverBackground,
                  kind: highlight.coverKind,
                  size: 40,
                  round: true,
                ),
                title: Text(highlight.title),
                subtitle: Text(
                  l10n.storyListStoryCount(highlight.storyCount),
                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                ),
                onTap: () => Navigator.of(
                  context,
                ).pop(_HighlightChoice.existing(highlight)),
              ),
            const SizedBox(height: Space.x16),
            Text(
              l10n.highlightNewTitle,
              style: const TextStyle(fontWeight: FontWeight.w600),
            ),
            const SizedBox(height: Space.x8),
            TextField(
              controller: _title,
              maxLength: 40,
              textCapitalization: TextCapitalization.sentences,
              decoration: InputDecoration(labelText: l10n.highlightName),
              onChanged: (_) => setState(() {}),
            ),
            Align(
              alignment: AlignmentDirectional.centerEnd,
              child: FilledButton(
                onPressed: _title.text.trim().isEmpty
                    ? null
                    : () => Navigator.of(
                        context,
                      ).pop(_HighlightChoice.create(_title.text.trim())),
                child: Text(l10n.highlightCreate),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _NameDialog extends StatefulWidget {
  const _NameDialog({required this.title, required this.initial});

  final String title;
  final String initial;

  @override
  State<_NameDialog> createState() => _NameDialogState();
}

class _NameDialogState extends State<_NameDialog> {
  late final _controller = TextEditingController(text: widget.initial);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final value = _controller.text.trim();
    return AlertDialog(
      title: Text(widget.title),
      content: TextField(
        controller: _controller,
        autofocus: true,
        maxLength: 40,
        decoration: InputDecoration(
          labelText: l10n.highlightName,
          errorText: value.isEmpty ? l10n.highlightNameRequired : null,
        ),
        onChanged: (_) => setState(() {}),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l10n.actionCancel),
        ),
        FilledButton(
          onPressed: value.isEmpty
              ? null
              : () => Navigator.of(context).pop(value),
          child: Text(l10n.actionSave),
        ),
      ],
    );
  }
}

/// The stories in one highlight, to take out or make the cover.
class _HighlightStoriesSheet extends StatefulWidget {
  const _HighlightStoriesSheet({required this.highlight, required this.scope});

  final StoryHighlight highlight;
  final SensitiveActionScope scope;

  @override
  State<_HighlightStoriesSheet> createState() => _HighlightStoriesSheetState();
}

class _HighlightStoriesSheetState extends State<_HighlightStoriesSheet> {
  List<Story>? _stories;
  String? _coverId;
  Object? _error;
  bool _busy = false;
  int _loadSequence = 0;
  bool get _current => mounted && widget.scope.current;

  @override
  void initState() {
    super.initState();
    _coverId = widget.highlight.coverStoryId;
    _load();
  }

  Future<void> _load() async {
    if (!_current) return;
    final sequence = ++_loadSequence;
    setState(() => _error = null);
    try {
      final detail = await widget.scope.services.stories.ownHighlight(
        widget.highlight.id,
        owner: widget.scope.actor!,
      );
      if (!_current || sequence != _loadSequence) return;
      setState(() {
        _stories = detail.stories;
        _coverId = detail.highlight.coverStoryId;
      });
    } catch (error) {
      if (_current && sequence == _loadSequence) setState(() => _error = error);
    }
  }

  Future<void> _run(Future<void> Function() action, String done) async {
    if (_busy || !_current) return;
    setState(() => _busy = true);
    try {
      await action();
      if (!_current) return;
      await _load();
      if (mounted && _current) showMessage(context, done);
    } catch (error) {
      if (mounted && _current) {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (_current) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final service = widget.scope.services.stories;
    final stories = _stories;
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.of(context).size.height * 0.8,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.all(Space.x16),
              child: Text(
                widget.highlight.title,
                style: Theme.of(context).textTheme.titleMedium,
              ),
            ),
            if (_error != null)
              ErrorStateView(error: _error!, onRetry: _load)
            else if (stories == null)
              const Padding(
                padding: EdgeInsets.all(Space.x32),
                child: LoadingState(),
              )
            else if (stories.isEmpty)
              Padding(
                padding: const EdgeInsets.all(Space.x24),
                child: Text(l10n.highlightEmpty, textAlign: TextAlign.center),
              )
            else
              Flexible(
                child: ListView(
                  shrinkWrap: true,
                  children: [
                    for (final story in stories)
                      ListTile(
                        leading: StoryThumbnail(
                          media: story.media,
                          background: story.background,
                          kind: story.kind,
                          size: 36,
                        ),
                        title: Text(
                          DateFormat.yMMMd(
                            Localizations.localeOf(context).toLanguageTag(),
                          ).format(story.createdAt.toLocal()),
                        ),
                        subtitle: _coverId == story.id
                            ? Text(l10n.highlightIsCover)
                            : null,
                        trailing: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            if (_coverId != story.id)
                              IconButton(
                                tooltip: l10n.highlightMakeCover,
                                icon: const Icon(Icons.photo_outlined),
                                onPressed: _busy
                                    ? null
                                    : () => _run(() async {
                                        await service.updateHighlight(
                                          widget.highlight.id,
                                          owner: widget.scope.actor!,
                                          coverStoryId: story.id,
                                        );
                                      }, l10n.highlightSaved),
                              ),
                            IconButton(
                              tooltip: l10n.highlightRemoveStory,
                              icon: const Icon(Icons.remove_circle_outline),
                              onPressed: _busy
                                  ? null
                                  : () => _run(() async {
                                      await service.removeFromHighlight(
                                        widget.highlight.id,
                                        story.id,
                                      );
                                    }, l10n.highlightRemoved),
                            ),
                          ],
                        ),
                      ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}
