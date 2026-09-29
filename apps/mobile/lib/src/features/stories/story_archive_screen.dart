import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/story.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';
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

  @override
  void initState() {
    super.initState();
    _loadArchive();
    _loadHighlights();
  }

  String? get _meId => NexoraScope.of(context).session.me?.userId;

  Future<void> _loadArchive() async {
    setState(() {
      _loading = true;
      _error = null;
      _moreError = null;
    });
    try {
      final page = await NexoraScope.of(context).stories.archivePage();
      if (!mounted) return;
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
      if (!mounted) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _loadMore() async {
    if (_loadingMore || !_hasMore || _cursor == null) return;
    setState(() {
      _loadingMore = true;
      _moreError = null;
    });
    try {
      final page = await NexoraScope.of(context).stories.archivePage(cursor: _cursor);
      if (!mounted) return;
      setState(() {
        final known = _stories.map((story) => story.id).toSet();
        _stories.addAll(page.items.where((story) => !known.contains(story.id)));
        _cursor = page.nextCursor;
        _hasMore = page.hasMore;
        _loadingMore = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _moreError = error;
        _loadingMore = false;
      });
    }
  }

  Future<void> _loadHighlights() async {
    final me = _meId;
    if (me == null) return;
    setState(() {
      _highlightsLoading = true;
      _highlightsError = null;
    });
    try {
      final highlights = await NexoraScope.of(context).stories.highlights(me);
      if (!mounted) return;
      setState(() {
        _highlights = highlights;
        _highlightsLoading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _highlightsError = error;
        _highlightsLoading = false;
      });
    }
  }

  /// Runs one highlight write with the screen marked busy, reporting the outcome.
  Future<bool> _write(Future<void> Function() action, String done) async {
    if (_busy) return false;
    setState(() => _busy = true);
    try {
      await action();
      if (mounted) showMessage(context, done);
      return true;
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
      return false;
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  // ---------------------------------------------------------- add to highlight

  /// Selected stories in the order they were posted, which is the order a highlight plays them in.
  List<String> get _selectedInPlayOrder {
    final chosen = _stories.where((story) => _selected.contains(story.id)).toList()
      ..sort((a, b) => a.createdAt.compareTo(b.createdAt));
    return chosen.map((story) => story.id).toList();
  }

  Future<void> _addSelected() async {
    final l10n = L10n.of(context);
    final choice = await showModalBottomSheet<_HighlightChoice>(
      context: context,
      isScrollControlled: true,
      builder: (context) => _ChooseHighlightSheet(highlights: _highlights),
    );
    if (choice == null || !mounted) return;
    final service = NexoraScope.of(context).stories;
    final ids = _selectedInPlayOrder;
    final ok = choice.existing != null
        ? await _write(() async {
            for (final id in ids) {
              await service.addToHighlight(choice.existing!.id, id);
            }
          }, l10n.highlightAdded(choice.existing!.title))
        : await _write(() => service.createHighlight(title: choice.newTitle!, storyIds: ids), l10n.highlightCreated);
    if (ok && mounted) {
      setState(_selected.clear);
      _loadHighlights();
    }
  }

  // --------------------------------------------------------- manage highlights

  Future<void> _move(int index, int delta) async {
    final l10n = L10n.of(context);
    final ids = HighlightOrder.move(_highlights.map((h) => h.id).toList(), index, delta);
    final service = NexoraScope.of(context).stories;
    List<StoryHighlight>? reordered;
    final ok = await _write(() async {
      reordered = await service.reorderHighlights(ids);
    }, l10n.highlightSaved);
    if (ok && mounted && reordered != null) setState(() => _highlights = reordered!);
  }

  Future<void> _rename(StoryHighlight highlight) async {
    final l10n = L10n.of(context);
    final title = await showDialog<String>(
      context: context,
      builder: (context) => _NameDialog(title: l10n.highlightRename, initial: highlight.title),
    );
    if (title == null || title == highlight.title || !mounted) return;
    final service = NexoraScope.of(context).stories;
    if (await _write(() => service.updateHighlight(highlight.id, title: title), l10n.highlightSaved)) {
      _loadHighlights();
    }
  }

  Future<void> _delete(StoryHighlight highlight) async {
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: l10n.highlightDeleteTitle,
      message: l10n.highlightDeleteBody,
      confirmLabel: l10n.actionDelete,
      cancelLabel: l10n.actionCancel,
    );
    if (!ok || !mounted) return;
    final service = NexoraScope.of(context).stories;
    if (await _write(() => service.deleteHighlight(highlight.id), l10n.highlightDeleted)) {
      _loadHighlights();
    }
  }

  Future<void> _editStories(StoryHighlight highlight) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (context) => _HighlightStoriesSheet(highlight: highlight),
    );
    if (mounted) _loadHighlights();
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
        body: TabBarView(children: [_archiveTab(context), _highlightsTab(context)]),
      ),
    );
  }

  Widget _archiveTab(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    if (_loading) return const LoadingState();
    if (_error != null) return ErrorStateView(error: _error!, onRetry: _loadArchive);
    if (_stories.isEmpty) {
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
    final dateFormat = DateFormat.yMMMd(Localizations.localeOf(context).toLanguageTag());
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
                    child: Text(l10n.storyArchiveLead, style: TextStyle(color: colors.textMuted, fontSize: 13)),
                  ),
                ),
                SliverPadding(
                  padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                  sliver: SliverGrid(
                    gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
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
                          onTap: () => setState(() {
                            if (!_selected.remove(story.id)) _selected.add(story.id);
                          }),
                          child: Column(
                            children: [
                              Expanded(
                                child: Stack(
                                  fit: StackFit.expand,
                                  children: [
                                    LayoutBuilder(
                                      builder: (context, constraints) => StoryThumbnail(
                                        media: story.media,
                                        background: story.background,
                                        kind: story.kind,
                                        size: constraints.maxWidth,
                                      ),
                                    ),
                                    if (selected)
                                      DecoratedBox(
                                        decoration: BoxDecoration(
                                          borderRadius: BorderRadius.circular(8),
                                          border: Border.all(color: colors.accent, width: 3),
                                        ),
                                      ),
                                    PositionedDirectional(
                                      top: Space.x4,
                                      end: Space.x4,
                                      child: Icon(
                                        selected ? Icons.check_circle : Icons.radio_button_unchecked,
                                        color: selected ? colors.accent : Colors.white,
                                        size: 22,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              const SizedBox(height: Space.x4),
                              Text(date, style: TextStyle(fontSize: 11, color: colors.textMuted)),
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
                            child: OutlinedButton(onPressed: _loadMore, child: Text(l10n.storyArchiveLoadMore)),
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
              padding: const EdgeInsets.symmetric(horizontal: Space.x16, vertical: Space.x8),
              decoration: BoxDecoration(
                color: colors.surfaceRaised,
                border: Border(top: BorderSide(color: colors.border)),
              ),
              child: Row(
                children: [
                  Expanded(child: Text(l10n.storyArchiveSelected(_selected.length))),
                  FilledButton(onPressed: _busy ? null : _addSelected, child: Text(l10n.storyArchiveAddToHighlight)),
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
    if (_highlightsLoading) return const LoadingState();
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
            padding: const EdgeInsets.symmetric(horizontal: Space.x16, vertical: Space.x8),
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
                          Text(highlight.title, style: const TextStyle(fontWeight: FontWeight.w600)),
                          Text(
                            l10n.storyListStoryCount(highlight.storyCount),
                            style: TextStyle(color: colors.textMuted, fontSize: 12),
                          ),
                        ],
                      ),
                    ),
                    IconButton(
                      onPressed: _busy || index == 0 ? null : () => _move(index, -1),
                      icon: const Icon(Icons.arrow_upward),
                      tooltip: l10n.highlightMoveEarlier(highlight.title),
                    ),
                    IconButton(
                      onPressed: _busy || index == _highlights.length - 1 ? null : () => _move(index, 1),
                      icon: const Icon(Icons.arrow_downward),
                      tooltip: l10n.highlightMoveLater(highlight.title),
                    ),
                  ],
                ),
                Wrap(
                  spacing: Space.x4,
                  children: [
                    TextButton(
                      onPressed: () => context.push('/stories/highlights/${Uri.encodeComponent(highlight.id)}'),
                      child: Text(l10n.highlightPlay),
                    ),
                    TextButton(
                      onPressed: _busy ? null : () => _editStories(highlight),
                      child: Text(l10n.highlightEditStories),
                    ),
                    TextButton(onPressed: _busy ? null : () => _rename(highlight), child: Text(l10n.highlightRename)),
                    TextButton(
                      onPressed: _busy ? null : () => _delete(highlight),
                      style: TextButton.styleFrom(foregroundColor: colors.danger),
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
  const _HighlightChoice.existing(StoryHighlight this.existing) : newTitle = null;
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
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: SafeArea(
        child: ListView(
          shrinkWrap: true,
          padding: const EdgeInsets.all(Space.x16),
          children: [
            Text(l10n.highlightChooseTitle, style: Theme.of(context).textTheme.titleMedium),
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
                onTap: () => Navigator.of(context).pop(_HighlightChoice.existing(highlight)),
              ),
            const SizedBox(height: Space.x16),
            Text(l10n.highlightNewTitle, style: const TextStyle(fontWeight: FontWeight.w600)),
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
                    : () => Navigator.of(context).pop(_HighlightChoice.create(_title.text.trim())),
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
        TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(l10n.actionCancel)),
        FilledButton(
          onPressed: value.isEmpty ? null : () => Navigator.of(context).pop(value),
          child: Text(l10n.actionSave),
        ),
      ],
    );
  }
}

/// The stories in one highlight, to take out or make the cover.
class _HighlightStoriesSheet extends StatefulWidget {
  const _HighlightStoriesSheet({required this.highlight});

  final StoryHighlight highlight;

  @override
  State<_HighlightStoriesSheet> createState() => _HighlightStoriesSheetState();
}

class _HighlightStoriesSheetState extends State<_HighlightStoriesSheet> {
  List<Story>? _stories;
  String? _coverId;
  Object? _error;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _coverId = widget.highlight.coverStoryId;
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final detail = await NexoraScope.of(context).stories.highlight(widget.highlight.id);
      if (!mounted) return;
      setState(() {
        _stories = detail.stories;
        _coverId = detail.highlight.coverStoryId;
      });
    } catch (error) {
      if (mounted) setState(() => _error = error);
    }
  }

  Future<void> _run(Future<void> Function() action, String done) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await action();
      if (mounted) showMessage(context, done);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final service = NexoraScope.of(context).stories;
    final stories = _stories;
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.8),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.all(Space.x16),
              child: Text(widget.highlight.title, style: Theme.of(context).textTheme.titleMedium),
            ),
            if (_error != null)
              ErrorStateView(error: _error!, onRetry: _load)
            else if (stories == null)
              const Padding(padding: EdgeInsets.all(Space.x32), child: LoadingState())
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
                        subtitle: _coverId == story.id ? Text(l10n.highlightIsCover) : null,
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
                                        await service.updateHighlight(widget.highlight.id, coverStoryId: story.id);
                                        if (mounted) setState(() => _coverId = story.id);
                                      }, l10n.highlightSaved),
                              ),
                            IconButton(
                              tooltip: l10n.highlightRemoveStory,
                              icon: const Icon(Icons.remove_circle_outline),
                              onPressed: _busy
                                  ? null
                                  : () => _run(() async {
                                      await service.removeFromHighlight(widget.highlight.id, story.id);
                                      if (mounted) {
                                        setState(() => _stories = stories.where((s) => s.id != story.id).toList());
                                      }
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
