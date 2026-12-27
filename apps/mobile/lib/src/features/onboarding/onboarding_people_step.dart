import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/search.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// GET recommendations can record SHOWN. Do not fetch an offstage step, and
/// never use its absence as proof of a previously attempted follow.
class OnboardingPeopleStep extends StatefulWidget {
  const OnboardingPeopleStep({
    super.key,
    required this.active,
    required this.scopeCurrent,
    required this.onNext,
    required this.onFollowed,
    required this.onAttempting,
  });

  final bool active;
  final bool Function() scopeCurrent;
  final VoidCallback onNext, onFollowed;
  final ValueChanged<bool> onAttempting;

  @override
  State<OnboardingPeopleStep> createState() => _OnboardingPeopleStepState();
}

class _OnboardingPeopleStepState extends State<OnboardingPeopleStep> {
  late final Services _services;
  late final String? _owner;
  late final int _session;
  late int _epoch;
  int _generation = 0;
  StreamSubscription<void>? _credentials;
  List<Recommendation> _people = const [];
  Map<String, UserSummary> _profiles = const {};
  final _outcomes = <String, FollowOutcome>{};
  // A previously attempted target remains read-only even if the same account
  // refreshes its credentials while the receipt is in flight.
  final _dispatched = <String>{},
      _review = <String>{},
      _reviewedNone = <String>{};
  String? _busyId;
  bool _loading = false, _attempting = false, _retired = false;
  Object? _error;

