import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../models/event.dart';
import '../../models/page_profile.dart';
import '../../models/search.dart';
import '../../services/services.dart';
import '../../services/discovery_service.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../communities/communities_screen.dart';
import '../events/events_screen.dart';
import '../home/post_extras.dart';
import '../pages/pages_screen.dart';
import '../../theme/brand.dart';

/// Which search the screen runs. Each tab is its own endpoint with its own gate, never a client-side filter
/// over another tab's results.
enum SearchTab {
  all,
  people,
  creators,
  posts,
  videos,
  events,
  hashtags,
  communities,
  pages,
}

/// Universal search: people, creators, posts, videos, events, hashtags, communities and pages.
///
/// Behaviours worth stating:
///
///  - **Tabs are server-side searches.** `/search`, `/search/users`, `/search/creators`, `/search/posts`,
///    `/search/videos`, `/search/hashtags`, `/events/search`, `/communities/search` and `/pages/search` each
///    apply their own gate. Filtering one gated page in the client would show a short or empty page while
///    matches existed further down, so the tab and every filter are request parameters.
///  - **Typing suggests; submitting searches.** Each search draws down the search rate limit and is written to
///    the account's history, so keystrokes only query `/search/users/suggest` (prefix-only, never recorded).
///    Choosing a suggestion opens that profile; the keyboard's search action runs the search.
///  - **Paging follows the server.** Posts, videos, events, communities and pages return a signed cursor bound
///    to this account, the query and the filters. People/Creators can use an additive bounded window when
///    explicitly enabled; older servers remain bounded. Hashtags and "All" are single pages.
///  - **A degraded answer says so.** When the search backend is unhealthy the server returns what it can and
///    sets `degraded`; without surfacing that, a partial result set reads as "there is nothing".
///  - **Results are never cached across accounts.** The index is a candidate set and the privacy gate runs at
///    read time, so a previously-seen hit is not evidence of current visibility.
class SearchScreen extends StatefulWidget {
  const SearchScreen({super.key, this.initialQuery});

  final String? initialQuery;

  @override
  State<SearchScreen> createState() => _SearchScreenState();
}

/// One page of any tab's results: [items] are [SearchResult], [Event], [Community] or [PageProfile].
class _ResultPage {
  const _ResultPage(
    this.items, {
    this.cursor,
    this.hasMore = false,
    this.degraded = false,
    this.peopleContinuation,
  });

  final List<Object> items;
  final String? cursor;
  final bool hasMore;
  final bool degraded;
  final PeopleSearchContinuation? peopleContinuation;
}

class _SearchScreenState extends State<SearchScreen> {
  static const _pageSize = 25;
  static const _suggestDelay = Duration(milliseconds: 250);

  late final TextEditingController _query = TextEditingController(
    text: widget.initialQuery ?? '',
  );

  List<String> _recent = const [];
  RecentSearchClearOutcome? _recentNotice;
  bool _recentClearing = false, _recentReviewing = false;
  late int _recentEpoch;
  List<TrendingTerm> _trending = const [];

  /// The query the results belong to; null before the first search.
  String? _submitted;
  SearchTab _tab = SearchTab.all;
  SearchPostFilters _postFilters = SearchPostFilters.none;
  SearchPeopleFilters _peopleFilters = SearchPeopleFilters.none;
  SearchPeopleFilters _creatorFilters = SearchPeopleFilters.none;
  bool _includePastEvents = false;

  List<Object> _items = const [];
  String? _cursor;
  bool _hasMore = false;
  bool _degraded = false;
  bool _searching = false;
  bool _loadingMore = false;
  Object? _error;
  bool _loadMoreFailed = false;
  PeopleSearchContinuation? _peopleContinuation;
  bool _peopleRestartRequired = false;
  final _peopleConsumed = <String>{};

  /// Guards against a slow response overwriting a newer one after a tab or filter change.
  int _sequence = 0;

  Timer? _debounce;
  List<SearchResult> _suggestions = const [];
  int _suggestSequence = 0;
  int _discoverySequence = 0;
  late final Services _services;
  late int _scopeSession;
  String? _scopeOwner;
  StreamSubscription<void>? _credentialChanges;

  bool get _ownsScope =>
      _scopeOwner != null &&
      _scopeOwner == _services.session.profileCacheOwner &&
      _scopeSession == _services.api.sessionGeneration;

  bool _isPeople(SearchTab tab) =>
      tab == SearchTab.people || tab == SearchTab.creators;

  void _retirePeopleWindow() {
    _sequence++;
    _items = const [];
    _cursor = null;
    _hasMore = false;
    _degraded = false;
    _searching = false;
    _loadingMore = false;
    _loadMoreFailed = false;
    _error = null;
    _peopleContinuation = null;
    _peopleConsumed.clear();
    _peopleRestartRequired = true;
  }

