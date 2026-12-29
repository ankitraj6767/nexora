import 'package:flutter/material.dart';

import 'states.dart';

/// One page of results and the cursor for the next, whatever shape the endpoint used.
///
/// Deliberately generic over the cursor type: some endpoints page on an opaque string, others on the
/// last row's own timestamp. Both are just "what to pass next", so the loader owns the difference and
/// the list widget never has to know.
class PageResult<T> {
  const PageResult(this.items, {this.nextCursor});

  final List<T> items;

  /// Null means the list has ended. **A short page does not mean the end** — the privacy gate trims
  /// candidates during hydration, so a page can be shorter than the limit and still have more behind it.
  final Object? nextCursor;
}

/// A paginated list with every state the brief requires, implemented once.
///
/// Written as one widget rather than copied into twenty screens because the states that get dropped are
/// always the same ones — the pagination-failure retry row and the distinction between "empty" and
/// "failed to load" — and dropping them is invisible until a user is on a bad connection.
///
/// The states it guarantees:
///  - **skeleton** on first load, not a spinner, so the scroll extent does not jump;
///  - **empty** distinct from **error**, because "there is nothing" and "we could not find out" need
///    different words and different affordances;
///  - **offline** as a distinct error presentation, from the API client's own network signal;
///  - **pull to refresh**, which never blanks a list that already has content;
///  - **pagination retry**, so a failed next page says so instead of looking like the end.
class PagedListView<T> extends StatefulWidget {
  const PagedListView({
    super.key,
    required this.loader,
    required this.itemBuilder,
    required this.emptyTitle,
    required this.emptyMessage,
    this.emptyIcon = Icons.inbox_outlined,
    this.emptyAction,
    this.header,
    this.scrollHeader = false,
    this.loadedFilter,
    this.loadedFilterEmptyMessage,
    this.separator,
    this.pageSize = 20,
    this.controller,
    this.padding,
    this.endLabel,
    this.physics,
    this.onLoaded,
    this.emptyContinuationLabel,
    this.restartPageOnError,
    this.restartPageLabel,
  }) : assert(
         loadedFilter == null ||
             (!scrollHeader &&
                 loadedFilterEmptyMessage != null &&
                 emptyContinuationLabel != null),
       );

  /// Loads one page. Receives the cursor from the previous page, or null for the first.
  final Future<PageResult<T>> Function(Object? cursor) loader;

  final Widget Function(BuildContext context, T item, int index) itemBuilder;

  final String emptyTitle;
  final String emptyMessage;
  final IconData emptyIcon;
  final Widget? emptyAction;

  /// Pinned above the list and shown even when the list is empty, so a tray or a filter row does not
  /// disappear exactly when the user needs it to get out of an empty state.
  final Widget? header;

  /// Opt in when the header itself can exceed a small viewport. It then
  /// scrolls with the list rather than consuming all available height.
  final bool scrollHeader;

  /// Optional local display predicate for the existing pinned-header list.
  /// It never changes accumulated rows or the server cursor. While active,
  /// only the explicit continuation action requests another page.
  final bool Function(T)? loadedFilter;
  final String? loadedFilterEmptyMessage;

  final Widget? separator;
  final int pageSize;
  final ScrollController? controller;
  final EdgeInsets? padding;

  /// Shown once the list has ended, when there is something worth saying.
  final String? endLabel;

  /// Opt-in explicit continuation for privacy-filtered empty/short pages.
  final String? emptyContinuationLabel;

  /// Optional endpoint-specific invalid-cursor recovery. Once matched, the
  /// rejected continuation is never retried; only a fresh first page clears
  /// the latch. Other callers retain their original same-page retry behavior.
  final bool Function(Object error)? restartPageOnError;
  final String? restartPageLabel;

  final ScrollPhysics? physics;

  /// Called after each successful load, with the full accumulated list. Used for caching a first page.
  final void Function(List<T> items, bool isFirstPage)? onLoaded;

  @override
  State<PagedListView<T>> createState() => PagedListViewState<T>();
}

class PagedListViewState<T> extends State<PagedListView<T>> {
  final List<T> _items = [];
  late final ScrollController _scrollController =
      widget.controller ?? ScrollController();