  bool get _identity =>
      mounted &&
      !_retired &&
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
      _epoch == _services.api.credentialEpoch;
  bool _activeGeneration(int generation) =>
      _current && _generation == generation;
  bool _selected(Recommendation row, int generation) =>
      _activeGeneration(generation) &&
      _people.any((r) => identical(row, r)) &&
      _profiles.containsKey(row.candidateId);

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
    if (widget.active) _scheduleLoad();
  }

  void _scheduleLoad() {
    _loading = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_current) _load();
    });
  }

  @override
  void didUpdateWidget(OnboardingPeopleStep oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.active != widget.active) {
      _clear();
      if (_current) _scheduleLoad();
    }
  }

  void _clear({bool retire = false}) {
    final wasAttempting = _attempting;
    _generation++;
    _people = const [];
    _profiles = const {};
    _outcomes.clear();
    _review.clear();
    _reviewedNone.clear();
    if (retire) _dispatched.clear();
    _busyId = null;
    _attempting = _loading = false;
    _error = null;
    if (wasAttempting) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && !_attempting) widget.onAttempting(false);
      });
    }
  }

  void _scopeChanged() {
    if (!mounted || _retired) return;
    if (!_identity) {
      setState(() {
        _retired = true;
        _clear(retire: true);
      });
      return;
    }
    if (_epoch != _services.api.credentialEpoch) {
      setState(() {
        _epoch = _services.api.credentialEpoch;
        _clear();
        // Explicit review/reload only. An earlier GET may already have
        // recorded SHOWN, so do not restart it automatically.
        _error = const FormatException('People suggestions scope unavailable');
      });
    }
  }

  @override
  void dispose() {
    _services.session.removeListener(_scopeChanged);
    _credentials?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    if (!_current || _busyId != null) return;
    _clear();
    final generation = _generation;
    setState(() => _loading = true);
    try {
      final recommendations = await _services.discovery.currentPeople(
        limit: 12,
      );
      if (!_activeGeneration(generation)) return;
      final ids = recommendations
          .map((r) => r.candidateId)
          .where((id) => id != _owner)
          .toSet();
      final profiles = await _services.profiles.recommendationSummariesExact(
        _owner!,
        ids,
      );
      if (!_activeGeneration(generation)) return;
      setState(() {
        _profiles = profiles;
        _people = [
          for (final row in recommendations)
            if (profiles.containsKey(row.candidateId)) row,
        ];
        _review.addAll(_dispatched.where(profiles.containsKey));
        _loading = false;
      });
    } catch (error) {
      if (_activeGeneration(generation)) {
        setState(() {
          _loading = false;
          _error = error;
        });
      }
    }
  }

  void _remove(String id) {
    _people = _people.where((r) => r.candidateId != id).toList(growable: false);
    _profiles = Map.of(_profiles)..remove(id);
    _review.remove(id);
    _reviewedNone.remove(id);
    _outcomes.remove(id);
  }

  Future<void> _follow(Recommendation row) async {
    final id = row.candidateId, generation = _generation;
    if (!_selected(row, generation) ||
        _busyId != null ||
        _dispatched.contains(id) ||
        _outcomes.containsKey(id)) {
      return;
    }
    setState(() => _busyId = id);
    try {
      final standing = await _services.social.ownFollowStandingExact(id);
      if (!_selected(row, generation)) return;
      if (standing != null) {
        // Existing follow/request verified; don't dispatch, count or accept a
        // recommendation for an action that wasn't created here.
        setState(() => _outcomes[id] = standing);
        return;
      }
      _dispatched.add(id);
      _attempting = true;
      widget.onAttempting(true);
      final outcome = await _services.social.follow(id);
      if (!_selected(row, generation)) return;
      setState(() {
        _outcomes[id] = outcome;
        _attempting = false;
      });
      widget.onAttempting(false);
      if (outcome == FollowOutcome.following && _selected(row, generation)) {
        widget.onFollowed();
        _services.analytics.record(
          'follow_created',
          properties: {'targetUserId': id, 'source': 'onboarding'},
        );
        if (_selected(row, generation)) {
          await _services.discovery.acceptRecommendation(
            domain: 'PEOPLE',
            candidateId: id,
          );
        }
      }
      // REQUESTED is honest pending; no count, created analytics or accept.
    } catch (error) {
      if (!_selected(row, generation)) return;
      setState(() {
        if (error is ApiException && (error.isForbidden || error.isNotFound)) {
          _remove(id);
        } else {
          _review.add(id);
        }
      });
    } finally {
      if (_activeGeneration(generation)) {
        if (_attempting) widget.onAttempting(false);
        setState(() {
          _attempting = false;
          _busyId = null;
        });
      }
    }
  }

  Future<void> _reviewCurrent(Recommendation row) async {
    final id = row.candidateId, generation = _generation;
    if (!_selected(row, generation) ||
        _busyId != null ||
        !_review.contains(id)) {
      return;
    }
    setState(() => _busyId = id);
    try {
      final standing = await _services.social.ownFollowStandingExact(id);
      if (!_selected(row, generation)) return;
      setState(() {
        _review.remove(id);
        if (standing != null) {
          _outcomes[id] = standing;
        } else if (_dispatched.contains(id)) {
          _reviewedNone.add(id);
        }
      });
    } catch (error) {
      if (!_selected(row, generation)) return;
      if (error is ApiException && (error.isForbidden || error.isNotFound)) {
        setState(() => _remove(id));
      } else if (mounted) {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (_activeGeneration(generation)) setState(() => _busyId = null);
    }
  }

  Widget _trailing(Recommendation row, L10n l) {
    final id = row.candidateId;
    if (_outcomes[id] == FollowOutcome.following) {
      return Icon(
        Icons.check,
        color: context.colors.success,
        semanticLabel: l.actionFollowing,
      );
    }
    if (_outcomes[id] == FollowOutcome.pending) return Text(l.actionRequested);
    if (_busyId == id) {
      return const SizedBox(
        width: 20,
        height: 20,
        child: CircularProgressIndicator.adaptive(),
      );
    }
    if (_review.contains(id)) {
      return TextButton(
        key: ValueKey('onboarding-people-review-$id'),
        onPressed: _busyId == null ? () => _reviewCurrent(row) : null,
        child: Text(l.onboardingPeopleReview),
      );
    }
    if (_reviewedNone.contains(id)) {
      return ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 112),
        child: Text(
          l.onboardingPeopleNoConfirmedFollow,
          textAlign: TextAlign.end,
        ),
      );
    }
    return OutlinedButton(
      key: ValueKey('onboarding-people-follow-$id'),
      onPressed: _busyId == null && _current ? () => _follow(row) : null,
      style: OutlinedButton.styleFrom(
        minimumSize: const Size(0, kTapTarget),
        padding: const EdgeInsets.symmetric(horizontal: Space.x12),
        textStyle: const TextStyle(fontSize: 13),
      ),
      child: Text(l.actionFollow),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (!widget.active) return const SizedBox.shrink();
    final l = L10n.of(context), colors = context.colors;
    final visible = _current ? _people : const <Recommendation>[];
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
                l.onboardingPeopleTitle,
                style: Theme.of(context).textTheme.titleLarge,
              ),
              const SizedBox(height: Space.x8),
              Text(
                l.onboardingPeopleBody,
                style: TextStyle(color: colors.textMuted, height: 1.45),
              ),
            ],
          ),
        ),
        Expanded(
          child: !_identity
              ? EmptyStateView(
                  title: l.editProfileScopeUnavailable,
                  message: l.editProfileScopeUnavailableBody,
                )
              : _loading
              ? const LoadingState()
              : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : visible.isEmpty
              ? EmptyStateView(
                  title: l.onboardingNothingToSuggest,
                  message: l.onboardingPeopleEmpty,
                  icon: Icons.person_search_outlined,
                )
              : ListView(
                  padding: const EdgeInsets.symmetric(vertical: Space.x16),
                  children: [
                    for (final row in visible)
                      ListTile(
                        leading: Avatar(
                          label: _profiles[row.candidateId]!.title,
                          seed: row.candidateId,
                        ),
                        title: Text(
                          _profiles[row.candidateId]!.title,
                          style: const TextStyle(
                            fontSize: 14,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        subtitle: Text(
                          l.discoverSuggested,
                          style: TextStyle(
                            color: colors.textMuted,
                            fontSize: 12,
                          ),
                        ),
                        trailing: _trailing(row, l),
                      ),
                  ],
                ),
        ),
        SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(Space.x24),
            child: SizedBox(
              width: double.infinity,
              child: FilledButton(
                key: const Key('onboarding-people-next'),
                onPressed: _current && !_attempting ? widget.onNext : null,
                child: Text(l.actionNext),
              ),
            ),
          ),
        ),
      ],
    );
  }
}