  void _syncScope() {
    final session = _services.api.sessionGeneration;
    final owner = _services.session.profileCacheOwner;
    final epoch = _services.api.credentialEpoch;
    if (!mounted) return;
    if (_scopeSession == session && _scopeOwner == owner) {
      if (epoch == _recentEpoch) return;
      _recentEpoch = epoch;
      _discoverySequence++;
      setState(() {
        _recent = const [];
        _recentNotice = _recentClearing
            ? RecentSearchClearOutcome.unconfirmed
            : _services.discovery.recentClearReview;
        _recentClearing = false;
        _recentReviewing = false;
        if (_isPeople(_tab) && _submitted != null) _retirePeopleWindow();
      });
      if (owner != null && _recentNotice == null) _loadSuggestions();
      return;
    }
    _scopeSession = session;
    _scopeOwner = owner;
    _recentEpoch = epoch;
    _debounce?.cancel();
    _sequence++;
    _suggestSequence++;
    _discoverySequence++;
    _query.clear();
    setState(() {
      _recent = const [];
      _recentNotice = _services.discovery.recentClearReview;
      _recentClearing = false;
      _recentReviewing = false;
      _trending = const [];
      _suggestions = const [];
      _submitted = null;
      _tab = SearchTab.all;
      _postFilters = SearchPostFilters.none;
      _peopleFilters = SearchPeopleFilters.none;
      _creatorFilters = SearchPeopleFilters.none;
      _includePastEvents = false;
      _items = const [];
      _cursor = null;
      _hasMore = false;
      _degraded = false;
      _searching = false;
      _loadingMore = false;
      _error = null;
      _loadMoreFailed = false;
      _peopleContinuation = null;
      _peopleConsumed.clear();
      _peopleRestartRequired = false;
    });
    if (owner != null) _loadSuggestions();
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scopeSession = _services.api.sessionGeneration;
    _scopeOwner = _services.session.profileCacheOwner;
    _recentEpoch = _services.api.credentialEpoch;
    _recentNotice = _services.discovery.recentClearReview;
    _services.session.addListener(_syncScope);
    _credentialChanges = _services.api.credentialEpochChanges.listen(
      (_) => _syncScope(),
    );
    _loadSuggestions();
    final initial = (widget.initialQuery ?? '').trim();
    if (initial.isNotEmpty) {
      final initialOwner = _scopeOwner;
      final initialSession = _scopeSession;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted &&
            _ownsScope &&
            initialOwner == _scopeOwner &&
            initialSession == _scopeSession) {
          _submit(initial);
        }
      });
    }
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _credentialChanges?.cancel();
    _debounce?.cancel();
    _query.dispose();
    super.dispose();
  }

  Future<void> _loadSuggestions() async {
    if (!_ownsScope || _recentClearing || _recentReviewing) return;
    final sequence = ++_discoverySequence, epoch = _recentEpoch;
    bool current() =>
        mounted &&
        _ownsScope &&
        sequence == _discoverySequence &&
        epoch == _services.api.credentialEpoch;
    final recent = _recentNotice != null
        ? <String>[]
        : await _services.discovery.recentSearches().catchError(
            (_) => <String>[],
          );
    if (!current()) return;
    final trending = await _services.discovery
        .trending(limit: 10)
        .catchError((_) => <TrendingTerm>[]);
    if (!current()) return;
    setState(() {
      _recent = recent;
      _recentNotice = _services.discovery.recentClearReview ?? _recentNotice;
      _trending = trending;
    });
  }

  Future<void> _clearRecent() async {
    if (!_ownsScope || _recentClearing || _recentReviewing) return;
    final sequence = ++_discoverySequence, epoch = _recentEpoch;
    bool current() =>
        mounted &&
        _ownsScope &&
        sequence == _discoverySequence &&
        epoch == _services.api.credentialEpoch;
    setState(() {
      _recentClearing = true;
      _recent = const [];
    });
    final outcome = await _services.discovery.clearRecentSearches();
    if (!mounted || !current()) return;
    setState(() {
      _recentClearing = false;
      _recentNotice = outcome == RecentSearchClearOutcome.confirmed
          ? null
          : outcome == RecentSearchClearOutcome.retired
          ? RecentSearchClearOutcome.unconfirmed
          : outcome;
    });
    if (outcome == RecentSearchClearOutcome.confirmed) {
      showMessage(context, L10n.of(context).searchRecentCleared);
    }
  }

  Future<void> _reviewRecent() async {
    if (!_ownsScope || _recentClearing || _recentReviewing) return;
    final sequence = ++_discoverySequence, epoch = _recentEpoch;
    bool current() =>
        mounted &&
        _ownsScope &&
        sequence == _discoverySequence &&
        epoch == _services.api.credentialEpoch;
    setState(() => _recentReviewing = true);
    try {
      final reviewed = await _services.discovery.recentSearches(
        requireServer: true,
      );
      if (!current()) return;
      setState(() {
        _recent = reviewed;
        _recentNotice = _services.discovery.recentClearReview;
      });
    } catch (_) {
      if (mounted && current()) {
        showMessage(
          context,
          L10n.of(context).searchRecentReviewUnavailable,
          isError: true,
        );
      }
    } finally {
      if (current()) setState(() => _recentReviewing = false);
    }
  }

  /// Whether the field holds something other than what the shown results are for — i.e. the person is typing.
  bool get _typing {
    final text = _query.text.trim();
    return text.isNotEmpty && text != _submitted;
  }

  void _onChanged(String value) {
    if (!_ownsScope) return;
    _debounce?.cancel();
    // An edit can retire a dispatched request even when it won't start a new one.
    final current = ++_suggestSequence;
    final text = value.trim();
    setState(() {
      _suggestions = const [];
      if (text.isEmpty) {
        _sequence++;
        _submitted = null;
        _items = const [];
        _cursor = null;
        _searching = false;
        _loadingMore = false;
        _error = null;
        _peopleContinuation = null;
        _peopleConsumed.clear();
        _peopleRestartRequired = false;
      } else if (_isPeople(_tab) && _submitted != null && text != _submitted) {
        // An edit retires a pending capability or cursor even before submit.
        _retirePeopleWindow();
      }
    });
    if (text.isEmpty) return;
    final prefix = text.replaceFirst(RegExp(r'^[@#]'), '');
    if (text.startsWith('#') || prefix.runes.length < 2) return;
    _debounce = Timer(_suggestDelay, () async {
      if (!mounted || !_ownsScope || current != _suggestSequence) return;
      try {
        final people = await NexoraScope.of(
          context,
        ).discovery.suggestUsers(prefix, limit: 6);
        if (!mounted || !_ownsScope || current != _suggestSequence) return;
        setState(() => _suggestions = people);
      } catch (_) {
        // Suggestions are an aid, not the search: a failure leaves the "Search for…" row, which still works.
        if (mounted && _ownsScope && current == _suggestSequence) {
          setState(() => _suggestions = const []);
        }
      }
    });
  }

  void _submit(String value) {
    if (!_ownsScope) return;
    final text = value.trim();
    _debounce?.cancel();
    _suggestSequence++;
    if (text.isEmpty) return;
    if (_query.text.trim() != text) _query.text = text;
    FocusScope.of(context).unfocus();
    setState(() {
      _submitted = text;
      _suggestions = const [];
    });
    _run();
  }

  void _selectTab(SearchTab tab) {
    if (tab == _tab) return;
    setState(() => _tab = tab);
    if (_submitted != null) _run();
  }

  SearchPeopleFilters _accountFilters(SearchTab tab) =>
      tab == SearchTab.creators ? _creatorFilters : _peopleFilters;

  void _setAccountFilters(
    SearchTab tab,
    SearchPeopleFilters filters,
    int sequence,
  ) {
    if (!mounted ||
        !_ownsScope ||
        tab != _tab ||
        sequence != _sequence ||
        _submitted == null ||
        _query.text.trim() != _submitted ||
        (tab != SearchTab.people && tab != SearchTab.creators)) {
      return;
    }
    final previous = _accountFilters(tab);
    if (previous.kind == filters.kind &&
        previous.verifiedOnly == filters.verifiedOnly) {
      return;
    }
    setState(() {
      if (tab == SearchTab.creators) {
        _creatorFilters = filters;
      } else {
        _peopleFilters = filters;
      }
    });
    _run();
  }

  void _setPostFilters(SearchPostFilters filters) {
    setState(() => _postFilters = filters);
    if (_submitted != null) _run();
  }

  void _setIncludePast(bool value) {
    setState(() => _includePastEvents = value);
    if (_submitted != null) _run();
  }

  /// Runs the current tab's search from the first page, or the next page when [more].
  Future<void> _run({bool more = false}) async {
    final query = _submitted, tab = _tab;
    final people = _isPeople(tab);
    final cursor = more ? _cursor : null;
    if (query == null ||
        !_ownsScope ||
        (more &&
            (cursor == null ||
                _loadingMore ||
                (people &&
                    (_peopleContinuation != PeopleSearchContinuation.more ||
                        _peopleRestartRequired))))) {
      return;
    }
    if (people && _query.text.trim() != query) {
      setState(_retirePeopleWindow);
      return;
    }
    final sequence = ++_sequence;
    final accountFilters = _accountFilters(tab);
    final epoch = _services.api.credentialEpoch;
    bool current() =>
        mounted &&
        _ownsScope &&
        sequence == _sequence &&
        (!people ||
            (_services.api.credentialEpoch == epoch &&
                _tab == tab &&
                _submitted == query &&
                _query.text.trim() == query));
    setState(() {
      if (more) {
        _loadingMore = true;
        _loadMoreFailed = false;
      } else {
        _searching = true;
        _loadingMore = false;
        _loadMoreFailed = false;
        _error = null;
        _items = const [];
        _cursor = null;
        _hasMore = false;
        _degraded = false;
        _peopleContinuation = null;
        _peopleConsumed.clear();
        _peopleRestartRequired = false;
      }
    });
    final services = NexoraScope.of(context);
    final clock = Stopwatch()..start();
    try {
      final page = await _fetch(
        services,
        tab,
        query,
        cursor,
        accountFilters,
        current,
      );
      if (!current()) return;
      if (people && more) {
        final ids = _items
            .whereType<SearchResult>()
            .map((row) => row.id)
            .toSet();
        if (page.peopleContinuation == null ||
            (page.cursor != null && _peopleConsumed.contains(page.cursor)) ||
            page.items.whereType<SearchResult>().any(
              (row) => ids.contains(row.id),
            )) {
          throw const FormatException('Unconfirmed people search continuation');
        }
      }
      setState(() {
        if (people && more) _peopleConsumed.add(cursor!);
        _peopleContinuation = page.peopleContinuation;

        _items = more ? [..._items, ...page.items] : page.items;
        _cursor = page.cursor;
        _hasMore = page.hasMore;
        _degraded = page.degraded;
        _searching = false;
        _loadingMore = false;
      });
      if (!more) {
        // The query's length, never the query. First page only: paging is not a new search.
        services.analytics.record(
          'search_performed',
          properties: {
            'queryLength': query.runes.length,
            'type': tab.name.toUpperCase(),
            'resultCount': page.items.length,
            'latencyMs': clock.elapsedMilliseconds,
          },
        );
        // Refreshed after a search so the recent list reflects what the server recorded.
        _loadSuggestions();
      }
    } catch (error) {
      if (!current()) return;
      setState(() {
        _searching = false;
        _loadingMore = false;
        if (more &&
            people &&
            error is ApiException &&
            error.status == 400 &&
            error.code == 'INVALID_CURSOR') {
          _cursor = null;
          _peopleContinuation = null;
          _hasMore = false;
          _peopleRestartRequired = true;
          _loadMoreFailed = false;
        } else if (more) {
          _loadMoreFailed = true;
        } else {
          _error = error;
        }
      });
    }
  }

  Future<_ResultPage> _fetch(
    Services services,
    SearchTab tab,
    String query,
    String? cursor,
    SearchPeopleFilters accountFilters,
    bool Function() scopeCurrent,
  ) async {
    final discovery = services.discovery;
    _ResultPage hits(SearchResponse response) => _ResultPage(
      response.results,
      cursor: response.nextCursor,
      hasMore: response.hasMore,
      degraded: response.degraded,
      peopleContinuation: response.peopleContinuation,
    );
    switch (tab) {
      case SearchTab.all:
        return hits(await discovery.search(query, limit: _pageSize));
      case SearchTab.people:
        return hits(
          await discovery.searchPeopleWindow(
            query,
            verifiedOnly: accountFilters.verifiedOnly,
            kind: accountFilters.kind,
            limit: _pageSize,
            cursor: cursor,
            scopeCurrent: scopeCurrent,
          ),
        );
      case SearchTab.creators:
        return hits(
          await discovery.searchPeopleWindow(
            query,
            creatorsOnly: true,
            verifiedOnly: accountFilters.verifiedOnly,
            kind: accountFilters.kind,
            limit: _pageSize,
            cursor: cursor,
            scopeCurrent: scopeCurrent,
          ),
        );
      case SearchTab.posts:
        return hits(
          await discovery.searchPosts(
            query,
            filters: _postFilters,
            cursor: cursor,
            limit: _pageSize,
          ),
        );
      case SearchTab.videos:
        return hits(
          await discovery.searchVideos(
            query,
            filters: _postFilters,
            cursor: cursor,
            limit: _pageSize,
          ),
        );
      case SearchTab.hashtags:
        return hits(
          await discovery.searchHashtagResults(query, limit: _pageSize),
        );
      case SearchTab.events:
        final page = await discovery.searchEvents(
          query,
          upcoming: !_includePastEvents,
          cursor: cursor,
          limit: _pageSize,
        );
        return _ResultPage(
          page.items,
          cursor: page.nextCursor,
          hasMore: page.hasMore,
        );
      case SearchTab.communities:
        final page = await services.communities.search(
          query,
          cursor: cursor,
          limit: _pageSize,
        );
        return _ResultPage(
          page.items,
          cursor: page.nextCursor,
          hasMore: page.hasMore,
        );
      case SearchTab.pages:
        final page = await services.pages.search(
          query,
          cursor: cursor,
          limit: _pageSize,
        );
        return _ResultPage(
          page.items,
          cursor: page.nextCursor,
          hasMore: page.hasMore,
        );
    }
  }

  void _open(SearchResult result, int position) {
    // Only an opaque id: a hashtag result's id can be the tag itself.
    final opaque = RegExp(r'^[0-9a-fA-F-]{36}$').hasMatch(result.id);
    NexoraScope.of(context).analytics.record(
      'search_result_opened',
      properties: {
        'resultType': result.kind,
        'position': position,
        'resultId': opaque ? result.id : null,
      },
    );
    switch (result.kind) {
      case 'USER':
        context.push('/u/${result.handle ?? result.id}');
      case 'POST':
        context.push('/p/${result.id}');
      case 'HASHTAG':
        context.push(hashtagRoute(result.title));
      case 'COMMUNITY':
        context.push('/c/${result.id}');
      case 'PAGE':
        context.push('/pages/${result.id}');
      case 'EVENT':
        context.push('/e/${result.id}');
      default:
        // An unrecognised kind is left inert rather than routed somewhere arbitrary. Surfacing it in the
        // list is still right — the server found it — but guessing a destination would be a dead end.
        showMessage(context, L10n.of(context).searchNothingToOpen);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final hasResults = _submitted != null && !_typing;

    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Padding(
          padding: const EdgeInsetsDirectional.only(end: Space.x12),
          child: TextField(
            key: const Key('search-field'),
            controller: _query,
            autofocus: widget.initialQuery == null,
            textInputAction: TextInputAction.search,
            onChanged: _onChanged,
            onSubmitted: _submit,
            decoration: InputDecoration(
              hintText: l10n.emptySearchTitle(Brand.name),
              isDense: true,
              prefixIcon: const Icon(Icons.search, size: 20),
              suffixIcon: _query.text.isEmpty
                  ? null
                  : IconButton(
                      onPressed: () {
                        _query.clear();
                        _onChanged('');
                      },
                      icon: const Icon(Icons.close, size: 18),
                      tooltip: l10n.eventCreateClear,
                    ),
            ),
          ),
        ),
      ),
      body: _typing
          ? _typeahead(context, l10n)
          : !hasResults
          ? _discovery(context, l10n)
          : Column(
              children: [
                _tabRow(context, l10n),
                if (_tab == SearchTab.people || _tab == SearchTab.creators)
                  _accountFilterRow(context, l10n),
                if (_tab == SearchTab.posts || _tab == SearchTab.videos)
                  _postFilterRow(context, l10n),
                if (_tab == SearchTab.events) _eventsFilterRow(context, l10n),
                if (_degraded)
                  NoticeBanner(
                    message: l10n.searchDegraded,
                    icon: Icons.warning_amber_outlined,
                    tone: NoticeTone.warning,
                    onAction: _run,
                    actionLabel: l10n.actionRetry,
                  ),
                Expanded(child: _results(context, l10n)),
              ],
            ),
    );
  }

  Widget _results(BuildContext context, L10n l10n) {
    final tab = _tab,
        sequence = _sequence,
        cursor = _cursor,
        query = _submitted;
    final epoch = _services.api.credentialEpoch, owner = _scopeOwner;
    bool currentPeopleAction() =>
        !_isPeople(tab) ||
        (mounted &&
            _ownsScope &&
            _scopeOwner == owner &&
            _services.api.credentialEpoch == epoch &&
            _tab == tab &&
            _sequence == sequence &&
            _cursor == cursor &&
            _submitted == query &&
            _query.text.trim() == query);
    void restart() {
      if (currentPeopleAction()) _run();
    }

    void more() {
      if (currentPeopleAction()) _run(more: true);
    }

    if (_searching) return const SkeletonFeed(rows: 5);
    if (_error != null) return ErrorStateView(error: _error!, onRetry: restart);
    if (_items.isEmpty &&
        _cursor == null &&
        !_hasMore &&
        !_peopleRestartRequired &&
        _peopleContinuation != PeopleSearchContinuation.retainedLimit) {
      return EmptyStateView(
        title: l10n.emptySearchNoResults(_submitted ?? ''),
        message: l10n.searchNoResultsBody,
        icon: Icons.search_off,
      );
    }
    final colors = context.colors;
    return ListView.builder(
      itemCount: _items.length + 1,
      itemBuilder: (context, index) {
        if (index == _items.length) {
          if (_peopleRestartRequired) {
            return Padding(
              padding: const EdgeInsets.all(Space.x16),
              child: Column(
                children: [
                  Text(
                    l10n.searchPeopleRestartRequired,
                    textAlign: TextAlign.center,
                  ),
                  OutlinedButton(
                    key: const Key('search-people-restart'),
                    onPressed: restart,
                    child: Text(l10n.searchPeopleRestart),
                  ),
                ],
              ),
            );
          }
          // The footer. A cursor is the only "there is a next page"; `hasMore` without one is a single-page
          // surface saying more exist, which is said rather than offered as a button that could not work.
          if (_cursor != null) {
            return Padding(
              padding: const EdgeInsets.all(Space.x16),
              child: Column(
                children: [
                  if (_loadMoreFailed)
                    Padding(
                      padding: const EdgeInsets.only(bottom: Space.x8),
                      child: Text(
                        l10n.searchLoadMoreFailed,
                        style: TextStyle(color: colors.textMuted, fontSize: 12),
                      ),
                    ),
                  _loadingMore
                      ? const SizedBox(
                          height: 48,
                          child: Center(
                            child: CircularProgressIndicator.adaptive(),
                          ),
                        )
                      : OutlinedButton(
                          key: const Key('search-load-more'),
                          onPressed: more,
                          style: OutlinedButton.styleFrom(
                            minimumSize: const Size(0, 48),
                          ),
                          child: Text(
                            _loadMoreFailed
                                ? l10n.actionRetry
                                : l10n.searchLoadMore,
                          ),
                        ),
                  if (_isPeople(_tab) && _loadMoreFailed && !_loadingMore)
                    TextButton(
                      key: const Key('search-people-restart'),
                      onPressed: restart,
                      child: Text(l10n.searchPeopleRestart),
                    ),
                ],
              ),
            );
          }
          return Padding(
            padding: const EdgeInsets.all(Space.x16),
            child: Text(
              _peopleContinuation == PeopleSearchContinuation.retainedLimit
                  ? l10n.searchPeopleRetainedLimit
                  : _peopleContinuation == PeopleSearchContinuation.exhausted
                  ? l10n.searchPeopleExhausted
                  : _hasMore
                  ? l10n.searchMoreExist
                  : (_tab == SearchTab.people || _tab == SearchTab.creators)
                  ? l10n.searchPeopleReturned
                  : l10n.searchEndOfResults,
              textAlign: TextAlign.center,
              style: TextStyle(color: colors.textSubtle, fontSize: 12),
            ),
          );
        }
        final item = _items[index];
        return switch (item) {
          SearchResult result => _ResultRow(
            result: result,
            onTap: () {
              if (currentPeopleAction() &&
                  (!_isPeople(tab) ||
                      _items.any((row) => identical(row, result)))) {
                _open(result, index);
              }
            },
          ),
          Event event => EventTile(event: event),
          Community community => CommunityTile(community: community),
          PageProfile page => PageTile(page: page),
          _ => const SizedBox.shrink(),
        };
      },
    );
  }

  Widget _tabRow(BuildContext context, L10n l10n) {
    final colors = context.colors;
    return Semantics(
      container: true,
      label: l10n.searchTabs,
      child: Container(
        padding: const EdgeInsets.symmetric(
          horizontal: Space.x12,
          vertical: Space.x8,
        ),
        decoration: BoxDecoration(
          border: Border(bottom: BorderSide(color: colors.border)),
        ),
        child: SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Row(
            children: [
              for (final tab in SearchTab.values)
                Padding(
                  padding: const EdgeInsetsDirectional.only(end: Space.x6),
                  child: ChoiceChip(
                    key: Key('search-tab-${tab.name}'),
                    label: Text(
                      _tabLabel(l10n, tab),
                      style: const TextStyle(fontSize: 12),
                    ),
                    selected: _tab == tab,
                    onSelected: (_) => _selectTab(tab),
                    side: BorderSide(color: colors.border),
                    visualDensity: VisualDensity.compact,
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _accountFilterRow(BuildContext context, L10n l10n) {
    final colors = context.colors;
    final tab = _tab;
    final sequence = _sequence;
    final filters = _accountFilters(tab);
    void update(SearchPeopleFilters value) =>
        _setAccountFilters(tab, value, sequence);
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: Space.x12,
        vertical: Space.x6,
      ),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            _filterChip(
              key: const Key('search-people-kind-default'),
              label: tab == SearchTab.creators
                  ? l10n.searchFilterAllProfessionals
                  : l10n.searchFilterAnyAccount,
              selected: filters.kind == null,
              choice: true,
              onSelected: (_) => update(filters.withKind(null)),
              colors: colors,
            ),
            _filterChip(
              key: const Key('search-people-kind-creator'),
              label: l10n.searchFilterCreatorAccounts,
              selected: filters.kind == SearchPeopleKind.creator,
              choice: true,
              onSelected: (_) =>
                  update(filters.withKind(SearchPeopleKind.creator)),
              colors: colors,
            ),
            _filterChip(
              key: const Key('search-people-kind-business'),
              label: l10n.searchFilterBusinessAccounts,
              selected: filters.kind == SearchPeopleKind.business,
              choice: true,
              onSelected: (_) =>
                  update(filters.withKind(SearchPeopleKind.business)),
              colors: colors,
            ),
            _filterChip(
              key: const Key('search-people-verified'),
              label: l10n.searchFilterVerifiedOnly,
              selected: filters.verifiedOnly,
              onSelected: (value) => update(filters.withVerified(value)),
              colors: colors,
            ),
            if (filters.isActive)
              TextButton(
                key: const Key('search-people-clear'),
                onPressed: () => update(SearchPeopleFilters.none),
                child: Text(
                  l10n.searchFilterClear,
                  style: const TextStyle(fontSize: 12),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _postFilterRow(BuildContext context, L10n l10n) {
    final colors = context.colors;
    final filters = _postFilters;
    final material = MaterialLocalizations.of(context);
    final hasDates = filters.since != null || filters.until != null;
    final dateLabel = !hasDates
        ? l10n.searchFilterAnyDate
        : l10n.searchFilterDateRange(
            filters.since == null
                ? '…'
                : material.formatShortDate(filters.since!),
            filters.until == null
                ? '…'
                : material.formatShortDate(filters.until!),
          );
    final videos = _tab == SearchTab.videos;

    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: Space.x12,
        vertical: Space.x6,
      ),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            Padding(
              padding: const EdgeInsetsDirectional.only(end: Space.x6),
              child: InputChip(
                key: const Key('search-filter-dates'),
                avatar: const Icon(Icons.date_range, size: 16),
                label: Text(dateLabel, style: const TextStyle(fontSize: 12)),
                tooltip: l10n.searchFilterPickDates,
                selected: hasDates,
                showCheckmark: false,
                onPressed: () => _pickDates(context),
                onDeleted: hasDates
                    ? () => _setPostFilters(filters.withDates(null, null))
                    : null,
                deleteButtonTooltipMessage: l10n.searchFilterClearDates,
                side: BorderSide(color: colors.border),
                visualDensity: VisualDensity.compact,
              ),
            ),
            if (!videos) ...[
              _filterChip(
                key: const Key('search-filter-with-media'),
                label: l10n.searchFilterWithMedia,
                selected: filters.hasMedia == true,
                onSelected: (on) =>
                    _setPostFilters(filters.withMedia(on ? true : null)),
                colors: colors,
              ),
              _filterChip(
                key: const Key('search-filter-text-only'),
                label: l10n.searchFilterTextOnly,
                selected: filters.hasMedia == false,
                onSelected: (on) =>
                    _setPostFilters(filters.withMedia(on ? false : null)),
                colors: colors,
              ),
            ],
            _filterChip(
              key: const Key('search-sort-relevant'),
              label: l10n.searchSortRelevant,
              selected: !filters.recent,
              onSelected: (_) {
                if (filters.recent) _setPostFilters(filters.withRecent(false));
              },
              colors: colors,
              choice: true,
            ),
            _filterChip(
              key: const Key('search-sort-recent'),
              label: l10n.searchSortRecent,
              selected: filters.recent,
              onSelected: (_) {
                if (!filters.recent) _setPostFilters(filters.withRecent(true));
              },
              colors: colors,
              choice: true,
            ),
            if (filters.isActive)
              TextButton(
                onPressed: () => _setPostFilters(SearchPostFilters.none),
                style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                child: Text(
                  l10n.searchFilterClear,
                  style: const TextStyle(fontSize: 12),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _filterChip({
    required Key key,
    required String label,
    required bool selected,
    required ValueChanged<bool> onSelected,
    required NexoraColors colors,
    bool choice = false,
  }) {
    final text = Text(label, style: const TextStyle(fontSize: 12));
    return Padding(
      padding: const EdgeInsetsDirectional.only(end: Space.x6),
      child: choice
          ? ChoiceChip(
              key: key,
              label: text,
              selected: selected,
              onSelected: onSelected,
              side: BorderSide(color: colors.border),
              visualDensity: VisualDensity.compact,
            )
          : FilterChip(
              key: key,
              label: text,
              selected: selected,
              onSelected: onSelected,
              side: BorderSide(color: colors.border),
              visualDensity: VisualDensity.compact,
            ),
    );
  }

  Future<void> _pickDates(BuildContext context) async {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final filters = _postFilters;
    final range = await showDateRangePicker(
      context: context,
      firstDate: DateTime(2000),
      lastDate: today,
      initialDateRange: filters.since != null && filters.until != null
          ? DateTimeRange(start: filters.since!, end: filters.until!)
          : null,
      helpText: L10n.of(context).searchFilterPickDates,
    );
    if (range == null || !mounted) return;
    _setPostFilters(filters.withDates(range.start, range.end));
  }

  Widget _eventsFilterRow(BuildContext context, L10n l10n) {
    final colors = context.colors;
    return Container(
      alignment: AlignmentDirectional.centerStart,
      padding: const EdgeInsets.symmetric(
        horizontal: Space.x12,
        vertical: Space.x6,
      ),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      child: _filterChip(
        key: const Key('search-filter-include-past'),
        label: l10n.searchIncludePast,
        selected: _includePastEvents,
        onSelected: _setIncludePast,
        colors: colors,
      ),
    );
  }

  /// While typing: a row that runs the search for the text, then people suggestions from the prefix index.
  Widget _typeahead(BuildContext context, L10n l10n) {
    final colors = context.colors;
    final text = _query.text.trim();
    final sequence = _suggestSequence;
    return ListView(
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      children: [
        ListTile(
          key: const Key('search-submit-row'),
          leading: Icon(Icons.search, color: colors.textMuted),
          title: Text(l10n.searchFor(text), overflow: TextOverflow.ellipsis),
          onTap: () => _submit(text),
        ),
        if (_suggestions.isNotEmpty) ...[
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(
              Space.x16,
              Space.x12,
              Space.x16,
              Space.x4,
            ),
            child: Semantics(
              header: true,
              child: Text(
                l10n.searchSuggestedPeople,
                style: TextStyle(
                  color: colors.textSubtle,
                  fontSize: 11,
                  fontWeight: FontWeight.w600,
                  letterSpacing: 0.6,
                ),
              ),
            ),
          ),
          for (final (index, person) in _suggestions.indexed)
            _ResultRow(
              result: person,
              onTap: () {
                if (sequence == _suggestSequence) _open(person, index);
              },
            ),
        ],
      ],
    );
  }

  Widget _discovery(BuildContext context, L10n l10n) {
    final colors = context.colors;
    if (_recent.isEmpty &&
        _trending.isEmpty &&
        _recentNotice == null &&
        !_recentClearing) {
      return EmptyStateView(
        title: l10n.emptySearchTitle(Brand.name),
        message: l10n.emptySearchBody,
        icon: Icons.search,
      );
    }

    return ListView(
      children: [
        if (_recentClearing) const Center(child: CircularProgressIndicator()),
        if (_recentNotice != null)
          NoticeBanner(
            message: switch (_recentNotice!) {
              RecentSearchClearOutcome.localOnly =>
                l10n.searchRecentClearedLocalOnly,
              RecentSearchClearOutcome.serverOnly =>
                l10n.searchRecentClearedServerOnly,
              _ => l10n.searchRecentClearUnconfirmed,
            },
            icon: Icons.info_outline,
            tone: NoticeTone.warning,
            actionLabel: _recentReviewing || _recentClearing
                ? null
                : l10n.searchRecentReviewServer,
            onAction: _reviewRecent,
          ),
        if (_recent.isNotEmpty) ...[
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(
              Space.x16,
              Space.x16,
              Space.x8,
              Space.x4,
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    l10n.searchRecent,
                    style: TextStyle(
                      color: colors.textSubtle,
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                      letterSpacing: 0.6,
                    ),
                  ),
                ),
                TextButton(
                  onPressed: _recentClearing || _recentReviewing
                      ? null
                      : _clearRecent,
                  child: Text(l10n.eventCreateClear),
                ),
              ],
            ),
          ),
          for (final term in _recent)
            ListTile(
              dense: true,
              leading: Icon(Icons.history, size: 18, color: colors.textSubtle),
              title: Text(term, style: const TextStyle(fontSize: 14)),
              onTap: () => _submit(term),
            ),
        ],
        if (_trending.isNotEmpty) ...[
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(
              Space.x16,
              Space.x20,
              Space.x16,
              Space.x8,
            ),
            child: Text(
              l10n.discoverTrending,
              style: TextStyle(
                color: colors.textSubtle,
                fontSize: 11,
                fontWeight: FontWeight.w600,
                letterSpacing: 0.6,
              ),
            ),
          ),
          for (final term in _trending)
            ListTile(
              dense: true,
              leading: Icon(Icons.trending_up, size: 18, color: colors.accent),
              title: Text(
                '#${term.term}',
                style: const TextStyle(fontSize: 14),
              ),
              subtitle: Text(
                l10n.searchPeoplePosting(
                  term.volume,
                  compactCount(term.volume),
                ),
                style: TextStyle(color: colors.textSubtle, fontSize: 11),
              ),
              onTap: () => context.push(hashtagRoute(term.term)),
            ),
        ],
        const SizedBox(height: Space.x24),
      ],
    );
  }

  static String _tabLabel(L10n l10n, SearchTab tab) => switch (tab) {
    SearchTab.all => l10n.searchFilterAll,
    SearchTab.people => l10n.searchFilterPeople,
    SearchTab.creators => l10n.searchTabCreators,
    SearchTab.posts => l10n.profilePosts,
    SearchTab.videos => l10n.searchTabVideos,
    SearchTab.events => l10n.eventsTitle,
    SearchTab.hashtags => l10n.searchFilterHashtags,
    SearchTab.communities => l10n.communitiesTitle,
    SearchTab.pages => l10n.pagesTitle,
  };
}

class _ResultRow extends StatelessWidget {
  const _ResultRow({required this.result, required this.onTap});

  final SearchResult result;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    final leading = switch (result.kind) {
      'USER' => Avatar(label: result.title, seed: result.id, size: 40),
      'HASHTAG' => _IconCircle(icon: Icons.tag, colors: colors),
      'COMMUNITY' => _IconCircle(icon: Icons.groups_outlined, colors: colors),
      'PAGE' => _IconCircle(icon: Icons.flag_outlined, colors: colors),
      'EVENT' => _IconCircle(icon: Icons.event_outlined, colors: colors),
      'POST' when result.mediaKind == 'SHORT_VIDEO' => _IconCircle(
        icon: Icons.smart_display_outlined,
        colors: colors,
      ),
      'POST' when result.mediaKind == 'VIDEO' => _IconCircle(
        icon: Icons.play_circle_outline,
        colors: colors,
      ),
      'POST' => _IconCircle(icon: Icons.article_outlined, colors: colors),
      _ => _IconCircle(icon: Icons.search, colors: colors),
    };

    // What kind of thing this is, for the hits whose kind is not obvious from the row: a video post, or a
    // creator or business account.
    final kindLabel = switch (result.kind) {
      'POST' when result.mediaKind == 'SHORT_VIDEO' =>
        l10n.searchShortVideoLabel,
      'POST' when result.mediaKind == 'VIDEO' => l10n.searchVideoLabel,
      'USER' when result.accountKind == 'CREATOR' => l10n.searchCreatorLabel,
      'USER' when result.accountKind == 'BUSINESS' => l10n.searchBusinessLabel,
      _ => null,
    };

    final detail =
        result.snippet ??
        result.subtitle ??
        [
          if (result.handle != null) '@${result.handle}',
          if (result.memberCount != null)
            l10n.communityListMemberCount(
              result.memberCount!,
              compactCount(result.memberCount),
            ),
          if (result.followerCount != null)
            l10n.pageDetailFollowerCount(
              result.followerCount!,
              compactCount(result.followerCount),
            ),
        ].join(' · ');
    final subtitle = [?kindLabel, if (detail.isNotEmpty) detail].join(' · ');

    return ListTile(
      onTap: onTap,
      leading: leading,
      title: Row(
        children: [
          Flexible(
            child: Text(
              result.title,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
            ),
          ),
          if (result.verified) ...[
            const SizedBox(width: Space.x4),
            Icon(
              Icons.verified,
              size: 13,
              color: colors.accent,
              semanticLabel: l10n.searchVerified,
            ),
          ],
        ],
      ),
      subtitle: subtitle.isEmpty
          ? null
          : Text(
              subtitle,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: colors.textMuted, fontSize: 12),
            ),
    );
  }
}

class _IconCircle extends StatelessWidget {
  const _IconCircle({required this.icon, required this.colors});

  final IconData icon;
  final NexoraColors colors;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 40,
      height: 40,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: colors.surfaceSunken,
        shape: BoxShape.circle,
      ),
      child: Icon(icon, size: 19, color: colors.textMuted),
    );
  }
}
