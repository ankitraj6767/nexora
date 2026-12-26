import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../models/search.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// Suggested communities are an optional, current-owner onboarding step.
/// A recommendation fetch can record SHOWN, so do not fetch a cold offstage step.
/// A request to join is not a membership or a confirmed recommendation acceptance.
class OnboardingCommunitiesStep extends StatefulWidget {
  const OnboardingCommunitiesStep({
    super.key,
    required this.active,
    required this.scopeCurrent,
    required this.onNext,
    required this.skip,
    required this.onJoined,
  });
  final bool active;
  final bool Function() scopeCurrent;
  final VoidCallback onNext, onJoined;
  final Widget skip;
  @override
  State<OnboardingCommunitiesStep> createState() =>
      _OnboardingCommunitiesStepState();
}

class _OnboardingCommunitiesStepState extends State<OnboardingCommunitiesStep> {
  late final Services _services;
  late final String? _owner;
  late final int _session;
  late int _epoch;
  int _generation = 0;
  StreamSubscription<void>? _credentials;
  List<Community> _communities = const [];
  Map<String, Recommendation> _recommended = {};
  final _outcomes = <String, CommunityJoinState>{};
  final _confirmed = <String>{}, _busy = <String>{}, _review = <String>{};
  bool _loading = true, _directoryMayContinue = false;
  Object? _error;

