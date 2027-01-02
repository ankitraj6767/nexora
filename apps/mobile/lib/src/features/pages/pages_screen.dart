import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../models/cursor_page.dart';
import '../../services/session_controller.dart';
import '../../services/page_service.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/page_profile.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/states.dart';

/// Discover, manage and follow pages with independent current-owner views.
class PagesScreen extends StatefulWidget {
  const PagesScreen({super.key});
  @override
  State<PagesScreen> createState() => _PagesScreenState();
}

typedef _PageListScope = ({String owner, int session, int epoch});

class _PagesScreenState extends State<PagesScreen> {
  final _search = TextEditingController();
  Timer? _debounce;
  String _query = '';
  String? _category;
  bool _pending = false, _categoryPickerOpen = false;
  int _generation = 0, _discoverRevision = 0;
  late final Services _services;
  _PageListScope? _scope;
  StreamSubscription<void>? _changes;
  _PageListScope? _readScope() {
    final owner = _services.session.profileCacheOwner;
    if (owner == null ||
        !_services.api.hasSession ||
        !_services.session.isValidated ||
        _services.session.status != AuthStatus.signedIn) {
      return null;
    }
    return (
      owner: owner,
      session: _services.api.sessionGeneration,
      epoch: _services.api.credentialEpoch,
    );
  }

