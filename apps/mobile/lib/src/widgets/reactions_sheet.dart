import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../core/api_exception.dart';
import '../l10n/generated/app_localizations.dart';
import '../models/comment.dart';
import '../models/cursor_page.dart';
import '../models/user_summary.dart';
import '../services/services.dart';
import '../theme/theme.dart';
import '../theme/tokens.dart';
import 'avatar.dart';
import 'reaction_bar.dart';
import 'states.dart';

/// "Who reacted", tabbed by reaction type: `GET /reactions/{type}/{id}` for the per-type counts, then
/// `GET /reactions/{type}/{id}/actors/page?type=&cursor=` per tab, a page at a time, each page hydrated
/// through `GET /users/summaries`.
///
/// The actors endpoint answers ids only, and the summaries endpoint silently withholds anybody the viewer
/// may not see. So a tab can resolve fewer people than it has ids, and the sheet says how many were not
/// shown rather than presenting a shorter list as the whole answer.
Future<void> showReactionsSheet(
  BuildContext context, {
  required String targetType,
  required String targetId,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    builder: (context) => FractionallySizedBox(
      heightFactor: 0.7,
      child: ReactionsSheet(targetType: targetType, targetId: targetId),
    ),
  );
}

class ReactionsSheet extends StatefulWidget {
  const ReactionsSheet({
    super.key,
    required this.targetType,
    required this.targetId,
  });

  final String targetType;
  final String targetId;

  @override
  State<ReactionsSheet> createState() => _ReactionsSheetState();
}

