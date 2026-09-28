import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/search.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../home/post_extras.dart';

/// Universal search across people, posts, hashtags, communities, pages and events.
///
/// Two behaviours worth stating:
///
///  - **A degraded answer says so.** When the search backend is unhealthy the server returns what it can
///    and sets `degraded`. Without surfacing that, a partial result set reads as "there is nothing", which
///    is the wrong conclusion and the wrong remedy.
///  - **Results are never cached across accounts.** The index is a candidate set and the privacy gate runs
///    at read time, so a previously-seen hit is not evidence of current visibility.
class SearchScreen extends StatefulWidget {
  const SearchScreen({super.key, this.initialQuery});

  final String? initialQuery;

  @override
  State<SearchScreen> createState() => _SearchScreenState();
}

class _SearchScreenState extends State<SearchScreen> {
  late final TextEditingController _query =
      TextEditingController(text: widget.initialQuery ?? '');

  SearchResponse? _response;
  List<String> _recent = const [];
  List<TrendingTerm> _trending = const [];
  Object? _error;
  bool _searching = false;
  Timer? _debounce;
  String _filter = 'ALL';

  @override
  void initState() {
    super.initState();
    _loadSuggestions();
    if ((widget.initialQuery ?? '').trim().isNotEmpty) {
      _search(widget.initialQuery!.trim());
    }
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _query.dispose();
    super.dispose();
  }

  Future<void> _loadSuggestions() async {
    final services = NexoraScope.of(context);
    final recent = await services.discovery.recentSearches().catchError((_) => <String>[]);
    final trending = await services.discovery.trending(limit: 10).catchError((_) => <TrendingTerm>[]);
    if (!mounted) return;
    setState(() {
      _recent = recent;
      _trending = trending;
    });
  }

  void _onChanged(String value) {
    _debounce?.cancel();
    final query = value.trim();
    if (query.isEmpty) {
      setState(() {
        _response = null;
        _error = null;
      });
      return;
    }
    _debounce = Timer(const Duration(milliseconds: 350), () => _search(query));
  }