  bool _current(_PageListScope scope, int generation) =>
      mounted &&
      _scope == scope &&
      _readScope() == scope &&
      _generation == generation;
  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scope = _readScope();
    _services.session.addListener(_syncScope);
    _changes = _services.api.credentialEpochChanges.listen((_) => _syncScope());
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _changes?.cancel();
    _debounce?.cancel();
    _search.dispose();
    super.dispose();
  }

  void _syncScope() {
    if (!mounted) return;
    final scope = _readScope();
    if (scope == _scope) return;
    _debounce?.cancel();
    setState(() {
      _scope = scope;
      _generation++;
      _search.clear();
      _query = '';
      _category = null;
      _discoverRevision++;
      _pending = false;
    });
  }

  void _searchChanged(String value) {
    final scope = _scope, generation = _generation;
    if (scope == null || !_current(scope, generation) || _category != null) {
      return;
    }
    final next = value.trim();
    if (next == _query) return;
    _debounce?.cancel();
    setState(() {
      _query = next;
      _discoverRevision++;
      _pending = next.length >= 2;
    });
    if (next.length < 2) return;
    final revision = _discoverRevision;
    _debounce = Timer(const Duration(milliseconds: 350), () {
      if (_current(scope, generation) &&
          _query == next &&
          _discoverRevision == revision) {
        setState(() => _pending = false);
      }
    });
  }

  Future<void> _pickCategory(_PageListScope scope, int generation) async {
    if (!_current(scope, generation) || _categoryPickerOpen) return;
    final revision = _discoverRevision;
    bool current() =>
        _current(scope, generation) && _discoverRevision == revision;
    _categoryPickerOpen = true;
    String? result;
    try {
      result = await showDialog<String>(
        context: context,
        builder: (context) => _PageCategoryDialog(
          initial: _category,
          services: _services,
          current: current,
        ),
      );
    } finally {
      _categoryPickerOpen = false;
    }
    if (!current() || result == null || result == _category) return;
    _debounce?.cancel();
    setState(() {
      _search.clear();
      _query = '';
      _pending = false;
      _category = result;
      _discoverRevision++;
    });
  }

  void _clearCategory(_PageListScope scope, int generation) {
    if (!_current(scope, generation) || _category == null) return;
    setState(() {
      _category = null;
      _discoverRevision++;
    });
  }

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context),
        scope = _scope,
        generation = _generation,
        revision = _discoverRevision,
        query = _query,
        category = _category;
    final current = scope != null && _current(scope, generation);
    void create() {
      if (current && _current(scope, generation)) context.push('/pages/new');
    }

    return DefaultTabController(
      key: ValueKey(generation),
      length: 3,
      child: Scaffold(
        appBar: AppBar(
          title: Text(l.pagesTitle),
          actions: [
            IconButton(
              onPressed: current ? create : null,
              icon: const Icon(Icons.add),
              tooltip: l.pagesCreate,
            ),
          ],
          bottom: TabBar(
            tabs: [
              Tab(text: l.communitiesDiscover),
              Tab(text: l.eventListTabYours),
              Tab(text: l.feedFollowing),
            ],
          ),
        ),
        body: !current
            ? EmptyStateView(
                title: l.pageListUnavailableTitle,
                message: l.pageListUnavailableBody,
              )
            : TabBarView(
                children: [
                  Column(
                    children: [
                      if (category == null)
                        Padding(
                          padding: const EdgeInsets.all(Space.x12),
                          child: TextField(
                            key: const Key('page-browse-search'),
                            controller: _search,
                            maxLength: 200,
                            onChanged: (value) {
                              if (_current(scope, generation)) {
                                _searchChanged(value);
                              }
                            },
                            decoration: InputDecoration(
                              hintText: l.pageListSearchHint,
                              prefixIcon: const Icon(Icons.search),
                              isDense: true,
                              counterText: '',
                              suffixIcon: query.isEmpty
                                  ? null
                                  : IconButton(
                                      onPressed: () {
                                        if (!_current(scope, generation)) {
                                          return;
                                        }
                                        _search.clear();
                                        _searchChanged('');
                                      },
                                      icon: const Icon(Icons.close),
                                      tooltip: l.messagesSearchClear,
                                    ),
                            ),
                          ),
                        ),
                      Padding(
                        padding: const EdgeInsetsDirectional.fromSTEB(
                          Space.x12,
                          0,
                          Space.x12,
                          Space.x4,
                        ),
                        child: Wrap(
                          crossAxisAlignment: WrapCrossAlignment.center,
                          spacing: Space.x8,
                          children: [
                            TextButton.icon(
                              key: const Key('page-category-picker'),
                              onPressed: () => _pickCategory(scope, generation),
                              icon: const Icon(Icons.filter_alt_outlined),
                              label: Text(l.pageListCategoryFilter),
                            ),
                            if (category != null)
                              InputChip(
                                key: const Key('page-category-applied'),
                                label: Text(
                                  category,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                ),
                                deleteButtonTooltipMessage:
                                    l.pageListCategoryClear,
                                onDeleted: () =>
                                    _clearCategory(scope, generation),
                              ),
                          ],
                        ),
                      ),
                      Expanded(
                        child: _pending
                            ? _pageStatusScroll(const LoadingState())
                            : query.length == 1
                            ? _pageStatusScroll(
                                EmptyStateView(
                                  title: l.communityListSearchMoreTitle,
                                  message: l.pageListSearchHint,
                                  icon: Icons.search,
                                ),
                              )
                            : _PageBrowsePane(
                                key: ValueKey((
                                  generation,
                                  revision,
                                  query,
                                  category,
                                )),
                                owner: scope.owner,
                                scopeCurrent: () =>
                                    _current(scope, generation) &&
                                    _query == query &&
                                    _category == category &&
                                    _discoverRevision == revision,
                                loader: (cursor) => _services.pages.browseExact(
                                  scope.owner,
                                  kind: query.isEmpty ? 'discover' : 'search',
                                  query: query.isEmpty ? null : query,
                                  category: category,
                                  cursor: cursor,
                                ),
                                bounded: query.isNotEmpty,
                                scrollStates: true,
                                emptyTitle: category != null
                                    ? l.pageListCategoryEmptyTitle
                                    : query.isEmpty
                                    ? l.pageListEmptyTitle
                                    : l.pageListNoMatchesTitle,
                                emptyMessage: category != null
                                    ? l.pageListCategoryEmptyBody
                                    : query.isEmpty
                                    ? l.pageListEmptyBody
                                    : l.pageListNoMatchesBody,
                              ),
                      ),
                    ],
                  ),
                  _PageBrowsePane(
                    key: ValueKey('mine-$generation'),
                    owner: scope.owner,
                    scopeCurrent: () => _current(scope, generation),
                    loader: (cursor) => _services.pages.browseExact(
                      scope.owner,
                      kind: 'mine',
                      cursor: cursor,
                    ),
                    bounded: true,
                    emptyTitle: l.pageListMineEmptyTitle,
                    emptyMessage: l.pageListMineEmptyBody,
                    emptyAction: FilledButton(
                      onPressed: create,
                      child: Text(l.pagesCreate),
                    ),
                  ),
                  _PageBrowsePane(
                    key: ValueKey('following-$generation'),
                    owner: scope.owner,
                    scopeCurrent: () => _current(scope, generation),
                    loader: (cursor) => _services.pages.browseExact(
                      scope.owner,
                      kind: 'following',
                      cursor: cursor,
                    ),
                    bounded: true,
                    emptyTitle: l.pageListFollowingEmptyTitle,
                    emptyMessage: l.pageListFollowingEmptyBody,
                  ),
                ],
              ),
      ),
    );
  }
}

/// Local explicit picker; no catalogue or category request before Apply.
class _PageCategoryDialog extends StatefulWidget {
  const _PageCategoryDialog({
    required this.initial,
    required this.services,
    required this.current,
  });
  final String? initial;
  final Services services;
  final bool Function() current;

