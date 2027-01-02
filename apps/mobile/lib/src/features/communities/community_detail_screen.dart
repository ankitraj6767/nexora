import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../models/post.dart';
import '../../models/cursor_page.dart';
import '../../services/post_service.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/states.dart';
import '../home/composer_screen.dart';
import '../home/post_card.dart';
import '../moderation/report_sheet.dart';
import 'community_events_section.dart';
import 'community_removal.dart';
import 'community_quarantine_notice.dart';

/// A community: its posts, its rules, and the controls for whoever is looking.
///
/// The three visibilities behave differently and this screen honours that rather than flattening it:
///
///  - `PUBLIC` — everything readable.
///  - `RESTRICTED` — name, description and rules are published so the join button is *findable*, while the
///    roster and posts answer `403`. So the page renders with a join prompt instead of an error.
///  - `PRIVATE` — a `404` to a non-member, identical to a community that does not exist. Nothing here can
///    distinguish the two, and it must not try.
///
/// The client renders from [Community.canRead] rather than inferring readability from the visibility value.
class CommunityDetailScreen extends StatefulWidget {
  const CommunityDetailScreen({super.key, required this.communityId});

  final String communityId;

  @override
  State<CommunityDetailScreen> createState() => _CommunityDetailScreenState();
}

enum _MembershipReview {
  preflight,
  unconfirmed,
  alreadyMember,
  alreadyRequested,
  privateLeft,
}

class _CommunityDetailScreenState extends State<CommunityDetailScreen> {
  Community? _community;
  List<Post> _posts = const [];
  String? _postsCursor;
  Post? _postsBoundary;
  final _postsSeenCursors = <String>{};
  final _postsSeenIds = <String>{};
  int _postsRead = 0;
  bool _postsLoadingMore = false, _postsRestartRequired = false;
  Object? _postsAppendError;

  /// Pinned posts, most recently pinned first (`GET /communities/{id}/pins`). Rendered above the timeline and
  /// removed from it, so a pinned post appears once.
  List<Post> _pins = const [];

  /// Posts with a pin or unpin in flight, so the control cannot be tapped twice.
  final Set<String> _pinBusy = {};

  /// Posts with a moderator removal in flight.
  final Set<String> _removeBusy = {};
  List<CommunityRule> _rules = const [];
  bool _rulesLoaded = false;
  List<CommunityAnnouncement> _announcements = const [];
  Object? _error, _rulesError, _postsError, _pinsError, _announcementsError;
  bool _loading = true,
      _sectionsLoading = false,
      _busy = false,
      _reportBusy = false;
  late final Services _services;
  String? _owner;
  late String _target;
  late int _epoch, _session;
  int _generation = 0;
  bool _visible = true, _deferred = false;
  StreamSubscription<void>? _credentials;
  Timer? _noticeExpiry;
  bool _noticeExpired = false;
  _MembershipReview? _membershipReview;
  ValueNotifier<bool> _retired = ValueNotifier(false);
  final List<ValueNotifier<bool>> _oldSignals = [];