class _ReactionsSheetState extends State<ReactionsSheet> {
  ReactionSummary? _summary;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final summary = await NexoraScope.of(context).reactions.summary(
        targetType: widget.targetType,
        targetId: widget.targetId,
      );
      if (mounted) setState(() => _summary = summary);
    } catch (error) {
      if (mounted) setState(() => _error = error);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final summary = _summary;
    if (_error != null) return ErrorStateView(error: _error!, onRetry: _load);
    if (summary == null) return const LoadingState();

    // Only types somebody actually used get a tab; six empty tabs would be six dead ends.
    final types =
        summary.byType.entries.where((entry) => entry.value > 0).toList()
          ..sort((a, b) => b.value.compareTo(a.value));
    if (types.isEmpty) {
      return EmptyStateView(
        icon: Icons.emoji_emotions_outlined,
        title: l10n.reactionsEmpty,
        message: l10n.reactionsEmptyBody,
      );
    }

    return DefaultTabController(
      length: types.length + 1,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(
              Space.x16,
              Space.x16,
              Space.x16,
              0,
            ),
            child: Semantics(
              header: true,
              child: Text(
                l10n.reactionsSheetTitle,
                style: Theme.of(context).textTheme.titleMedium,
              ),
            ),
          ),
          TabBar(
            isScrollable: true,
            tabAlignment: TabAlignment.start,
            tabs: [
              Tab(text: l10n.reactionsTab(l10n.reactionsAll, summary.total)),
              for (final entry in types)
                Tab(
                  icon: Icon(
                    ReactionVisuals.icon(entry.key),
                    size: 18,
                    color: ReactionVisuals.colour(context, entry.key),
                  ),
                  text: l10n.reactionsTab(
                    ReactionVisuals.label(l10n, entry.key),
                    entry.value,
                  ),
                ),
            ],
          ),
          Expanded(
            child: TabBarView(
              children: [
                _ActorList(
                  targetType: widget.targetType,
                  targetId: widget.targetId,
                ),
                for (final entry in types)
                  _ActorList(
                    targetType: widget.targetType,
                    targetId: widget.targetId,
                    type: entry.key,
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _ActorList extends StatefulWidget {
  const _ActorList({
    required this.targetType,
    required this.targetId,
    this.type,
  });

  final String targetType;
  final String targetId;
  final String? type;

  @override
  State<_ActorList> createState() => _ActorListState();
}

class _ActorListState extends State<_ActorList>
    with AutomaticKeepAliveClientMixin {
  final _scroll = ScrollController();
  final List<(ReactionActor, UserSummary)> _people = [];
  int _withheld = 0;

  /// From the first page only: the server fills it there and sends null after. Null is "not provided",
  /// never zero.
  int? _totalCount;
  String? _cursor;
  bool _loadedFirst = false;
  bool _loadingMore = false;
  Object? _error;
  Object? _pageError;
  bool _needsReload = false;

  bool get _hasMore => _cursor != null;

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(_onScroll);
    _loadFirst();
  }

  @override
  void dispose() {
    _scroll
      ..removeListener(_onScroll)
      ..dispose();
    super.dispose();
  }

  void _onScroll() {
    if (!_scroll.hasClients) return;
    final position = _scroll.position;
    if (position.pixels >= position.maxScrollExtent - 200) _loadMore();
  }

  /// Fetches one page and hydrates it, in the server's order (newest first).
  Future<(CursorPage<ReactionActor>, List<(ReactionActor, UserSummary)>)>
  _fetch(String? cursor) async {
    final services = NexoraScope.of(context);
    final page = await services.reactions.actorsPage(
      targetType: widget.targetType,
      targetId: widget.targetId,
      type: widget.type,
      cursor: cursor,
    );
    final resolved = await services.profiles.summaries(
      page.items.map((actor) => actor.userId),
    );
    final people = [
      for (final actor in page.items)
        if (resolved[actor.userId] case final person?) (actor, person),
    ];
    return (page, people);
  }

  Future<void> _loadFirst() async {
    setState(() {
      _error = null;
      _loadedFirst = false;
    });
    try {
      final (page, people) = await _fetch(null);
      if (!mounted) return;
      setState(() {
        _people
          ..clear()
          ..addAll(people);
        _withheld = page.items.length - people.length;
        _totalCount = page.totalCount;
        _cursor = page.nextCursor;
        _loadedFirst = true;
      });
    } catch (error) {
      if (mounted) setState(() => _error = error);
    }
  }

  Future<void> _loadMore() async {
    final cursor = _cursor;
    if (cursor == null || _loadingMore || !_loadedFirst || _pageError != null) {
      return;
    }
    setState(() => _loadingMore = true);
    try {
      final (page, people) = await _fetch(cursor);
      if (!mounted) return;
      setState(() {
        _people.addAll(people);
        _withheld += page.items.length - people.length;
        _totalCount = page.totalCount ?? _totalCount;
        _cursor = page.nextCursor;
        _loadingMore = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loadingMore = false;
        _pageError = error;
        if (error is ApiException &&
            error.status == 400 &&
            error.code == 'INVALID_CURSOR') {
          // Never retry a token the native endpoint definitively rejected.
          _cursor = null;
          _needsReload = true;
        }
      });
    }
  }

  /// Keep the prior visible rows while explicitly replacing this tab's
  /// window. A failed refresh leaves the reload action (not a false end).
  Future<void> _restartPage() async {
    if (!_needsReload || _loadingMore) return;
    setState(() => _loadingMore = true);
    try {
      final (page, people) = await _fetch(null);
      if (!mounted) return;
      setState(() {
        _people
          ..clear()
          ..addAll(people);
        _withheld = page.items.length - people.length;
        _totalCount = page.totalCount;
        _cursor = page.nextCursor;
        _needsReload = false;
        _pageError = null;
        _loadingMore = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loadingMore = false;
        _pageError = error;
      });
    }
  }

  void _retryPage() {
    setState(() => _pageError = null);
    _loadMore();
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final l10n = L10n.of(context);
    final colors = context.colors;
    if (_error != null) {
      return ErrorStateView(error: _error!, onRetry: _loadFirst);
    }
    if (!_loadedFirst) return const LoadingState();
    final total = _totalCount;
    if (_people.isEmpty && _withheld == 0 && !_hasMore && !_needsReload) {
      return EmptyStateView(
        icon: Icons.emoji_emotions_outlined,
        title: l10n.reactionsEmpty,
        message: l10n.reactionsEmptyBody,
      );
    }
    return ListView(
      controller: _scroll,
      children: [
        if (total != null)
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(
              Space.x16,
              Space.x12,
              Space.x16,
              Space.x4,
            ),
            child: Text(
              l10n.reactionsTotalCount(total),
              key: const Key('reactions-total'),
              style: TextStyle(color: colors.textMuted, fontSize: 12),
            ),
          ),
        for (final (actor, person) in _people)
          ListTile(
            minTileHeight: 56,
            leading: Avatar(label: person.title, seed: person.userId),
            title: Text(person.title),
            subtitle: person.handle == null ? null : Text('@${person.handle}'),
            // On the "All" tab the row says which reaction it was; a type tab already does.
            trailing: widget.type == null && actor.reactionType.isNotEmpty
                ? Icon(
                    ReactionVisuals.icon(actor.reactionType),
                    size: 18,
                    color: ReactionVisuals.colour(context, actor.reactionType),
                    semanticLabel: ReactionVisuals.label(
                      l10n,
                      actor.reactionType,
                    ),
                  )
                : null,
            onTap: () {
              Navigator.of(context).pop();
              context.push('/u/${person.handle ?? person.userId}');
            },
          ),
        if (_withheld > 0)
          Padding(
            padding: const EdgeInsets.all(Space.x16),
            child: Text(
              l10n.reactionsWithheld(_withheld),
              style: TextStyle(color: colors.textMuted, fontSize: 12),
            ),
          ),
        if (_needsReload && !_loadingMore)
          Padding(
            padding: const EdgeInsets.all(Space.x16),
            child: Column(
              children: [
                Text(describeError(_pageError!), textAlign: TextAlign.center),
                TextButton.icon(
                  key: const Key('reactions-reload'),
                  onPressed: _restartPage,
                  icon: const Icon(Icons.refresh),
                  label: Text(l10n.communityOwnPendingRefresh),
                ),
              ],
            ),
          )
        else if (_hasMore && !_loadingMore && _pageError == null)
          Center(
            child: TextButton(
              key: const Key('reactions-load-more'),
              onPressed: _loadMore,
              child: Text(l10n.reactionsLoadMore),
            ),
          )
        else
          PaginationFooter(
            isLoading: _loadingMore,
            error: _pageError,
            onRetry: _retryPage,
            hasMore: _hasMore,
            endLabel: l10n.reactionsEnd,
          ),
      ],
    );
  }
}