  @override
  State<_PageCategoryDialog> createState() => _PageCategoryDialogState();
}

class _PageCategoryDialogState extends State<_PageCategoryDialog> {
  late final TextEditingController _input = TextEditingController(
    text: widget.initial ?? '',
  );
  StreamSubscription<void>? _changes;
  bool _retired = false;
  bool get _current => mounted && !_retired && widget.current();

  @override
  void initState() {
    super.initState();
    widget.services.session.addListener(_scopeChanged);
    _changes = widget.services.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
  }

  void _scopeChanged() {
    if (!mounted || _current || _retired) return;
    _retired = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) setState(() {});
    });
    WidgetsBinding.instance.ensureVisualUpdate();
  }

  @override
  void dispose() {
    widget.services.session.removeListener(_scopeChanged);
    _changes?.cancel();
    _input.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context);
    final category = canonicalPageCategory(_input.text);
    final tooLong =
        category != null && category.length > pageCategoryMaxCodeUnits;
    return AlertDialog(
      title: Text(l.pageListCategoryFilter),
      content: !_current
          ? Text(l.deleteAccountScreenSessionChanged)
          : SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(l.pageListCategoryPrompt),
                  const SizedBox(height: Space.x12),
                  TextField(
                    key: const Key('page-category-input'),
                    controller: _input,
                    onChanged: (_) => setState(() {}),
                    decoration: InputDecoration(
                      labelText: l.pageCreateCategoryLabel,
                      errorText: tooLong ? l.pageListCategoryTooLong : null,
                    ),
                  ),
                ],
              ),
            ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l.actionCancel),
        ),
        if (_current)
          FilledButton(
            key: const Key('page-category-apply'),
            onPressed: category == null || tooLong
                ? null
                : () {
                    if (_current) Navigator.of(context).pop(category);
                  },
            child: Text(l.pageListCategoryApply),
          ),
      ],
    );
  }
}

/// The additional Discover control consumes vertical space on small screens.
/// Keep its state copy centred when it fits; otherwise the state itself
/// scrolls. Other shared state customers retain their original layout.
Widget _pageStatusScroll(Widget child) => LayoutBuilder(
  builder: (context, constraints) => SingleChildScrollView(
    child: ConstrainedBox(
      constraints: BoxConstraints(minHeight: constraints.maxHeight),
      child: child,
    ),
  ),
);

class _PageBrowsePane extends StatefulWidget {
  const _PageBrowsePane({
    super.key,
    required this.owner,
    required this.scopeCurrent,
    required this.loader,
    required this.bounded,
    required this.emptyTitle,
    required this.emptyMessage,
    this.emptyAction,
    this.scrollStates = false,
  });
  final String owner, emptyTitle, emptyMessage;
  final bool Function() scopeCurrent;
  final Future<CursorPage<PageProfile>> Function(String?) loader;
  final bool bounded, scrollStates;
  final Widget? emptyAction;
  @override
  State<_PageBrowsePane> createState() => _PageBrowsePaneState();
}