  String? get _actor =>
      _services.api.hasSession &&
          _services.session.isValidated &&
          _services.session.status == AuthStatus.signedIn
      ? _services.session.profileCacheOwner
      : null;
  bool get _ownsScope =>
      mounted &&
      _owner != null &&
      _owner == _actor &&
      _epoch == _services.api.credentialEpoch &&
      _session == _services.api.sessionGeneration &&
      _target == widget.communityId;
  bool _current(int generation, String target) =>
      _ownsScope && generation == _generation && target == _target;
  bool _selected(Community community, int generation) =>
      _current(generation, community.id) &&
      identical(_community, community) &&
      !_loading;
  bool _canReport(Community community) =>
      _owner != null &&
      community.ownerId.isNotEmpty &&
      community.ownerId != _owner &&
      !community.isOwner;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _target = widget.communityId;
    _epoch = _services.api.credentialEpoch;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_sync);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _sync());
    _load();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _visible =
        TickerMode.valuesOf(context).enabled &&
        (ModalRoute.isCurrentOf(context) ?? true);
    if (_visible && _deferred) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _visible && _deferred && _ownsScope) _load();
      });
    }
  }

  @override
  void didUpdateWidget(CommunityDetailScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.communityId != widget.communityId) _sync();
  }

  void _retireProjection() {
    // Identity is invalid immediately, including any asynchronous callback.
    // A separate overlay cannot mark itself dirty during this route's build.
    _generation++;
    final old = _retired;
    _oldSignals.add(old);
    _retired = ValueNotifier(false);
    if (SchedulerBinding.instance.schedulerPhase ==
        SchedulerPhase.persistentCallbacks) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _oldSignals.contains(old)) old.value = true;
      });
    } else {
      old.value = true;
    }
  }

  void _retireTimelineRead() {
    _postsRead++;
    _postsLoadingMore = false;
  }

  void _adoptFirstTimeline(CursorPage<Post> result) {
    _posts = result.items;
    _postsCursor = result.nextCursor;
    _postsBoundary = result.items.isEmpty ? null : result.items.last;
    _postsSeenIds
      ..clear()
      ..addAll(result.items.map((row) => row.id));
    _postsSeenCursors.clear();
    if (_postsCursor != null) _postsSeenCursors.add(_postsCursor!);
    _postsError = null;
    _postsAppendError = null;
    _postsRestartRequired = false;
  }

  void _clearProjection() {
    _noticeExpiry?.cancel();
    _noticeExpiry = null;
    _noticeExpired = false;
    _community = null;
    _membershipReview = null;
    _retireTimelineRead();
    _posts = const [];
    _postsCursor = null;
    _postsBoundary = null;
    _postsSeenIds.clear();
    _postsSeenCursors.clear();
    _postsRestartRequired = false;
    _postsAppendError = null;
    _pins = const [];
    _rules = const [];
    _rulesLoaded = false;
    _announcements = const [];
    _error = null;
    _rulesError = null;
    _postsError = null;
    _pinsError = null;
    _announcementsError = null;
    _pinBusy.clear();
    _removeBusy.clear();
    _busy = false;
    _reportBusy = false;
    _sectionsLoading = false;
  }

  void _sync() {
    if (!mounted) return;
    final actor = _actor,
        epoch = _services.api.credentialEpoch,
        session = _services.api.sessionGeneration,
        target = widget.communityId;
    if (actor == _owner &&
        epoch == _epoch &&
        session == _session &&
        target == _target) {
      return;
    }
    _retireProjection();
    setState(() {
      _owner = actor;
      _epoch = epoch;
      _session = session;
      _target = target;
      _loading = false;
      _clearProjection();
      _deferred = actor != null && !_visible;
    });
    if (actor != null && _visible) _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_sync);
    _credentials?.cancel();
    _noticeExpiry?.cancel();
    _generation++;
    _owner = null;
    final signals = [_retired, ..._oldSignals];
    _oldSignals.clear();
    void retireAndDispose() {
      for (final signal in signals) {
        signal.value = true;
        signal.dispose();
      }
    }

    if (SchedulerBinding.instance.schedulerPhase ==
        SchedulerPhase.persistentCallbacks) {
      WidgetsBinding.instance.addPostFrameCallback((_) => retireAndDispose());
    } else {
      retireAndDispose();
    }
    super.dispose();
  }

  // A formerly readable section's definitive denial may mean the shell's gate changed.
  // Retire every prior projection and require a deliberate read, without probing further sections.
  bool _contentDenied(Community community, int generation, Object error) {
    if (!_selected(community, generation) ||
        !community.canRead ||
        error is! ApiException ||
        !(error.isForbidden || error.isNotFound)) {
      return false;
    }
    _retireProjection();
    setState(() {
      _clearProjection();
      _loading = false;
      _error = const FormatException('Community access unconfirmed');
    });
    return true;
  }

  void _scheduleNotice(Community community, int generation) {
    _noticeExpiry?.cancel();
    final notice = community.quarantineNotice;
    if (notice == null || !_selected(community, generation)) return;
    final remaining = notice.expiresAt.difference(DateTime.now().toUtc());
    if (remaining <= Duration.zero) {
      setState(() => _noticeExpired = true);
      return;
    }
    _noticeExpiry = Timer(remaining, () {
      if (_selected(community, generation)) {
        setState(() => _noticeExpired = true);
      }
    });
  }

  Future<void> _load() async {
    if (!_ownsScope) {
      if (mounted) setState(() => _loading = false);
      return;
    }
    _retireProjection();
    final generation = _generation, target = _target;
    setState(() {
      _clearProjection();
      _loading = true;
      _deferred = false;
    });
    Community community;
    try {
      community = await _services.communities.byIdExact(target);
      if (!_current(generation, target)) return;
    } catch (error) {
      if (_current(generation, target)) {
        setState(() {
          _error = error;
          _loading = false;
        });
      }
      return;
    }
    setState(() {
      _community = community;
      _loading = false;
      _sectionsLoading = true;
    });
    _scheduleNotice(community, generation);
    try {
      final rules = await _services.communities.rulesExact(target);
      if (!_selected(community, generation)) return;
      setState(() {
        _rules = rules;
        _rulesLoaded = true;
      });
    } catch (error) {
      if (!_selected(community, generation)) return;
      if (_contentDenied(community, generation, error)) return;
      setState(() => _rulesError = error);
    }
    if (community.canRead) {
      try {
        final read = ++_postsRead;
        final posts = await _services.posts.inCommunityPagedExact(target);
        if (!_selected(community, generation)) return;
        if (read == _postsRead) setState(() => _adoptFirstTimeline(posts));
      } catch (error) {
        if (!_selected(community, generation)) return;
        if (_contentDenied(community, generation, error)) return;
        setState(() => _postsError = error);
      }
      try {
        final pinRead = _postsRead;
        final pins = await _services.posts.communityPinsExact(target);
        if (!_selected(community, generation)) return;
        if (pinRead == _postsRead) setState(() => _pins = pins);
      } catch (error) {
        if (!_selected(community, generation)) return;
        if (_contentDenied(community, generation, error)) return;
        setState(() => _pinsError = error);
      }
      try {
        final announcements = await _services.communities.announcementsExact(
          target,
        );
        if (!_selected(community, generation)) return;
        setState(() => _announcements = announcements);
      } catch (error) {
        if (!_selected(community, generation)) return;
        if (_contentDenied(community, generation, error)) return;
        setState(() => _announcementsError = error);
      }
    }
    if (_selected(community, generation)) {
      setState(() => _sectionsLoading = false);
    }
  }

  Future<void> _report(Community community, int generation) async {
    if (!_selected(community, generation) ||
        !_canReport(community) ||
        _reportBusy ||
        _busy) {
      return;
    }
    final signal = _retired;
    setState(() => _reportBusy = true);
    bool current() => _selected(community, generation) && _canReport(community);
    Future<bool> preflight({bool retireOnFailure = false}) async {
      if (!current()) return false;
      var allowed = false;
      try {
        final fresh = await _services.communities.byIdExact(community.id);
        allowed =
            current() &&
            _canReport(fresh) &&
            fresh.ownerId == community.ownerId &&
            fresh.visibility == community.visibility &&
            fresh.viewerRole == community.viewerRole &&
            fresh.viewerBanned == community.viewerBanned &&
            fresh.canRead == community.canRead;
      } catch (_) {}
      if (!allowed && retireOnFailure && current()) {
        _retireProjection();
        setState(() {
          _clearProjection();
          _loading = false;
          _error = const FormatException('Unconfirmed community report target');
        });
      }
      return allowed;
    }

    try {
      if (!await preflight()) {
        if (mounted && current()) {
          showMessage(
            context,
            L10n.of(context).communityReportTargetUnavailable,
            isError: true,
          );
          await _load();
        }
        return;
      }
      if (!mounted || !current()) return;
      await showReportSheet(
        context,
        targetType: 'COMMUNITY',
        targetId: community.id,
        sourceSurface: 'COMMUNITY_DETAIL',
        targetScopeCurrent: current,
        targetScopeRetired: signal,
        targetPreflight: () => preflight(retireOnFailure: true),
      );
    } finally {
      if (current()) setState(() => _reportBusy = false);
    }
  }

  bool _canJoin(Community community) =>
      !community.isMember &&
      !community.viewerBanned &&
      !community.viewerRequestPending &&
      !community.quarantined &&
      community.visibility != 'PRIVATE';
  bool _canLeave(Community community) =>
      community.isMember && !community.isOwner && !community.viewerBanned;
  bool _sameMembershipSelection(Community before, Community fresh) =>
      before.id == fresh.id &&
      before.name == fresh.name &&
      before.ownerId == fresh.ownerId &&
      before.visibility == fresh.visibility &&
      before.viewerRole == fresh.viewerRole &&
      before.viewerBanned == fresh.viewerBanned &&
      before.viewerRequestPending == fresh.viewerRequestPending &&
      before.canRead == fresh.canRead &&
      before.quarantined == fresh.quarantined &&
      before.approvalRequired == fresh.approvalRequired;

  void _membershipUnavailable(
    int generation,
    String target,
    _MembershipReview review,
  ) {
    if (!_current(generation, target)) return;
    _retireProjection();
    setState(() {
      _clearProjection();
      _loading = false;
      _membershipReview = review;
    });
  }

  Future<Community?> _membershipPreflight(
    Community community,
    int generation, {
    required bool joining,
  }) async {
    if (!_selected(community, generation) ||
        _busy ||
        _reportBusy ||
        !(joining ? _canJoin(community) : _canLeave(community))) {
      return null;
    }
    setState(() => _busy = true);
    try {
      final fresh = await _services.communities.byIdExact(community.id);
      if (!_selected(community, generation)) return null;
      if (!_sameMembershipSelection(community, fresh) ||
          !(joining ? _canJoin(fresh) : _canLeave(fresh))) {
        _membershipUnavailable(
          generation,
          community.id,
          _MembershipReview.preflight,
        );
        return null;
      }
      return fresh;
    } catch (_) {
      if (_selected(community, generation)) {
        _membershipUnavailable(
          generation,
          community.id,
          _MembershipReview.preflight,
        );
      }
      return null;
    }
  }

  int _beginMembershipChange() {
    // Access may change at the server even before the response returns. Do not keep private
    // content or old membership controls available during an attempted admission/leave.
    _retireProjection();
    setState(() {
      _clearProjection();
      _loading = true;
      _busy = true;
    });
    return _generation;
  }

  Future<void> _join(Community community, int generation) async {
    final fresh = await _membershipPreflight(
      community,
      generation,
      joining: true,
    );
    if (fresh == null || !mounted || !_selected(community, generation)) return;
    final l10n = L10n.of(context),
        attempt = _beginMembershipChange(),
        target = fresh.id;
    try {
      final receipt = await _services.communities.joinExact(target);
      if (!mounted || !_current(attempt, target)) return;
      showMessage(
        context,
        receipt.state == CommunityJoinState.joined
            ? l10n.communityInvitesJoined
            : l10n.communityDetailRequestSent,
      );
      // Receipt is confirmed; a subsequent shell read may still be unavailable or changed.
      await _load();
    } catch (error) {
      if (!_current(attempt, target)) return;
      final review =
          error is ApiException &&
              error.status == 409 &&
              error.code == 'ALREADY_MEMBER'
          ? _MembershipReview.alreadyMember
          : error is ApiException &&
                error.status == 409 &&
                error.code == 'REQUEST_ALREADY_PENDING'
          ? _MembershipReview.alreadyRequested
          : _MembershipReview.unconfirmed;
      _membershipUnavailable(attempt, target, review);
    }
  }

  Future<void> _loadTimeline(
    Community community,
    int generation, {
    required bool append,
  }) async {
    if (!_selected(community, generation) ||
        !community.canRead ||
        _sectionsLoading ||
        _busy ||
        _pinBusy.isNotEmpty ||
        _removeBusy.isNotEmpty ||
        _postsLoadingMore) {
      return;
    }
    final cursor = append ? _postsCursor : null;
    if (append && (cursor == null || _postsRestartRequired)) return;
    final read = ++_postsRead;
    bool current() => _selected(community, generation) && read == _postsRead;
    setState(() {
      _postsLoadingMore = true;
      if (append) _postsAppendError = null;
    });
    try {
      final result = await _services.posts.inCommunityPagedExact(
        community.id,
        cursor: cursor,
      );
      if (!current()) return;
      if (append &&
          ((result.nextCursor != null &&
                  _postsSeenCursors.contains(result.nextCursor)) ||
              result.items.any((row) => _postsSeenIds.contains(row.id)) ||
              (_postsBoundary != null &&
                  result.items.isNotEmpty &&
                  !PostService.communityPostOlder(
                    _postsBoundary!,
                    result.items.first,
                  )))) {
        throw const FormatException(
          'Inconsistent community timeline continuation',
        );
      }
      setState(() {
        if (append) {
          _posts = [..._posts, ...result.items];
          _postsSeenIds.addAll(result.items.map((row) => row.id));
          if (result.items.isNotEmpty) _postsBoundary = result.items.last;
          _postsCursor = result.nextCursor;
          if (_postsCursor != null) _postsSeenCursors.add(_postsCursor!);
        } else {
          _adoptFirstTimeline(result);
        }
        _postsLoadingMore = false;
      });
    } catch (error) {
      if (!current() || _contentDenied(community, generation, error)) return;
      setState(() {
        _postsLoadingMore = false;
        if (append) {
          _postsAppendError = error;
          if (error is ApiException &&
              error.status == 400 &&
              error.code == 'INVALID_CURSOR') {
            _postsCursor = null;
            _postsRestartRequired = true;
          }
        } else if (_postsRestartRequired) {
          _postsAppendError = error;
        } else {
          _postsError = error;
        }
      });
    }
  }

  bool _postCurrent(Community community, int generation, Post post) =>
      _selected(community, generation) &&
      !_busy &&
      community.canRead &&
      (_posts.any((row) => identical(row, post)) ||
          _pins.any((row) => identical(row, post)));

  Future<void> _setPinned(
    Community community,
    int generation,
    Post post, {
    required bool pin,
  }) async {
    if (!_postCurrent(community, generation, post) ||
        !community.canModerate ||
        _pinBusy.contains(post.id)) {
      return;
    }
    final l10n = L10n.of(context), messenger = ScaffoldMessenger.of(context);
    setState(() => _pinBusy.add(post.id));
    showMessage(
      context,
      pin ? l10n.communityPinPinning : l10n.communityPinUnpinning,
    );
    int? timelineRead;
    try {
      if (pin) {
        await _services.posts.pinInCommunity(community.id, post.id);
      } else {
        await _services.posts.unpinInCommunity(community.id, post.id);
      }
      if (!_selected(community, generation)) return;
      timelineRead = ++_postsRead;
      setState(() => _postsLoadingMore = true);
      final pins = await _services.posts.communityPinsExact(community.id);
      if (!mounted ||
          !_selected(community, generation) ||
          timelineRead != _postsRead) {
        return;
      }
      final posts = await _services.posts.inCommunityPagedExact(community.id);
      if (!mounted ||
          !_selected(community, generation) ||
          timelineRead != _postsRead) {
        return;
      }
      setState(() {
        _pins = pins;
        _adoptFirstTimeline(posts);
        _pinsError = null;
        _postsLoadingMore = false;
      });
      messenger.hideCurrentSnackBar();
      showMessage(
        context,
        pin ? l10n.communityPinPinned : l10n.communityPinUnpinned,
      );
    } catch (error) {
      if (!mounted ||
          !_selected(community, generation) ||
          (timelineRead != null && timelineRead != _postsRead)) {
        return;
      }
      if (timelineRead != null &&
          _contentDenied(community, generation, error)) {
        return;
      }
      messenger.hideCurrentSnackBar();
      final atCap =
          error is ApiException && error.fieldCode('postId') == 'TOO_MANY_PINS';
      showMessage(
        context,
        atCap ? l10n.communityPinLimit : describeError(error),
        isError: true,
      );
    } finally {
      if (_selected(community, generation)) {
        setState(() {
          _pinBusy.remove(post.id);
          if (timelineRead != null && timelineRead == _postsRead) {
            _postsLoadingMore = false;
          }
        });
      }
    }
  }

  Future<void> _remove(Community community, int generation, Post post) async {
    if (!_postCurrent(community, generation, post) ||
        !community.canModerate ||
        _removeBusy.contains(post.id)) {
      return;
    }
    final l10n = L10n.of(context), signal = _retired;
    final choice = await showModalBottomSheet<CommunityRemovalChoice>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (context) => ValueListenableBuilder<bool>(
        valueListenable: signal,
        builder: (context, retired, _) =>
            retired || !_postCurrent(community, generation, post)
            ? SafeArea(
                child: Padding(
                  padding: const EdgeInsets.all(Space.x16),
                  child: Text(l10n.communityDetailUnavailableTitle),
                ),
              )
            : const CommunityRemovalSheet(),
      ),
    );
    if (choice == null || !_postCurrent(community, generation, post)) return;
    setState(() => _removeBusy.add(post.id));
    try {
      await _services.posts.removeFromCommunity(
        community.id,
        post.id,
        reason: choice.reason,
        note: choice.note,
      );
      if (!mounted || !_selected(community, generation)) return;
      setState(() {
        _retireTimelineRead();
        _posts = _posts.where((row) => row.id != post.id).toList();
        _pins = _pins.where((row) => row.id != post.id).toList();
      });
      showMessage(context, l10n.communityRemoved);
    } catch (error) {
      if (mounted && _selected(community, generation)) {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (_selected(community, generation)) {
        setState(() => _removeBusy.remove(post.id));
      }
    }
  }

  Future<void> _leave(Community community, int generation) async {
    if (!_selected(community, generation) ||
        _busy ||
        _reportBusy ||
        !_canLeave(community)) {
      return;
    }
    final l10n = L10n.of(context), signal = _retired;
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => ValueListenableBuilder<bool>(
        valueListenable: signal,
        builder: (context, retired, _) =>
            retired || !_selected(community, generation)
            ? AlertDialog(
                title: Text(l10n.communityDetailUnavailableTitle),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.of(context).pop(false),
                    child: Text(l10n.actionCancel),
                  ),
                ],
              )
            : AlertDialog(
                title: Text(l10n.communityDetailLeaveTitle),
                content: Text(l10n.communityDetailLeaveBody),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.of(context).pop(false),
                    child: Text(l10n.actionCancel),
                  ),
                  TextButton(
                    onPressed: () => Navigator.of(
                      context,
                    ).pop(_selected(community, generation)),
                    child: Text(l10n.actionLeave),
                  ),
                ],
              ),
      ),
    );
    if (ok != true || !_selected(community, generation)) return;
    final fresh = await _membershipPreflight(
      community,
      generation,
      joining: false,
    );
    if (fresh == null || !mounted || !_selected(community, generation)) return;
    final attempt = _beginMembershipChange(), target = fresh.id;
    try {
      await _services.communities.leaveExact(target);
      if (!mounted || !_current(attempt, target)) return;
      showMessage(context, l10n.communityDetailLeft);
      if (fresh.visibility == 'PRIVATE') {
        // Exact leave removed the member's access; never probe the private shell automatically.
        _membershipUnavailable(attempt, target, _MembershipReview.privateLeft);
        return;
      }
      await _load();
    } catch (_) {
      _membershipUnavailable(attempt, target, _MembershipReview.unconfirmed);
    }
  }

  Widget _membershipReviewView(_MembershipReview review) {
    final l10n = L10n.of(context);
    final title = switch (review) {
      _MembershipReview.preflight => l10n.communityMembershipBeforeUnavailable,
      _MembershipReview.unconfirmed => l10n.communityMembershipUnconfirmed,
      _MembershipReview.alreadyMember => l10n.communityMembershipAlreadyMember,
      _MembershipReview.alreadyRequested =>
        l10n.communityMembershipAlreadyRequested,
      _MembershipReview.privateLeft => l10n.communityDetailLeft,
    };
    final message = switch (review) {
      _MembershipReview.preflight => l10n.communityMembershipNoAction,
      _MembershipReview.privateLeft => l10n.communityMembershipPrivateLeft,
      _ => l10n.communityMembershipReviewBody,
    };
    return EmptyStateView(
      title: title,
      message: message,
      icon: review == _MembershipReview.privateLeft
          ? Icons.lock_outline
          : Icons.info_outline,
      action: review == _MembershipReview.privateLeft
          ? null
          : TextButton(onPressed: _load, child: Text(l10n.actionRetry)),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final community = _ownsScope ? _community : null, generation = _generation;

    return Scaffold(
      appBar: AppBar(
        title: Text(community?.name ?? l10n.communitiesTitle),
        actions: [
          if (community != null && _canReport(community))
            IconButton(
              key: const Key('community-report'),
              onPressed: _reportBusy || _busy
                  ? null
                  : () => _report(community, generation),
              icon: const Icon(Icons.flag_outlined),
              tooltip: l10n.communityReportAction,
            ),
          if (community != null && community.canModerate)
            IconButton(
              onPressed: () {
                if (_selected(community, generation)) {
                  context.push('/c/${community.id}/moderation');
                }
              },
              icon: const Icon(Icons.shield_outlined),
              tooltip: l10n.communitiesModeration,
            ),
          if (community != null && community.canAdminister)
            IconButton(
              onPressed: () {
                if (_selected(community, generation)) {
                  context.push('/c/${community.id}/settings');
                }
              },
              icon: const Icon(Icons.settings_outlined),
              tooltip: l10n.settingsTitle,
            ),
        ],
      ),
      floatingActionButton:
          community != null &&
              community.isMember &&
              community.canRead &&
              !community.quarantined &&
              !community.viewerBanned
          ? FloatingActionButton(
              onPressed: () {
                if (_selected(community, generation)) {
                  context.push(
                    '/compose',
                    extra: {
                      'communityId': community.id,
                      'communityName': community.name,
                      if (_rulesLoaded)
                        'communityRules': CommunityComposerRulesSnapshot(
                          community.id,
                          _rules,
                        ),
                    },
                  );
                }
              },
              tooltip: l10n.navCreate,
              child: const Icon(Icons.add),
            )
          : null,
      body: _loading
          ? const SkeletonFeed(rows: 3)
          : _membershipReview != null && _ownsScope
          ? _membershipReviewView(_membershipReview!)
          : _error != null
          ? ErrorStateView(error: _error!, onRetry: _load)
          : community == null
          ? EmptyStateView(
              title: l10n.communityDetailUnavailableTitle,
              message: l10n.communityDetailUnavailableBody,
              icon: Icons.lock_outline,
            )
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                children: [
                  _header(context, community, generation),
                  if (!community.canRead)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: Space.x32),
                      child: EmptyStateView(
                        title: community.viewerBanned
                            ? l10n.communityDetailUnavailableTitle
                            : l10n.communityDetailMembersOnly,
                        message: community.viewerBanned
                            ? l10n.communityDetailUnavailableBody
                            : l10n.communitiesRestrictedNotice,
                        icon: Icons.lock_outline,
                      ),
                    )
                  else ...[
                    if (_announcementsError != null)
                      _sectionNotice(l10n.communitiesAnnouncements),
                    if (_announcements.isNotEmpty) _announcementsBlock(context),
                    CommunityEventsSection(
                      key: ValueKey('community-events-$generation'),
                      community: community,
                      scopeCurrent: () => _selected(community, generation),
                      onAccessDenied: (error) =>
                          _contentDenied(community, generation, error),
                    ),
                    if (_sectionsLoading) const LinearProgressIndicator(),
                    if (_pinsError != null)
                      _sectionNotice(l10n.communityDetailPinsUnavailable),
                    if (_postsError != null) ...[
                      _sectionNotice(l10n.profilePosts),
                      TextButton(
                        key: const Key('community-posts-retry'),
                        onPressed: _postsLoadingMore || _sectionsLoading
                            ? null
                            : () => _loadTimeline(
                                community,
                                generation,
                                append: false,
                              ),
                        child: Text(l10n.actionRetry),
                      ),
                    ],
                    Padding(
                      padding: const EdgeInsets.all(Space.x12),
                      child: Text(l10n.communityDetailBoundedPosts),
                    ),
                    for (final post in _pins)
                      _postEntry(
                        context,
                        community,
                        generation,
                        post,
                        pinned: true,
                      ),
                    if (!_sectionsLoading &&
                        _postsError == null &&
                        _pinsError == null &&
                        _timeline.isEmpty &&
                        _pins.isEmpty &&
                        _postsCursor == null &&
                        !_postsRestartRequired &&
                        !_postsLoadingMore)
                      Padding(
                        padding: const EdgeInsets.symmetric(
                          vertical: Space.x40,
                        ),
                        child: EmptyStateView(
                          title: l10n.communityDetailEmptyWindow,
                          message: l10n.communityDetailBoundedPosts,
                          icon: Icons.article_outlined,
                        ),
                      )
                    else
                      for (final post in _timeline)
                        _postEntry(
                          context,
                          community,
                          generation,
                          post,
                          pinned: false,
                        ),
                    if (!_sectionsLoading && _postsLoadingMore)
                      const PaginationFooter(isLoading: true)
                    else if (_postsRestartRequired) ...[
                      Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: Space.x16,
                        ),
                        child: Text(
                          describeError(_postsAppendError!),
                          textAlign: TextAlign.center,
                        ),
                      ),
                      TextButton.icon(
                        key: const Key('community-posts-reload'),
                        onPressed: () =>
                            _loadTimeline(community, generation, append: false),
                        icon: const Icon(Icons.refresh),
                        label: Text(l10n.communityOwnPendingRefresh),
                      ),
                    ] else if (_postsAppendError != null)
                      PaginationFooter(
                        isLoading: false,
                        error: _postsAppendError,
                        onRetry: () =>
                            _loadTimeline(community, generation, append: true),
                      )
                    else if (_postsCursor != null && !_sectionsLoading)
                      TextButton(
                        key: const Key('community-posts-load-more'),
                        onPressed:
                            _pinBusy.isNotEmpty ||
                                _removeBusy.isNotEmpty ||
                                _busy
                            ? null
                            : () => _loadTimeline(
                                community,
                                generation,
                                append: true,
                              ),
                        child: Text(l10n.ownListLoadMore),
                      ),
                  ],
                  const SizedBox(height: Space.x40),
                ],
              ),
            ),
    );
  }

  /// The timeline without the pinned posts, which are already shown above it.
  List<Post> get _timeline {
    final pinned = _pins.map((post) => post.id).toSet();
    return _posts
        .where((post) => !pinned.contains(post.id))
        .toList(growable: false);
  }

  /// One post: a "Pinned" label above a pinned one, and for moderators Pin / Unpin in the post's overflow menu.
  Widget _postEntry(
    BuildContext context,
    Community community,
    int generation,
    Post post, {
    required bool pinned,
  }) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final busy = _pinBusy.contains(post.id);
    return Column(
      key: ValueKey('community-post-${pinned ? 'pinned-' : ''}${post.id}'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (pinned)
          Semantics(
            label: l10n.communityPinnedSemantics,
            excludeSemantics: true,
            child: Padding(
              padding: const EdgeInsetsDirectional.fromSTEB(
                Space.x16,
                Space.x12,
                Space.x16,
                0,
              ),
              child: Row(
                children: [
                  Icon(Icons.push_pin, size: 14, color: colors.accent),
                  const SizedBox(width: Space.x6),
                  Text(
                    l10n.communityPinnedLabel,
                    style: TextStyle(
                      color: colors.accentText,
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ],
              ),
            ),
          ),
        PostCard(
          post: post,
          privateScopeCurrent: () => _postCurrent(community, generation, post),
          privateScopeRetired: _retired,
          onChanged: () {
            if (_postCurrent(community, generation, post)) setState(() {});
          },
          onRemoved: () {
            if (_postCurrent(community, generation, post)) {
              setState(() {
                _retireTimelineRead();
                _posts = _posts.where((p) => p.id != post.id).toList();
                _pins = _pins.where((p) => p.id != post.id).toList();
              });
            }
          },
          // Moderator tools live in the post's own overflow menu rather than under every post, and only for
          // moderators — the server enforces the role either way.
          extraActions: community.canModerate
              ? [
                  PostCardAction(
                    key: ValueKey(
                      'community-${pinned ? 'unpin' : 'pin'}-${post.id}',
                    ),
                    icon: pinned ? Icons.push_pin_outlined : Icons.push_pin,
                    label: pinned ? l10n.communityUnpin : l10n.communityPin,
                    semanticsLabel: pinned
                        ? l10n.communityUnpinLabel(post.bylineTitle)
                        : l10n.communityPinLabel(post.bylineTitle),
                    enabled: !busy,
                    onSelected: () =>
                        _setPinned(community, generation, post, pin: !pinned),
                  ),
                  // Remove (V1078): published posts by somebody else only. A moderator's own post is deleted,
                  // not removed, and a held one is decided in the moderation queue — the server refuses both.
                  if (!post.isOwn &&
                      !post.pendingApproval &&
                      post.state == 'PUBLISHED')
                    PostCardAction(
                      key: ValueKey('community-remove-${post.id}'),
                      icon: Icons.remove_circle_outline,
                      label: l10n.communityRemovePost,
                      semanticsLabel: l10n.communityRemovePostLabel(
                        post.bylineTitle,
                      ),
                      enabled: !busy && !_removeBusy.contains(post.id),
                      onSelected: () => _remove(community, generation, post),
                    ),
                ]
              : const [],
        ),
      ],
    );
  }

  Widget _header(BuildContext context, Community community, int generation) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return Container(
      padding: const EdgeInsets.all(Space.x16),
      decoration: BoxDecoration(
        color: colors.surface,
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 52,
                height: 52,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: colors.surfaceSunken,
                  borderRadius: BorderRadius.circular(Radii.md),
                ),
                child: Icon(
                  Icons.groups_outlined,
                  size: 24,
                  color: colors.textMuted,
                ),
              ),
              const SizedBox(width: Space.x12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      community.name,
                      style: const TextStyle(
                        fontSize: 18,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    Text(
                      [
                        l10n.communityListMemberCount(
                          community.memberCount,
                          compactCount(community.memberCount),
                        ),
                        l10n.communityDetailPostCount(
                          community.postCount,
                          compactCount(community.postCount),
                        ),
                      ].join(' · '),
                      style: TextStyle(color: colors.textMuted, fontSize: 12),
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (community.description != null &&
              community.description!.isNotEmpty) ...[
            const SizedBox(height: Space.x12),
            Text(
              community.description!,
              style: const TextStyle(fontSize: 14, height: 1.45),
            ),
          ],
          const SizedBox(height: Space.x12),
          Wrap(
            spacing: Space.x6,
            runSpacing: Space.x6,
            children: [
              Pill(
                label: switch (community.visibility) {
                  'PUBLIC' => l10n.communitySettingsVisibilityPublic,
                  'RESTRICTED' => l10n.communitySettingsVisibilityRestricted,
                  'PRIVATE' => l10n.communitySettingsVisibilityPrivate,
                  _ => community.visibility,
                },
                icon: community.visibility == 'PUBLIC'
                    ? Icons.public
                    : Icons.lock_outline,
              ),
              if (community.category != null) Pill(label: community.category!),
              if (community.postApprovalRequired)
                Pill(
                  label: l10n.communityDetailPostsReviewed,
                  icon: Icons.fact_check_outlined,
                ),
              if (community.quarantined)
                Pill(
                  label: l10n.communityDetailQuarantined,
                  color: colors.warning,
                  background: colors.warningSubtle,
                  icon: Icons.warning_amber_outlined,
                ),
            ],
          ),
          if (community.quarantined &&
              community.isMember &&
              community.canRead &&
              !community.viewerBanned &&
              (community.quarantineNotice != null ||
                  community.quarantineNoticeUnavailable)) ...[
            const SizedBox(height: Space.x12),
            _quarantineNotice(context, community, generation),
          ],
          const SizedBox(height: Space.x16),
          if (community.viewerBanned)
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(Space.x12),
              decoration: BoxDecoration(
                color: colors.dangerSubtle,
                borderRadius: BorderRadius.circular(Radii.md),
              ),
              child: Text(
                l10n.communityDetailBanned,
                style: TextStyle(color: colors.danger, fontSize: 13),
              ),
            )
          else
            Row(
              children: [
                Expanded(
                  child: community.isMember
                      ? OutlinedButton(
                          // The owner cannot leave — ownership has to be transferred first, which the
                          // server enforces. Disabling the control is clearer than letting it fail.
                          onPressed: _busy || _reportBusy || community.isOwner
                              ? null
                              : () => _leave(community, generation),
                          child: Text(
                            community.isOwner
                                ? l10n.communityDetailYouOwn
                                : l10n.actionLeave,
                          ),
                        )
                      : community.viewerRequestPending
                      ? OutlinedButton(
                          onPressed: null,
                          child: Text(l10n.communitiesRequestPending),
                        )
                      : FilledButton(
                          onPressed:
                              _busy || _reportBusy || !_canJoin(community)
                              ? null
                              : () => _join(community, generation),
                          child: Text(
                            community.joinNeedsApproval
                                ? l10n.communityDetailAskToJoin
                                : l10n.actionJoin,
                          ),
                        ),
                ),
                const SizedBox(width: Space.x8),
                OutlinedButton(
                  onPressed: community.canRead
                      ? () {
                          if (_selected(community, generation)) {
                            context.push('/c/${community.id}/members');
                          }
                        }
                      : null,
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(kTapTarget, kTapTarget),
                  ),
                  child: const Icon(Icons.people_outline, size: 18),
                ),
              ],
            ),
          if (_rulesError != null) _sectionNotice(l10n.communitiesRules),
          if (_rules.isNotEmpty) ...[
            const SizedBox(height: Space.x16),
            Material(
              color: Colors.transparent,
              child: ExpansionTile(
                tilePadding: EdgeInsets.zero,
                childrenPadding: const EdgeInsets.only(bottom: Space.x8),
                title: Text(
                  l10n.communityModerationTabWithCount(
                    l10n.communitiesRules,
                    _rules.length,
                  ),
                  style: const TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                children: [
                  for (final rule in _rules)
                    Padding(
                      padding: const EdgeInsets.only(bottom: Space.x8),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          // Numbered by the server's own `position`, which past moderation decisions cite —
                          // so this is not a list index.
                          Text(
                            '${rule.position}.',
                            style: TextStyle(
                              color: colors.textSubtle,
                              fontSize: 13,
                            ),
                          ),
                          const SizedBox(width: Space.x8),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  rule.title,
                                  style: const TextStyle(
                                    fontSize: 13,
                                    fontWeight: FontWeight.w500,
                                  ),
                                ),
                                if (rule.detail != null &&
                                    rule.detail!.isNotEmpty)
                                  Text(
                                    rule.detail!,
                                    style: TextStyle(
                                      color: colors.textMuted,
                                      fontSize: 12,
                                      height: 1.35,
                                    ),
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
          ],
        ],
      ),
    );
  }

  Widget _quarantineNotice(
    BuildContext context,
    Community community,
    int generation,
  ) {
    final l10n = L10n.of(context), notice = community.quarantineNotice;
    if (!_selected(community, generation) ||
        !community.canRead ||
        !community.isMember ||
        community.viewerBanned) {
      return const SizedBox.shrink();
    }
    if (notice == null || _noticeExpired || !notice.activeAt(DateTime.now())) {
      return NoticeBanner(
        key: const Key('community-quarantine-unavailable'),
        message: l10n.communityQuarantineNoticeUnavailable,
        icon: Icons.info_outline,
        tone: NoticeTone.warning,
        onAction: _load,
        actionLabel: l10n.actionRetry,
      );
    }
    final local = notice.expiresAt.toLocal(),
        material = MaterialLocalizations.of(context);
    final date = material.formatFullDate(local),
        time = material.formatTimeOfDay(
          TimeOfDay.fromDateTime(local),
          alwaysUse24HourFormat: MediaQuery.alwaysUse24HourFormatOf(context),
        );
    return NoticeBanner(
      key: const Key('community-quarantine-public-notice'),
      icon: Icons.warning_amber_outlined,
      tone: NoticeTone.warning,
      message: l10n.communityQuarantinePublicNotice(
        communityQuarantineReasonLabel(l10n, notice.reasonCode),
        '$date, $time',
      ),
    );
  }

  Widget _sectionNotice(String name) {
    final l10n = L10n.of(context);
    return Padding(
      padding: const EdgeInsets.all(Space.x12),
      child: NoticeBanner(
        message: l10n.communityDetailSectionUnavailable(name),
        onAction: _load,
        actionLabel: l10n.actionRetry,
      ),
    );
  }

  Widget _announcementsBlock(BuildContext context) {
    final colors = context.colors;
    return Container(
      margin: const EdgeInsets.all(Space.x12),
      padding: const EdgeInsets.all(Space.x12),
      decoration: BoxDecoration(
        color: colors.accentSubtle,
        borderRadius: BorderRadius.circular(Radii.lg),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.campaign_outlined, size: 16, color: colors.accent),
              const SizedBox(width: Space.x6),
              Text(
                L10n.of(context).communitiesAnnouncements,
                style: TextStyle(
                  color: colors.accentText,
                  fontWeight: FontWeight.w600,
                  fontSize: 13,
                ),
              ),
            ],
          ),
          const SizedBox(height: Space.x8),
          for (final announcement in _announcements.take(3))
            Padding(
              padding: const EdgeInsets.only(bottom: Space.x6),
              child: Text(
                announcement.body,
                style: const TextStyle(fontSize: 13, height: 1.4),
              ),
            ),
        ],
      ),
    );
  }
}
