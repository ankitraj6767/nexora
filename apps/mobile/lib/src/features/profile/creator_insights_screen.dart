import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/creator_insights.dart';
import '../../services/creator_insights_service.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

typedef _InsightsScope = ({String actor, int epoch, int session});

/// Current own-profile creator aggregates. The native permission is
/// authoritative: this route neither infers eligibility nor probes it from
/// the profile. Each panel has its own exact read and recovery.
class CreatorInsightsScreen extends StatefulWidget {
  const CreatorInsightsScreen({super.key});

  @override
  State<CreatorInsightsScreen> createState() => _CreatorInsightsScreenState();
}

class _CreatorInsightsScreenState extends State<CreatorInsightsScreen> {
  late final Services _services;
  late final CreatorInsightsService _insights;
  _InsightsScope? _scope;
  CreatorInsightsPeriod _period = CreatorInsightsPeriod.thirty;
  CreatorFollowerSeries? _followers;
  CreatorEngagementSeries? _engagement;
  Object? _followerError, _engagementError;
  bool _followerLoading = false, _engagementLoading = false;
  bool _visible = true, _deferred = false;
  int _followerRead = 0, _engagementRead = 0;
  StreamSubscription<void>? _credentials;

  _InsightsScope? get _currentScope {
    final actor = _services.session.profileCacheOwner;
    if (actor == null ||
        !_services.api.hasSession ||
        !_services.session.isValidated ||
        _services.session.status != AuthStatus.signedIn) {
      return null;
    }
    return (
      actor: actor,
      epoch: _services.api.credentialEpoch,
      session: _services.api.sessionGeneration,
    );
  }