  bool get _identity =>
      mounted &&
      _owner != null &&
      _services.api.hasSession &&
      _services.session.isValidated &&
      _services.session.status == AuthStatus.signedIn &&
      _services.session.profileCacheOwner == _owner &&
      _services.session.me?.userId == _owner &&
      _services.api.sessionGeneration == _session;
  bool get _current =>
      _identity &&
      widget.active &&
      widget.scopeCurrent() &&
      _services.api.credentialEpoch == _epoch;
  bool _activeGeneration(int generation) =>
      _current && generation == _generation;
  bool _selected(Community c, int generation) =>
      _activeGeneration(generation) &&
      _communities.any((row) => identical(row, c));
  bool _eligible(Community c) =>
      !c.isMember &&
      !c.viewerRequestPending &&
      !c.viewerBanned &&
      !c.quarantined &&
      c.visibility != 'PRIVATE';

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _epoch = _services.api.credentialEpoch;
    _services.session.addListener(_scopeChanged);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
    if (widget.active) {
      _scheduleLoad();
    } else {
      _loading = false;
    }
  }

  @override
  void didUpdateWidget(OnboardingCommunitiesStep oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.active != widget.active) {
      _generation++;
      _clear();
      _loading = widget.active;
      if (widget.active) _scheduleLoad();
    }
  }

  void _scheduleLoad() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_identity && widget.active && widget.scopeCurrent()) _load();
    });
  }

  void _clear() {
    _communities = const [];
    _recommended = {};
    _outcomes.clear();
    _confirmed.clear();
    _busy.clear();
    _review.clear();
    _error = null;
    _directoryMayContinue = false;
  }

  void _scopeChanged() {
    if (!mounted || (_identity && _epoch == _services.api.credentialEpoch)) {
      return;
    }
    _generation++;
    setState(() {
      _clear();
      _loading = false;
      _error = const FormatException(
        'Onboarding suggestions scope unavailable',
      );
    });
  }

  @override
  void dispose() {
    _services.session.removeListener(_scopeChanged);
    _credentials?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    if (!_identity ||
        !widget.active ||
        !widget.scopeCurrent() ||
        _busy.isNotEmpty) {
      return;
    }
    _epoch = _services.api.credentialEpoch;
    final generation = ++_generation;
    setState(() {
      _clear();
      _loading = true;
    });
    final rows = <Community>[], recommendations = <String, Recommendation>{};
    Object? partialError;
    try {
      final suggestions = await _services.discovery.currentCommunities(
        limit: 6,
      );
      if (!_activeGeneration(generation)) return;
      for (final suggestion in suggestions) {
        if (!_activeGeneration(generation)) return;
        try {
          final community = await _services.communities.byIdExact(
            suggestion.candidateId,
          );
          if (!_activeGeneration(generation)) return;
          rows.add(community);
          recommendations[community.id] = suggestion;
        } catch (error) {
          if (!_activeGeneration(generation)) return;
          if (error is! ApiException ||
              !(error.isForbidden || error.isNotFound)) {
            partialError ??= error;
          }
        }
      }
      var mayContinue = false;
      // Only a verified empty recommendation/visible hydrated set permits the directory fallback.
      if (rows.isEmpty && partialError == null) {
        final directory = await _services.communities.discoverExact();
        if (!_activeGeneration(generation)) return;
        rows.addAll(directory.items);
        mayContinue = directory.hasMore;
      }
      if (!_activeGeneration(generation)) return;
      setState(() {
        _communities = rows;
        _recommended = recommendations;
        _directoryMayContinue = mayContinue;
        _error = partialError;
        _loading = false;
      });
    } catch (error) {
      if (_activeGeneration(generation)) {
        setState(() {
          _error = error;
          _loading = false;
        });
      }
    }
  }

  bool _sameSelection(Community a, Community b) =>
      a.id == b.id &&
      a.ownerId == b.ownerId &&
      a.name == b.name &&
      a.visibility == b.visibility &&
      a.viewerRole == b.viewerRole &&
      a.viewerRequestPending == b.viewerRequestPending &&
      a.viewerBanned == b.viewerBanned &&
      a.quarantined == b.quarantined &&
      a.approvalRequired == b.approvalRequired &&
      a.canRead == b.canRead;
  void _replace(Community c) {
    _communities = [for (final old in _communities) old.id == c.id ? c : old];
  }

  Future<void> _join(Community c) async {
    final generation = _generation, id = c.id;
    if (!_selected(c, generation) ||
        !_eligible(c) ||
        _busy.contains(id) ||
        _review.contains(id) ||
        _outcomes.containsKey(id)) {
      return;
    }
    setState(() => _busy.add(id));
    try {
      final fresh = await _services.communities.byIdExact(id);
      if (!_selected(c, generation)) return;
      if (!_sameSelection(c, fresh) || !_eligible(fresh)) {
        setState(() {
          _replace(fresh);
          if (_eligible(fresh)) _review.add(id);
        });
        return;
      }
      final outcome = await _services.communities.joinExact(id);
      if (!_selected(c, generation)) return;
      setState(() {
        _outcomes[id] = outcome.state;
        if (outcome.community != null) _replace(outcome.community!);
      });
      if (_confirmed.add(id) && outcome.state == CommunityJoinState.joined) {
        if (!_activeGeneration(generation)) return;
        widget.onJoined();
        // Ranking feedback only for a real recommended target and confirmed membership.
        if (_recommended.containsKey(id) && _activeGeneration(generation)) {
          await _services.discovery.acceptRecommendation(
            domain: 'COMMUNITIES',
            candidateId: id,
          );
        }
      }
    } catch (_) {
      if (_activeGeneration(generation)) setState(() => _review.add(id));
    } finally {
      if (_activeGeneration(generation)) setState(() => _busy.remove(id));
    }
  }

  Future<void> _reviewCurrent(Community c) async {
    final generation = _generation, id = c.id;
    if (!_selected(c, generation) ||
        !_review.contains(id) ||
        _busy.contains(id)) {
      return;
    }
    setState(() => _busy.add(id));
    try {
      final fresh = await _services.communities.byIdExact(id);
      if (!_selected(c, generation)) return;
      // A fresh membership may be shown, but does not retroactively confirm an ambiguous join or count it.
      setState(() {
        _replace(fresh);
        _review.remove(id);
        _outcomes.remove(id);
      });
    } catch (error) {
      if (!_selected(c, generation)) return;
      if (error is ApiException && (error.isForbidden || error.isNotFound)) {
        setState(() {
          _communities = _communities.where((row) => row.id != id).toList();
          _recommended.remove(id);
          _review.remove(id);
        });
      } else if (mounted) {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (_activeGeneration(generation)) setState(() => _busy.remove(id));
    }
  }

  Widget _trailing(Community community, L10n l10n, BuildContext context) {
    final id = community.id, colors = context.colors, outcome = _outcomes[id];
    if (outcome == CommunityJoinState.joined || community.isMember) {
      return Icon(
        Icons.check,
        color: colors.success,
        semanticLabel: l10n.onboardingJoined,
      );
    }
    if (outcome == CommunityJoinState.requested ||
        community.viewerRequestPending) {
      return Text(l10n.communitiesRequestPending);
    }
    if (_busy.contains(id)) {
      return const SizedBox(
        width: 20,
        height: 20,
        child: CircularProgressIndicator.adaptive(),
      );
    }
    if (_review.contains(id)) {
      return TextButton(
        key: ValueKey('onboarding-community-review-$id'),
        onPressed: () => _reviewCurrent(community),
        child: Text(l10n.onboardingCommunityReview),
      );
    }
    return OutlinedButton(
      key: ValueKey('onboarding-community-join-$id'),
      onPressed: _eligible(community) && _current
          ? () => _join(community)
          : null,
      style: OutlinedButton.styleFrom(
        minimumSize: const Size(0, kTapTarget),
        padding: const EdgeInsets.symmetric(horizontal: Space.x12),
        textStyle: const TextStyle(fontSize: 13),
      ),
      child: Text(
        community.joinNeedsApproval
            ? l10n.communityDetailAskToJoin
            : l10n.actionJoin,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context), colors = context.colors;
    if (!widget.active) return const SizedBox.shrink();
    final visible = _current ? _communities : const <Community>[];
    return Column(
      children: [
        Padding(
          padding: const EdgeInsetsDirectional.fromSTEB(
            Space.x24,
            Space.x16,
            Space.x24,
            0,
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                l10n.onboardingCommunitiesTitle,
                style: Theme.of(context).textTheme.headlineSmall,
              ),
              const SizedBox(height: Space.x8),
              Text(
                l10n.onboardingCommunitiesBody,
                style: TextStyle(color: colors.textMuted, height: 1.45),
              ),
            ],
          ),
        ),
        Expanded(
          child: !_identity
              ? EmptyStateView(
                  title: l10n.onboardingCommunityUnavailable,
                  message: l10n.deleteAccountScreenSessionChanged,
                  icon: Icons.lock_outline,
                )
              : _loading
              ? const LoadingState()
              : visible.isEmpty && _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : visible.isEmpty
              ? EmptyStateView(
                  title: l10n.onboardingNothingToSuggest,
                  message: _directoryMayContinue
                      ? l10n.onboardingCommunityMoreMayExist
                      : l10n.onboardingCommunitiesEmpty,
                  icon: Icons.groups_outlined,
                  action: _directoryMayContinue
                      ? TextButton(
                          onPressed: _load,
                          child: Text(l10n.actionRetry),
                        )
                      : null,
                )
              : ListView(
                  padding: const EdgeInsets.symmetric(vertical: Space.x16),
                  children: [
                    if (_error != null)
                      NoticeBanner(
                        message: l10n.onboardingCommunityPartial,
                        icon: Icons.cloud_off_outlined,
                        onAction: _load,
                        actionLabel: l10n.actionRetry,
                      ),
                    for (final c in visible)
                      ListTile(
                        leading: Container(
                          width: 40,
                          height: 40,
                          alignment: Alignment.center,
                          decoration: BoxDecoration(
                            color: colors.surfaceSunken,
                            shape: BoxShape.circle,
                          ),
                          child: Icon(
                            Icons.groups_outlined,
                            size: 19,
                            color: colors.textMuted,
                          ),
                        ),
                        title: Text(
                          c.name,
                          style: const TextStyle(
                            fontSize: 14,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        subtitle: Text(
                          l10n.countMembers(c.memberCount),
                          style: TextStyle(
                            color: colors.textMuted,
                            fontSize: 12,
                          ),
                        ),
                        trailing: _trailing(c, l10n, context),
                      ),
                  ],
                ),
        ),
        SafeArea(
          child: Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(
              Space.x24,
              Space.x8,
              Space.x24,
              Space.x8,
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                FilledButton(
                  onPressed: _confirmed.isEmpty || !_current
                      ? null
                      : widget.onNext,
                  child: Text(l10n.actionNext),
                ),
                widget.skip,
              ],
            ),
          ),
        ),
      ],
    );
  }
}