  Object? _cursor;
  int _pageGeneration = 0;
  bool _hasMore = true;
  bool _loadingFirst = true;
  bool _loadingMore = false;
  Object? _firstError;
  Object? _pageError;
  bool _restartRequired = false;

  List<T> get items => List.unmodifiable(_items);

  @override
  void initState() {
    super.initState();
    _scrollController.addListener(_onScroll);
    _loadFirst();
  }

  @override
  void dispose() {
    _scrollController.removeListener(_onScroll);
    if (widget.controller == null) _scrollController.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (widget.loadedFilter != null || !_scrollController.hasClients) return;
    final position = _scrollController.position;
    // 600px of runway rather than "at the bottom": on a fast scroll, waiting for the edge produces a
    // visible stall at the end of every page.
    if (position.pixels >= position.maxScrollExtent - 600) {
      _loadMore();
    }
  }

  // A successfully replaced first page starts a new cursor chain. Any pending
  // older page belongs to the previous list, even if the cursor value repeats.
  void _replaceFirstPage(PageResult<T> page) {
    _pageGeneration++;
    _items
      ..clear()
      ..addAll(page.items);
    _cursor = page.nextCursor;
    _hasMore = page.nextCursor != null;
    _loadingMore = false;
    _pageError = null;
    _restartRequired = false;
  }