  bool get _ownsScope => mounted && _scope != null && _scope == _currentScope;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _insights = CreatorInsightsService(_services.api);
    _scope = _currentScope;
    _services.session.addListener(_sync);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _sync());
    _loadBoth();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _visible =
        TickerMode.valuesOf(context).enabled &&
        (ModalRoute.isCurrentOf(context) ?? true);
    if (_visible && _deferred) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _visible && _deferred && _ownsScope) {
          _loadBoth();
        }
      });
    }
  }

  void _retire() {
    _followerRead++;
    _engagementRead++;
    _followers = null;
    _engagement = null;
    _followerError = null;
    _engagementError = null;
    _followerLoading = false;
    _engagementLoading = false;
  }

  void _sync() {
    if (!mounted) return;
    final next = _currentScope;
    if (_scope == next) return;
    setState(() {
      if (_scope?.actor != next?.actor) {
        _period = CreatorInsightsPeriod.thirty;
      }
      _scope = next;
      _retire();
      _deferred = _scope != null && !_visible;
    });
    if (_scope != null && _visible) _loadBoth();
  }

  @override
  void dispose() {
    _services.session.removeListener(_sync);
    _credentials?.cancel();
    super.dispose();
  }

  void _select(CreatorInsightsPeriod period) {
    if (!_ownsScope || period == _period) return;
    setState(() {
      _period = period;
      _retire();
    });
    _loadBoth();
  }

  Future<void> _loadBoth() async {
    if (!_ownsScope) return;
    _deferred = false;
    await Future.wait([_readFollowers(), _readEngagement()]);
  }

  Future<void> _readFollowers() async {
    if (!_ownsScope) return;
    final scope = _scope, period = _period, read = ++_followerRead;
    bool current() =>
        _ownsScope &&
        _scope == scope &&
        _period == period &&
        read == _followerRead;
    setState(() {
      _followers = null;
      _followerError = null;
      _followerLoading = true;
    });
    try {
      final value = await _insights.followers(period);
      if (!current()) return;
      setState(() {
        _followers = value;
        _followerLoading = false;
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        _followerError = error;
        _followerLoading = false;
      });
    }
  }

  Future<void> _readEngagement() async {
    if (!_ownsScope) return;
    final scope = _scope, period = _period, read = ++_engagementRead;
    bool current() =>
        _ownsScope &&
        _scope == scope &&
        _period == period &&
        read == _engagementRead;
    setState(() {
      _engagement = null;
      _engagementError = null;
      _engagementLoading = true;
    });
    try {
      final value = await _insights.engagement(period);
      if (!current()) return;
      setState(() {
        _engagement = value;
        _engagementLoading = false;
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        _engagementError = error;
        _engagementLoading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l.creatorInsightsTitle)),
      body: !_ownsScope
          ? EmptyStateView(
              title: l.creatorInsightsUnavailable,
              message: l.creatorInsightsDeniedBody,
              icon: Icons.lock_outline,
            )
          : RefreshIndicator(
              onRefresh: _loadBoth,
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.all(Space.x16),
                children: [
                  Text(l.creatorInsightsIntro),
                  const SizedBox(height: Space.x16),
                  Text(
                    l.creatorInsightsPeriodLabel,
                    style: Theme.of(context).textTheme.titleSmall,
                  ),
                  const SizedBox(height: Space.x8),
                  Wrap(
                    spacing: Space.x8,
                    runSpacing: Space.x8,
                    children: [
                      for (final period in CreatorInsightsPeriod.values)
                        ChoiceChip(
                          key: ValueKey(
                            'creator-insights-period-${period.days}',
                          ),
                          label: Text(l.creatorInsightsPeriod(period.days)),
                          selected: _period == period,
                          onSelected: (selected) {
                            if (selected) _select(period);
                          },
                        ),
                    ],
                  ),
                  const SizedBox(height: Space.x16),
                  _section(
                    title: l.creatorInsightsFollowers,
                    loading: _followerLoading,
                    error: _followerError,
                    retryKey: 'creator-insights-followers-retry',
                    retry: _readFollowers,
                    content: _followers == null
                        ? null
                        : _followerPanel(_followers!),
                  ),
                  const SizedBox(height: Space.x16),
                  _section(
                    title: l.creatorInsightsEngagement,
                    loading: _engagementLoading,
                    error: _engagementError,
                    retryKey: 'creator-insights-engagement-retry',
                    retry: _readEngagement,
                    content: _engagement == null
                        ? null
                        : _engagementPanel(_engagement!),
                  ),
                ],
              ),
            ),
    );
  }

  Widget _section({
    required String title,
    required bool loading,
    required Object? error,
    required String retryKey,
    required VoidCallback retry,
    required Widget? content,
  }) {
    final l = L10n.of(context);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(Space.x16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(title, style: Theme.of(context).textTheme.titleLarge),
            const SizedBox(height: Space.x12),
            if (loading)
              const Center(child: CircularProgressIndicator.adaptive())
            else if (content != null)
              content
            else ...[
              Text(
                error is ApiException && error.isForbidden
                    ? l.creatorInsightsDeniedTitle
                    : l.creatorInsightsUnavailable,
              ),
              if (error is ApiException && error.isForbidden)
                Text(l.creatorInsightsDeniedBody),
              TextButton(
                key: ValueKey(retryKey),
                onPressed: retry,
                child: Text(l.actionRetry),
              ),
            ],
          ],
        ),
      ),
    );
  }

  String _number(int value) =>
      MaterialLocalizations.of(context).formatDecimal(value);
  String _signed(int value) => value > 0
      ? '+${_number(value)}'
      : value < 0
      ? '−${_number(-value)}'
      : _number(0);
  String _window(DateTime from, DateTime to) {
    final dates = MaterialLocalizations.of(context);
    return L10n.of(context).pageInsightsUtcWindow(
      dates.formatShortDate(from),
      dates.formatShortDate(to),
    );
  }

  Widget _metric(String key, String label, String value) => Padding(
    padding: const EdgeInsets.symmetric(vertical: Space.x6),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: TextStyle(color: context.colors.textMuted)),
        Text(
          value,
          key: ValueKey(key),
          style: Theme.of(context).textTheme.titleLarge,
        ),
      ],
    ),
  );

  Widget _followerPanel(CreatorFollowerSeries value) {
    final l = L10n.of(context), dates = MaterialLocalizations.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(_window(value.from, value.to)),
        _metric(
          'creator-insights-follower-current',
          l.profileFollowers,
          _number(value.followers),
        ),
        _metric(
          'creator-insights-follower-gained',
          l.creatorInsightsGained,
          _number(value.gained),
        ),
        _metric(
          'creator-insights-follower-lost',
          l.creatorInsightsLost,
          _number(value.lost),
        ),
        _metric(
          'creator-insights-follower-net',
          l.creatorInsightsNet,
          _signed(value.net),
        ),
        Text(l.creatorInsightsFollowerExplanation),
        ExpansionTile(
          key: const Key('creator-insights-follower-daily'),
          title: Text(l.pageInsightsDailyValues),
          children: [
            for (final point in value.days)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: Space.x8),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      dates.formatShortDate(point.date),
                      style: Theme.of(context).textTheme.titleSmall,
                    ),
                    Text(
                      '${l.creatorInsightsGained}: ${_number(point.gained)}',
                    ),
                    Text('${l.creatorInsightsLost}: ${_number(point.lost)}'),
                    Text('${l.creatorInsightsNet}: ${_signed(point.net)}'),
                    Text(
                      point.total == null
                          ? l.creatorInsightsHistoryUnknown
                          : '${l.creatorInsightsHistoricalTotal}: ${_number(point.total!)}',
                    ),
                  ],
                ),
              ),
          ],
        ),
      ],
    );
  }

  Widget _engagementPanel(CreatorEngagementSeries value) {
    final l = L10n.of(context), dates = MaterialLocalizations.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(_window(value.from, value.to)),
        _metric(
          'creator-insights-reactions',
          l.postInsightsReactions,
          _number(value.totals.reactions),
        ),
        _metric(
          'creator-insights-comments',
          l.postInsightsComments,
          _number(value.totals.comments),
        ),
        _metric(
          'creator-insights-shares',
          l.creatorInsightsShares,
          _number(value.totals.shares),
        ),
        _metric(
          'creator-insights-impressions',
          l.postInsightsImpressions,
          _number(value.totals.impressions),
        ),
        Text(l.creatorInsightsPostsCovered(value.postsCovered)),
        if (value.postsTruncated) Text(l.creatorInsightsCoverageBounded),
        Text(l.creatorInsightsEngagementExplanation),
        ExpansionTile(
          key: const Key('creator-insights-engagement-daily'),
          title: Text(l.pageInsightsDailyValues),
          children: [
            for (final point in value.days)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: Space.x8),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      dates.formatShortDate(point.date),
                      style: Theme.of(context).textTheme.titleSmall,
                    ),
                    Text(
                      '${l.postInsightsReactions}: ${_number(point.counts.reactions)}',
                    ),
                    Text(
                      '${l.postInsightsComments}: ${_number(point.counts.comments)}',
                    ),
                    Text(
                      '${l.creatorInsightsShares}: ${_number(point.counts.shares)}',
                    ),
                    Text(
                      '${l.postInsightsImpressions}: ${_number(point.counts.impressions)}',
                    ),
                  ],
                ),
              ),
          ],
        ),
      ],
    );
  }
}