class _PageBrowsePaneState extends State<_PageBrowsePane> {
  List<PageProfile> _rows = const [];
  String? _next;
  final _consumed = <String>{};
  bool _loading = true, _more = false, _restartRequired = false;
  Object? _error, _moreError;
  int _generation = 0;
  bool _current(int generation) =>
      mounted && widget.scopeCurrent() && generation == _generation;
  bool _denied(Object e) =>
      e is ApiException && (e.isForbidden || e.isNotFound);
  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    if (!widget.scopeCurrent()) return;
    final generation = ++_generation;
    setState(() {
      _rows = const [];
      _next = null;
      _consumed.clear();
      _loading = true;
      _more = false;
      _restartRequired = false;
      _error = null;
      _moreError = null;
    });
    try {
      final page = await widget.loader(null);
      if (!_current(generation)) return;
      setState(() {
        _rows = page.items;
        _next = page.nextCursor;
        _loading = false;
      });
    } catch (e) {
      if (_current(generation)) {
        setState(() {
          _loading = false;
          _error = e;
        });
      }
    }
  }

  Future<void> _loadMore() async {
    final cursor = _next, generation = _generation;
    if (cursor == null || _more || _restartRequired || !_current(generation)) {
      return;
    }
    setState(() {
      _more = true;
      _moreError = null;
    });
    try {
      final page = await widget.loader(cursor);
      if (!_current(generation)) return;
      final ids = _rows.map((row) => row.id).toSet();
      if ((page.nextCursor != null && _consumed.contains(page.nextCursor)) ||
          page.items.any((row) => ids.contains(row.id))) {
        throw const FormatException('Unconfirmed page list continuation');
      }
      setState(() {
        _consumed.add(cursor);
        _rows = List.unmodifiable([..._rows, ...page.items]);
        _next = page.nextCursor;
      });
    } catch (e) {
      if (!_current(generation)) return;
      if (_denied(e)) {
        setState(() {
          _rows = const [];
          _next = null;
          _error = e;
        });
      } else if (e is ApiException &&
          e.status == 400 &&
          e.code == 'INVALID_CURSOR') {
        // The server has rejected this exact signed position. Do not retry
        // it or turn it into an empty/end-of-list receipt. The current owner
        // can explicitly restart the same tab/query from its first page.
        setState(() {
          _next = null;
          _restartRequired = true;
          _moreError = null;
        });
      } else {
        setState(() => _moreError = e);
      }
    } finally {
      if (_current(generation)) setState(() => _more = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context), generation = _generation;
    Widget status(Widget child) =>
        widget.scrollStates ? _pageStatusScroll(child) : child;
    if (_loading) return status(const LoadingState());
    if (_error != null) {
      return status(ErrorStateView(error: _error!, onRetry: _load));
    }
    if (_rows.isEmpty && _next == null && !_restartRequired) {
      return status(
        EmptyStateView(
          title: widget.emptyTitle,
          message: widget.emptyMessage,
          icon: Icons.flag_outlined,
          action:
              widget.emptyAction ??
              OutlinedButton(onPressed: _load, child: Text(l.actionRetry)),
        ),
      );
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          if (widget.bounded)
            Padding(
              padding: const EdgeInsets.all(Space.x12),
              child: Text(l.pageListBoundedWindow),
            ),
          for (final row in _rows)
            PageTile(
              page: row,
              currentOwner: widget.owner,
              scopeCurrent: () => _current(generation) && _rows.contains(row),
            ),
          if (_restartRequired)
            Padding(
              padding: const EdgeInsets.all(Space.x16),
              child: OutlinedButton(
                key: const Key('page-list-reload-first'),
                onPressed: _more ? null : _load,
                child: Text(l.pageListReloadPages),
              ),
            )
          else if (_next != null)
            Padding(
              padding: const EdgeInsets.all(Space.x16),
              child: OutlinedButton(
                key: const Key('page-list-load-more'),
                onPressed: _more ? null : _loadMore,
                child: Text(
                  _moreError != null
                      ? l.stateLoadMoreFailed
                      : l.pageListLoadMore,
                ),
              ),
            ),
          if (_more) const LoadingState(),
        ],
      ),
    );
  }
}

/// One page in a list.
class PageTile extends StatelessWidget {
  const PageTile({
    super.key,
    required this.page,
    this.currentOwner,
    this.scopeCurrent,
  });

  final PageProfile page;
  final String? currentOwner;
  final bool Function()? scopeCurrent;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return ListTile(
      onTap: () {
        if (scopeCurrent?.call() == false) return;
        context.push('/pages/${page.id}');
      },
      leading: Container(
        width: 44,
        height: 44,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: colors.surfaceSunken,
          borderRadius: BorderRadius.circular(Radii.md),
        ),
        child: Icon(Icons.flag_outlined, size: 20, color: colors.textMuted),
      ),
      title: Row(
        children: [
          Flexible(
            child: Text(
              page.name,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
            ),
          ),
          if (page.verified) ...[
            const SizedBox(width: Space.x4),
            Icon(Icons.verified, size: 13, color: colors.accent),
          ],
          if (page.isDraft || page.isUnpublished) ...[
            const SizedBox(width: Space.x6),
            Pill(
              label: page.isDraft ? l10n.pagesDraft : l10n.pagesUnpublished,
              color: colors.warning,
              background: colors.warningSubtle,
            ),
          ],
        ],
      ),
      subtitle: Text(
        [
          l10n.pageDetailFollowerCount(
            page.followerCount,
            compactCount(page.followerCount),
          ),
          if (page.category != null) page.category!,
          if (page.viewerRole != null)
            _roleLabel(
              l10n,
              page.viewerRole!,
              owner: currentOwner != null && page.ownerUserId == currentOwner,
            ),
        ].join(' · '),
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(color: colors.textMuted, fontSize: 12),
      ),
    );
  }

  static String _roleLabel(L10n l10n, String role, {required bool owner}) =>
      switch (role) {
        'ADMIN' => owner ? l10n.communityDetailYouOwn : l10n.pageRoleAdmin,
        'EDITOR' => l10n.pageRoleEditor,
        'ANALYST' => l10n.pageRoleAnalyst,
        _ => role,
      };
}