  Future<void> _loadFirst() async {
    setState(() {
      _loadingFirst = true;
      _firstError = null;
    });
    try {
      final page = await widget.loader(null);
      if (!mounted) return;
      setState(() {
        _replaceFirstPage(page);
        _loadingFirst = false;
      });
      widget.onLoaded?.call(List.unmodifiable(_items), true);
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loadingFirst = false;
        _firstError = error;
      });
    }
  }

  Future<void> _loadMore() async {
    if (_loadingMore || !_hasMore || _loadingFirst || _pageError != null) {
      return;
    }
    final generation = _pageGeneration;
    final cursor = _cursor;
    setState(() => _loadingMore = true);
    try {
      final page = await widget.loader(cursor);
      if (!mounted || generation != _pageGeneration) return;
      setState(() {
        _items.addAll(page.items);
        _cursor = page.nextCursor;
        _hasMore = page.nextCursor != null;
        _loadingMore = false;
      });
      widget.onLoaded?.call(List.unmodifiable(_items), false);
    } catch (error) {
      if (!mounted || generation != _pageGeneration) return;
      // Held rather than shown as a snackbar, so the retry lives at the point of failure — the bottom of
      // the list — where the user is already looking.
      setState(() {
        _loadingMore = false;
        _pageError = error;
        _restartRequired = widget.restartPageOnError?.call(error) == true;
      });
    }
  }

  void _retryPage() {
    if (_restartRequired) {
      _restartFromFirstPage();
      return;
    }
    setState(() => _pageError = null);
    _loadMore();
  }

  Future<void> _restartFromFirstPage() async {
    if (_loadingMore || _loadingFirst || !_restartRequired) return;
    final generation = ++_pageGeneration;
    setState(() => _loadingMore = true);
    try {
      final page = await widget.loader(null);
      if (!mounted || generation != _pageGeneration) return;
      setState(() {
        _replaceFirstPage(page);
        _firstError = null;
      });
      widget.onLoaded?.call(List.unmodifiable(_items), true);
    } catch (error) {
      if (!mounted || generation != _pageGeneration) return;
      // A transient first-page failure is not permission to replay a known
      // rejected cursor, nor evidence that the current list ended.
      setState(() {
        _loadingMore = false;
        _pageError = error;
        _restartRequired = true;
      });
    }
  }

  Widget _paginationFooter() {
    if (_restartRequired &&
        !_loadingMore &&
        _pageError != null &&
        widget.restartPageLabel != null) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 16, horizontal: 16),
        child: Center(
          child: TextButton.icon(
            onPressed: _retryPage,
            icon: const Icon(Icons.refresh, size: 18),
            label: Text(widget.restartPageLabel!),
          ),
        ),
      );
    }
    return PaginationFooter(
      isLoading: _loadingMore,
      error: _pageError,
      onRetry: _retryPage,
      hasMore: _hasMore,
      endLabel: widget.endLabel,
    );
  }

  /// Reloads from the first page. Safe to call from a parent via the state key.
  Future<void> refresh() async {
    try {
      final page = await widget.loader(null);
      if (!mounted) return;
      setState(() {
        _replaceFirstPage(page);
        _firstError = null;
      });
      widget.onLoaded?.call(List.unmodifiable(_items), true);
    } catch (_) {
      // A failed pull-to-refresh deliberately leaves the existing list alone. Blanking content the user
      // can already read, because a refresh failed, is strictly worse than showing slightly stale rows.
      if (mounted && _items.isEmpty) setState(() {});
    }
  }

  /// Removes an item locally — for a post that was deleted, hidden, or whose author was blocked.
  void removeAt(int index) {
    if (index < 0 || index >= _items.length) return;
    setState(() => _items.removeAt(index));
  }

  void removeWhere(bool Function(T item) test) {
    setState(() => _items.removeWhere(test));
  }

  /// Swaps one item for a newer copy of itself — for a post the author just edited, so scrolling it off
  /// screen and back does not resurrect the old text from the list's own copy.
  void replaceWhere(bool Function(T item) test, T replacement) {
    final index = _items.indexWhere(test);
    if (index < 0) return;
    setState(() => _items[index] = replacement);
  }

  /// Inserts at the top — for a post the user just composed.
  void prepend(T item) {
    setState(() => _items.insert(0, item));
  }

  Widget _scrollableHeader(Widget header) {
    final separator = widget.separator;
    final lastIndex = _items.length * (separator == null ? 1 : 2);
    final slivers = <Widget>[
      SliverToBoxAdapter(child: header),
      if (_loadingFirst && _items.isEmpty)
        const SliverFillRemaining(child: SkeletonFeed())
      else if (_firstError != null && _items.isEmpty)
        SliverFillRemaining(
          hasScrollBody: false,
          child: ErrorStateView(error: _firstError!, onRetry: _loadFirst),
        )
      else if (_items.isEmpty &&
          _hasMore &&
          widget.emptyContinuationLabel != null)
        SliverToBoxAdapter(
          child: _loadingMore || _pageError != null
              ? _paginationFooter()
              : Center(
                  child: TextButton(
                    onPressed: _loadMore,
                    child: Text(widget.emptyContinuationLabel!),
                  ),
                ),
        )
      else if (_items.isEmpty)
        SliverFillRemaining(
          hasScrollBody: false,
          child: EmptyStateView(
            title: widget.emptyTitle,
            message: widget.emptyMessage,
            icon: widget.emptyIcon,
            action: widget.emptyAction,
          ),
        )
      else
        SliverPadding(
          padding: widget.padding ?? EdgeInsets.zero,
          sliver: SliverList.builder(
            itemCount: lastIndex + 1,
            itemBuilder: (context, index) {
              if (index == lastIndex) {
                if (widget.emptyContinuationLabel != null &&
                    _hasMore &&
                    !_loadingMore &&
                    _pageError == null) {
                  return Center(
                    child: TextButton(
                      onPressed: _loadMore,
                      child: Text(widget.emptyContinuationLabel!),
                    ),
                  );
                }
                return _paginationFooter();
              }
              if (separator != null) {
                if (index.isOdd) return separator;
                final itemIndex = index ~/ 2;
                return widget.itemBuilder(
                  context,
                  _items[itemIndex],
                  itemIndex,
                );
              }
              return widget.itemBuilder(context, _items[index], index);
            },
          ),
        ),
    ];
    final scroll = CustomScrollView(
      controller: _scrollController,
      physics: widget.physics ?? const AlwaysScrollableScrollPhysics(),
      slivers: slivers,
    );
    if (_loadingFirst && _items.isEmpty ||
        _firstError != null && _items.isEmpty) {
      return scroll;
    }
    return RefreshIndicator(onRefresh: refresh, child: scroll);
  }

  Widget _loadedFilteredList(Widget? header, bool Function(T) filter) {
    final visible = _items.where(filter).toList(growable: false);
    final separator = widget.separator;
    final last = visible.length * (separator == null ? 1 : 2);
    Widget footer() {
      if (_hasMore && !_loadingMore && _pageError == null) {
        return Center(
          child: TextButton(
            onPressed: _loadMore,
            child: Text(widget.emptyContinuationLabel!),
          ),
        );
      }
      return _paginationFooter();
    }

    return RefreshIndicator(
      onRefresh: refresh,
      child: Column(
        children: [
          ?header,
          Expanded(
            child: ListView.builder(
              controller: _scrollController,
              physics: widget.physics ?? const AlwaysScrollableScrollPhysics(),
              padding: widget.padding ?? EdgeInsets.zero,
              itemCount: visible.isEmpty ? 2 : last + 1,
              itemBuilder: (context, index) {
                if (visible.isEmpty) {
                  if (index == 0) {
                    return Padding(
                      padding: const EdgeInsets.all(16),
                      child: Text(
                        widget.loadedFilterEmptyMessage!,
                        textAlign: TextAlign.center,
                      ),
                    );
                  }
                  return _hasMore || _loadingMore || _pageError != null
                      ? footer()
                      : const SizedBox.shrink();
                }
                if (index == last) return footer();
                if (separator != null && index.isOdd) return separator;
                final itemIndex = separator == null ? index : index ~/ 2;
                return widget.itemBuilder(
                  context,
                  visible[itemIndex],
                  itemIndex,
                );
              },
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final header = widget.header;
    if (widget.scrollHeader && header != null) {
      return _scrollableHeader(header);
    }

    if (_loadingFirst && _items.isEmpty) {
      return Column(
        children: [
          ?header,
          const Expanded(child: SkeletonFeed()),
        ],
      );
    }

    if (_firstError != null && _items.isEmpty) {
      return Column(
        children: [
          ?header,
          Expanded(
            child: ErrorStateView(error: _firstError!, onRetry: _loadFirst),
          ),
        ],
      );
    }

    final filter = widget.loadedFilter;
    if (filter != null) {
      return _loadedFilteredList(header, filter);
    }

    if (_items.isEmpty && _hasMore && widget.emptyContinuationLabel != null) {
      return RefreshIndicator(
        onRefresh: refresh,
        child: Column(
          children: [
            ?header,
            Expanded(
              child: ListView(
                controller: _scrollController,
                physics: const AlwaysScrollableScrollPhysics(),
                children: [
                  if (_loadingMore || _pageError != null)
                    _paginationFooter()
                  else
                    Center(
                      child: TextButton(
                        onPressed: _loadMore,
                        child: Text(widget.emptyContinuationLabel!),
                      ),
                    ),
                ],
              ),
            ),
          ],
        ),
      );
    }

    if (_items.isEmpty) {
      return RefreshIndicator(
        onRefresh: refresh,
        child: Column(
          children: [
            ?header,
            Expanded(
              child: LayoutBuilder(
                builder: (context, constraints) => SingleChildScrollView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  child: ConstrainedBox(
                    constraints: BoxConstraints(
                      minHeight: constraints.maxHeight,
                    ),
                    child: EmptyStateView(
                      title: widget.emptyTitle,
                      message: widget.emptyMessage,
                      icon: widget.emptyIcon,
                      action: widget.emptyAction,
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
      );
    }

    final separator = widget.separator;

    return RefreshIndicator(
      onRefresh: refresh,
      child: Column(
        children: [
          ?header,
          Expanded(
            child: ListView.builder(
              controller: _scrollController,
              physics: widget.physics ?? const AlwaysScrollableScrollPhysics(),
              padding: widget.padding ?? EdgeInsets.zero,
              // +1 for the footer, which carries the next-page spinner, the retry row, or the end label.
              itemCount: _items.length * (separator == null ? 1 : 2) + 1,
              itemBuilder: (context, index) {
                final lastIndex = _items.length * (separator == null ? 1 : 2);
                if (index == lastIndex) {
                  if (widget.emptyContinuationLabel != null &&
                      _hasMore &&
                      !_loadingMore &&
                      _pageError == null) {
                    return Center(
                      child: TextButton(
                        onPressed: _loadMore,
                        child: Text(widget.emptyContinuationLabel!),
                      ),
                    );
                  }
                  return _paginationFooter();
                }
                if (separator != null) {
                  if (index.isOdd) return separator;
                  final itemIndex = index ~/ 2;
                  return widget.itemBuilder(
                    context,
                    _items[itemIndex],
                    itemIndex,
                  );
                }
                return widget.itemBuilder(context, _items[index], index);
              },
            ),
          ),
        ],
      ),
    );
  }
}