  Future<void> _search(String query) async {
    setState(() {
      _searching = true;
      _error = null;
    });
    final services = NexoraScope.of(context);
    final clock = Stopwatch()..start();
    try {
      final response = await services.discovery.search(query, limit: 30);
      if (!mounted) return;
      setState(() {
        _response = response;
        _searching = false;
      });
      // The query's length, never the query.
      services.analytics.record('search_performed', properties: {
        'queryLength': query.runes.length,
        'type': 'ALL',
        'resultCount': response.results.length,
        'latencyMs': clock.elapsedMilliseconds,
      });
      // Refreshed after a search so the recent list reflects what the server recorded rather than what
      // this device typed — they can differ, since the server does not log every keystroke.
      _loadSuggestions();
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _searching = false;
        _error = error;
      });
    }
  }

  void _open(SearchResult result, int position) {
    // Only an opaque id: a hashtag result's id can be the tag itself.
    final opaque = RegExp(r'^[0-9a-fA-F-]{36}$').hasMatch(result.id);
    NexoraScope.of(context).analytics.record('search_result_opened', properties: {
      'resultType': result.kind,
      'position': position,
      'resultId': opaque ? result.id : null,
    });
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

  List<SearchResult> get _filtered {
    final results = _response?.results ?? const <SearchResult>[];
    if (_filter == 'ALL') return results;
    return results.where((result) => result.kind == _filter).toList(growable: false);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final response = _response;

    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Padding(
          padding: const EdgeInsetsDirectional.only(end: Space.x12),
          child: TextField(
            controller: _query,
            autofocus: widget.initialQuery == null,
            textInputAction: TextInputAction.search,
            onChanged: _onChanged,
            onSubmitted: (value) => _search(value.trim()),
            decoration: InputDecoration(
              hintText: l10n.emptySearchTitle,
              isDense: true,
              prefixIcon: const Icon(Icons.search, size: 20),
              suffixIcon: _query.text.isEmpty
                  ? null
                  : IconButton(
                      onPressed: () {
                        _query.clear();
                        setState(() => _response = null);
                      },
                      icon: const Icon(Icons.close, size: 18),
                      tooltip: l10n.eventCreateClear,
                    ),
            ),
          ),
        ),
      ),
      body: Column(
        children: [
          if (response?.degraded == true)
            NoticeBanner(
              message: l10n.searchDegraded,
              icon: Icons.warning_amber_outlined,
              tone: NoticeTone.warning,
              onAction: () => _search(_query.text.trim()),
              actionLabel: l10n.actionRetry,
            ),
          if (response != null && response.results.isNotEmpty) _filterRow(context, response),
          Expanded(
            child: _searching && response == null
                ? const SkeletonFeed(rows: 5)
                : _error != null
                    ? ErrorStateView(error: _error!, onRetry: () => _search(_query.text.trim()))
                    : response == null
                        ? _suggestions(context, l10n)
                        : _filtered.isEmpty
                            ? EmptyStateView(
                                title: l10n.emptySearchNoResults(_query.text.trim()),
                                message: l10n.searchNoResultsBody,
                                icon: Icons.search_off,
                              )
                            : ListView.builder(
                                itemCount: _filtered.length,
                                itemBuilder: (context, index) {
                                  final result = _filtered[index];
                                  return _ResultRow(result: result, onTap: () => _open(result, index));
                                },
                              ),
          ),
        ],
      ),
    );
  }

  Widget _filterRow(BuildContext context, SearchResponse response) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    // Only the kinds actually present are offered. A "Pages" chip that filters to nothing is a control
    // that reports a result it did not produce.
    final kinds = <String>{'ALL', ...response.results.map((result) => result.kind)};

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x8),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            for (final kind in kinds)
              Padding(
                padding: const EdgeInsetsDirectional.only(end: Space.x6),
                child: ChoiceChip(
                  label: Text(_kindLabel(l10n, kind), style: const TextStyle(fontSize: 12)),
                  selected: _filter == kind,
                  onSelected: (_) => setState(() => _filter = kind),
                  side: BorderSide(color: colors.border),
                  visualDensity: VisualDensity.compact,
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _suggestions(BuildContext context, L10n l10n) {
    final colors = context.colors;
    if (_recent.isEmpty && _trending.isEmpty) {
      return EmptyStateView(
        title: l10n.emptySearchTitle,
        message: l10n.emptySearchBody,
        icon: Icons.search,
      );
    }

    return ListView(
      children: [
        if (_recent.isNotEmpty) ...[
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x16, Space.x8, Space.x4),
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
                  onPressed: () async {
                    await NexoraScope.of(context).discovery.clearRecentSearches();
                    if (mounted) setState(() => _recent = const []);
                  },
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
              onTap: () {
                _query.text = term;
                _search(term);
              },
            ),
        ],
        if (_trending.isNotEmpty) ...[
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x20, Space.x16, Space.x8),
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
              title: Text('#${term.term}', style: const TextStyle(fontSize: 14)),
              subtitle: Text(
                l10n.searchPeoplePosting(term.volume, compactCount(term.volume)),
                style: TextStyle(color: colors.textSubtle, fontSize: 11),
              ),
              onTap: () => context.push(hashtagRoute(term.term)),
            ),
        ],
        const SizedBox(height: Space.x24),
      ],
    );
  }

  static String _kindLabel(L10n l10n, String kind) => switch (kind) {
        'ALL' => l10n.searchFilterAll,
        'USER' => l10n.searchFilterPeople,
        'POST' => l10n.profilePosts,
        'HASHTAG' => l10n.searchFilterHashtags,
        'COMMUNITY' => l10n.communitiesTitle,
        'PAGE' => l10n.pagesTitle,
        'EVENT' => l10n.eventsTitle,
        'SHORT_VIDEO' => l10n.reelsTitle,
        _ => kind,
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
      'POST' => _IconCircle(icon: Icons.article_outlined, colors: colors),
      _ => _IconCircle(icon: Icons.search, colors: colors),
    };

    final subtitle = result.snippet ??
        result.subtitle ??
        [
          if (result.handle != null) '@${result.handle}',
          if (result.memberCount != null)
            l10n.communityListMemberCount(
                result.memberCount!, compactCount(result.memberCount)),
          if (result.followerCount != null)
            l10n.pageDetailFollowerCount(
                result.followerCount!, compactCount(result.followerCount)),
        ].join(' · ');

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
            Icon(Icons.verified, size: 13, color: colors.accent),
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
      decoration: BoxDecoration(color: colors.surfaceSunken, shape: BoxShape.circle),
      child: Icon(icon, size: 19, color: colors.textMuted),
    );
  }
}
