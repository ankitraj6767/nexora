import 'dart:async';

import 'package:flutter/foundation.dart' show ValueListenable;
import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/post.dart';
import '../../models/cursor_page.dart';
import '../../services/post_service.dart';
import '../../models/profile.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/birthday_format.dart';
import '../../util/external_links.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/external_link_sheet.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/post_media.dart';
import '../media/media_viewer_screen.dart';
import '../../widgets/states.dart';
import '../home/post_card.dart';
import '../moderation/report_sheet.dart';
import '../stories/highlights_row.dart';
import 'profile_communities_tab.dart';
import 'profile_reels_tab.dart';
import '../../theme/brand.dart';

/// A profile — the viewer's own when [handle] is null, somebody else's otherwise.
///
/// One screen for both because they are the same object with a different set of available actions, and
/// two screens would mean two places that render a bio and drift apart. The distinction is carried by
/// `isSelf`, which the **server** decides.
///
/// What the server withholds, this screen shows as withheld rather than as zero. A hidden follower list
/// comes back absent, not empty, and "—" is the honest rendering: `0 followers` is a claim the server
/// never made.
class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key, this.handle});

  /// A handle or a user id. Null means "me".
  final String? handle;

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  Profile? _profile;
  Relationship? _relationship;
  List<Post> _posts = const [];
  String? _postsCursor;
  Post? _postsBoundary;
  final _postsSeenCursors = <String>{};
  final _postsSeenIds = <String>{};
  int _postsRead = 0;
  bool _postsLoadingMore = false, _postsRestartRequired = false;
  bool _postsOnlyRetry = false;
  Object? _postsAppendError;
  ValueNotifier<bool> _postsRetired = ValueNotifier(false);
  Object? _error, _postsError;
  bool _loading = true;
  bool _actionBusy = false;

  /// Whether the viewer has restricted this account, as far as this screen knows. The API never reports it
  /// (`RelationshipResponse` omits it on purpose), so it starts null — unknown, both actions offered — and is set
  /// only by a restrict or unrestrict made here. The restricted person's view of the viewer shows none of it.
  bool? _restricted;

  /// True when the profile came from the on-device LRU because the network was unreachable.
  bool _fromCache = false;

  bool get _isOwnRoute => widget.handle == null;

  late final Services _services;
  late int _scopeSession, _scopeEpoch;
  String? _scopeRoute;
  int _scopeRevision = 0;
  ValueNotifier<bool> _scopeRetired = ValueNotifier(false);
  final _retiredSignals = <ValueNotifier<bool>>[];
  Route<dynamic>? _dialog;
  NavigatorState? _dialogNavigator;
  String? _scopeOwner;
  int _loadSequence = 0;
  StreamSubscription<void>? _credentialChanges;

  bool get _ownsScope =>
      _scopeOwner != null &&
      _scopeOwner == _services.session.profileCacheOwner &&
      _scopeSession == _services.api.sessionGeneration &&
      _scopeEpoch == _services.api.credentialEpoch &&
      _scopeRoute == widget.handle;

  bool _ownsAction(String? owner, int session, int revision) =>
      mounted &&
      _ownsScope &&
      owner == _scopeOwner &&
      session == _scopeSession &&
      revision == _scopeRevision;

  void _syncScope() {
    final owner = _services.session.profileCacheOwner;
    final session = _services.api.sessionGeneration,
        epoch = _services.api.credentialEpoch;
    final route = widget.handle;
    if (!mounted ||
        (_scopeOwner == owner &&
            _scopeSession == session &&
            _scopeEpoch == epoch &&
            _scopeRoute == route)) {
      return;
    }
    _retireDialog();
    _scopeRetired.value = true;
    _retiredSignals.add(_scopeRetired);
    _scopeRetired = ValueNotifier(false);
    _scopeOwner = owner;
    _scopeSession = session;
    _scopeEpoch = epoch;
    _scopeRoute = route;
    _scopeRevision++;
    _loadSequence++;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) ScaffoldMessenger.maybeOf(context)?.hideCurrentSnackBar();
    });
    setState(() {
      _profile = null;
      _relationship = null;
      _clearPostsProjection();
      _error = null;
      _loading = true;
      _actionBusy = false;
      _restricted = null;
      _fromCache = false;
    });
    if (owner != null) _load();
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scopeOwner = _services.session.profileCacheOwner;
    _scopeSession = _services.api.sessionGeneration;
    _scopeEpoch = _services.api.credentialEpoch;
    _scopeRoute = widget.handle;
    _services.session.addListener(_syncScope);
    _credentialChanges = _services.api.credentialEpochChanges.listen(
      (_) => _syncScope(),
    );
    _load();
  }

  @override
  void didUpdateWidget(covariant ProfileScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncScope();
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _credentialChanges?.cancel();
    _retireDialog();
    _scopeRetired.value = true;
    _scopeRetired.dispose();
    _postsRetired.value = true;
    _postsRetired.dispose();
    for (final signal in _retiredSignals) {
      signal.dispose();
    }
    super.dispose();
  }

  void _retirePostsRead() {
    _postsRead++;
    _postsLoadingMore = false;
  }

  void _retirePostsCards() {
    final old = _postsRetired;
    _retiredSignals.add(old);
    _postsRetired = ValueNotifier(false);
    if (SchedulerBinding.instance.schedulerPhase ==
        SchedulerPhase.persistentCallbacks) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _retiredSignals.contains(old)) old.value = true;
      });
    } else {
      old.value = true;
    }
  }

  void _clearPostsProjection() {
    _retirePostsRead();
    _retirePostsCards();
    _posts = const [];
    _postsCursor = null;
    _postsBoundary = null;
    _postsSeenIds.clear();
    _postsSeenCursors.clear();
    _postsError = null;
    _postsAppendError = null;
    _postsRestartRequired = false;
    _postsOnlyRetry = false;
  }

  void _adoptFirstPosts(CursorPage<Post> result) {
    _retirePostsCards();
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
    _postsOnlyRetry = false;
  }

  Future<CursorPage<Post>> _readPosts(Profile profile, {String? cursor}) {
    // The registered own route uses the own native lane; a handle route
    // retains its author lane even when that profile is oneself.
    if (_isOwnRoute && (!profile.isSelf || profile.userId != _scopeOwner)) {
      throw const FormatException('Unconfirmed own profile timeline');
    }
    return _services.posts.byAuthorPagedExact(
      profile.userId,
      viewerOwn: profile.isSelf,
      ownRoute: _isOwnRoute,
      cursor: cursor,
    );
  }

  Future<void> _loadPosts(Profile profile, {required bool append}) async {
    final owner = _scopeOwner,
        session = _scopeSession,
        revision = _scopeRevision;
    bool selected() =>
        _ownsAction(owner, session, revision) &&
        identical(_profile, profile) &&
        !_loading;
    if (!selected() || _postsLoadingMore || _actionBusy) return;
    final cursor = append ? _postsCursor : null;
    if (append && (cursor == null || _postsRestartRequired)) return;
    final read = ++_postsRead;
    bool current() => selected() && read == _postsRead;
    setState(() {
      _postsLoadingMore = true;
      if (append) _postsAppendError = null;
    });
    try {
      final result = await _readPosts(profile, cursor: cursor);
      if (!current()) return;
      if (append &&
          ((result.nextCursor != null &&
                  _postsSeenCursors.contains(result.nextCursor)) ||
              result.items.any((row) => _postsSeenIds.contains(row.id)) ||
              (_postsBoundary != null &&
                  result.items.isNotEmpty &&
                  !PostService.signedTimelinePostOlder(
                    _postsBoundary!,
                    result.items.first,
                  )))) {
        throw const FormatException(
          'Inconsistent profile timeline continuation',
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
          _adoptFirstPosts(result);
        }
        _postsLoadingMore = false;
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        _postsLoadingMore = false;
        if (error is ApiException && (error.isForbidden || error.isNotFound)) {
          _clearPostsProjection();
          _postsOnlyRetry = true;
          _postsError = error;
        } else if (append) {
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

  Future<void> _load() async {
    if (!_ownsScope) return;
    final sequence = ++_loadSequence;
    bool current() => mounted && _ownsScope && sequence == _loadSequence;
    setState(() {
      _loading = true;
      _error = null;
      _clearPostsProjection();
    });
    final services = _services;

    try {
      final Profile profile;
      var fromCache = false;
      if (_isOwnRoute) {
        final me = services.session.me;
        if (me == null) throw StateError('No session');
        profile = me;
      } else {
        // Falls back to the small on-device cache of recently viewed profiles when offline, and says so.
        final result = await services.profiles.byHandleCached(widget.handle!);
        profile = Profile.fromJson(result.json);
        fromCache = result.fromCache;
      }

      if (!current()) return;
      CursorPage<Post>? posts;
      Object? postsError;
      try {
        posts = await _readPosts(profile);
      } catch (error) {
        postsError = error;
      }

      if (!current()) return;
      Relationship? relationship;
      if (!profile.isSelf) {
        try {
          relationship = await services.social.relationship(profile.userId);
        } catch (_) {
          // A missing relationship receipt is not an unfollowed state.
        }
      }

      if (!current()) return;
      setState(() {
        _profile = profile;
        _relationship = relationship;
        if (posts != null) _adoptFirstPosts(posts);
        _postsError = postsError;
        _fromCache = fromCache;
        _loading = false;
      });
      services.analytics.record(
        'profile_viewed',
        properties: {
          'targetUserId': profile.userId,
          'isOwn': profile.isSelf,
          'relationship': relationship == null
              ? null
              : relationship.friends
              ? 'FRIEND'
              : relationship.following
              ? 'FOLLOWING'
              : relationship.followPending == false
              ? 'NONE'
              : null,
        },
      );
    } catch (error) {
      if (!current()) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  void _retireDialog() {
    final route = _dialog, navigator = _dialogNavigator;
    _dialog = null;
    _dialogNavigator = null;
    if (route == null || navigator == null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (navigator.mounted && route.isActive) navigator.removeRoute(route);
    });
  }

  Future<bool> _confirmCurrent({
    required String title,
    required String message,
    required String confirmLabel,
  }) async {
    if (!_ownsScope || _dialog != null) return false;
    final owner = _scopeOwner,
        session = _scopeSession,
        revision = _scopeRevision;
    bool current() => _ownsAction(owner, session, revision);
    final l10n = L10n.of(context), colors = context.colors;
    final navigator = Navigator.of(context, rootNavigator: true);
    final route = DialogRoute<bool>(
      context: context,
      themes: InheritedTheme.capture(from: context, to: navigator.context),
      builder: (ctx) => current()
          ? AlertDialog(
              title: Text(title),
              content: Text(message),
              actions: [
                TextButton(
                  onPressed: () => Navigator.of(ctx).pop(false),
                  child: Text(l10n.actionCancel),
                ),
                TextButton(
                  onPressed: () => Navigator.of(ctx).pop(current()),
                  style: TextButton.styleFrom(foregroundColor: colors.danger),
                  child: Text(confirmLabel),
                ),
              ],
            )
          : const SizedBox.shrink(),
    );
    _dialog = route;
    _dialogNavigator = navigator;
    final result = await navigator.push(route);
    if (_dialog == route) {
      _dialog = null;
      _dialogNavigator = null;
    }
    return current() && result == true;
  }

  Future<void> _runAction(
    Future<void> Function() action, {
    String? success,
  }) async {
    if (!_ownsScope || _actionBusy) return;
    final owner = _scopeOwner;
    final session = _scopeSession;
    final revision = _scopeRevision;
    setState(() => _actionBusy = true);
    try {
      await action();
      if (!_ownsAction(owner, session, revision)) return;
      await _load();
      if (mounted && _ownsAction(owner, session, revision) && success != null) {
        showMessage(context, success);
      }
    } catch (error) {
      if (mounted && _ownsAction(owner, session, revision)) {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (_ownsAction(owner, session, revision)) {
        setState(() => _actionBusy = false);
      }
    }
  }

  Future<void> _follow(Profile profile) async {
    if (!_ownsScope || !identical(_profile, profile)) return;
    final owner = _scopeOwner;
    final session = _scopeSession;
    final revision = _scopeRevision;
    final words = L10n.of(context);
    await _runAction(() async {
      final outcome = await _services.social.follow(profile.userId);
      if (!mounted || !_ownsAction(owner, session, revision)) return;
      if (outcome == FollowOutcome.following) {
        _services.analytics.record(
          'follow_created',
          properties: {'targetUserId': profile.userId, 'source': 'profile'},
        );
      } else {
        showMessage(context, words.profileRequestSent);
      }
    });
  }

  Future<void> _cancelFollowRequest(Profile profile) async {
    if (!_ownsScope ||
        !identical(_profile, profile) ||
        _relationship?.followPending != true) {
      return;
    }
    final owner = _scopeOwner;
    final session = _scopeSession;
    final revision = _scopeRevision;
    final words = L10n.of(context);
    final confirmed = await _confirmCurrent(
      title: words.profileCancelFollowRequestTitle(profile.title),
      message: words.profileCancelFollowRequestBody,
      confirmLabel: words.profileCancelFollowRequest,
    );
    if (!confirmed ||
        !_ownsAction(owner, session, revision) ||
        _relationship?.followPending != true) {
      return;
    }
    await _runAction(
      () => _services.social.unfollow(profile.userId),
      success: words.followRequestsCancelled,
    );
  }

  Future<void> _requestFriend(Profile profile) async {
    if (!_ownsScope ||
        !identical(_profile, profile) ||
        _relationship?.friendRequestPending != false ||
        _relationship?.friends != false) {
      return;
    }
    final owner = _scopeOwner;
    final session = _scopeSession;
    final revision = _scopeRevision;
    final words = L10n.of(context);
    await _runAction(() async {
      final outcome = await _services.social.sendFriendRequest(profile.userId);
      if (!mounted || !_ownsAction(owner, session, revision)) return;
      if (outcome == FriendRequestOutcome.pending) {
        _services.analytics.record(
          'friend_request_sent',
          properties: {'targetUserId': profile.userId, 'source': 'profile'},
        );
        showMessage(context, words.profileRequestSent);
      } else {
        _services.analytics.record(
          'friend_request_accepted',
          properties: {'targetUserId': profile.userId, 'source': 'profile'},
        );
        showMessage(context, words.followRequestsNowFriends);
      }
    });
  }

  Future<void> _cancelFriend(Profile profile) async {
    final request = _relationship?.outgoingFriendRequestId;
    if (!_ownsScope ||
        !identical(_profile, profile) ||
        _relationship?.friendRequestPending != true ||
        request == null) {
      return;
    }
    final owner = _scopeOwner;
    final session = _scopeSession;
    final revision = _scopeRevision;
    final words = L10n.of(context);
    final confirmed = await _confirmCurrent(
      title: words.profileCancelFriendRequestTitle(profile.title),
      message: words.profileCancelFriendRequestBody,
      confirmLabel: words.profileCancelFollowRequest,
    );
    if (!confirmed ||
        !_ownsAction(owner, session, revision) ||
        _relationship?.outgoingFriendRequestId != request ||
        _relationship?.friendRequestPending != true) {
      return;
    }
    await _runAction(
      () => _services.social.cancelFriendRequest(request),
      success: words.followRequestsCancelled,
    );
  }

  Future<void> _openOverflow() async {
    final owner = _scopeOwner;
    final session = _scopeSession;
    final revision = _scopeRevision;
    if (!_ownsScope) return;
    final profile = _profile;
    final relationship = _relationship;
    if (profile == null) return;
    final services = NexoraScope.of(context);
    final l10n = L10n.of(context);

    if (_dialog != null) return;
    Route<dynamic>? opened;
    final action = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      builder: (context) {
        if (!_ownsAction(owner, session, revision)) {
          return const SizedBox.shrink();
        }
        // The closing sheet may rebuild after its result is delivered.
        // Register ownership once, never reattach a retired modal route.
        final route = ModalRoute.of(context);
        if (opened == null && route != null && route.isActive) {
          opened = route;
          _dialog = route;
          _dialogNavigator = Navigator.of(context);
        }
        return SafeArea(
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (profile.isSelf) ...[
                  ListTile(
                    leading: const Icon(Icons.edit_outlined),
                    title: Text(l10n.profileEdit),
                    onTap: () => Navigator.of(context).pop('edit'),
                  ),
                  ListTile(
                    key: const Key('profile-menu-archive'),
                    leading: const Icon(Icons.archive_outlined),
                    title: Text(l10n.archivedPostsTitle),
                    onTap: () => Navigator.of(context).pop('archive'),
                  ),
                  ListTile(
                    leading: const Icon(Icons.settings_outlined),
                    title: Text(l10n.settingsTitle),
                    onTap: () => Navigator.of(context).pop('settings'),
                  ),
                  ListTile(
                    leading: const Icon(Icons.logout),
                    title: Text(l10n.actionSignOut),
                    onTap: () => Navigator.of(context).pop('signOut'),
                  ),
                ] else ...[
                  if (relationship?.friends == true)
                    ListTile(
                      leading: Icon(
                        relationship!.closeFriend
                            ? Icons.star
                            : Icons.star_border,
                      ),
                      title: Text(
                        relationship.closeFriend
                            ? l10n.profileRemoveCloseFriend
                            : l10n.profileAddCloseFriend,
                      ),
                      onTap: () => Navigator.of(context).pop('closeFriend'),
                    ),
                  ListTile(
                    leading: Icon(
                      relationship?.muted == true
                          ? Icons.volume_up_outlined
                          : Icons.volume_off_outlined,
                    ),
                    title: Text(
                      relationship?.muted == true
                          ? l10n.actionUnmute
                          : l10n.actionMute,
                    ),
                    subtitle: Text(l10n.postMenuMuteBody),
                    onTap: () => Navigator.of(context).pop('mute'),
                  ),
                  if (_restricted != true)
                    ListTile(
                      leading: const Icon(Icons.speaker_notes_off_outlined),
                      title: Text(l10n.profileRestrict),
                      subtitle: Text(l10n.profileRestrictBody),
                      onTap: () => Navigator.of(context).pop('restrict'),
                    ),
                  if (_restricted != false)
                    ListTile(
                      leading: const Icon(Icons.speaker_notes_outlined),
                      title: Text(l10n.profileUnrestrict),
                      subtitle: Text(l10n.profileUnrestrictSubtitle),
                      onTap: () => Navigator.of(context).pop('unrestrict'),
                    ),
                  ListTile(
                    leading: const Icon(Icons.block),
                    title: Text(l10n.actionBlock),
                    onTap: () => Navigator.of(context).pop('block'),
                  ),
                  ListTile(
                    leading: const Icon(Icons.flag_outlined),
                    title: Text(l10n.actionReport),
                    onTap: () => Navigator.of(context).pop('report'),
                  ),
                ],
              ],
            ),
          ),
        );
      },
    );
    if (_dialog == opened) {
      _dialog = null;
      _dialogNavigator = null;
    }
    if (action == null || !mounted || !_ownsAction(owner, session, revision)) {
      return;
    }

    switch (action) {
      case 'edit':
        context.push('/profile/edit');
      case 'settings':
        context.push('/settings');
      case 'archive':
        context.push('/posts/archived');
      case 'signOut':
        final ok = await _confirmCurrent(
          title: l10n.settingsHubSignOutTitle,
          message: l10n.settingsHubSignOutBody,
          confirmLabel: l10n.actionSignOut,
        );
        if (ok && _ownsAction(owner, session, revision)) {
          await services.session.signOut();
        }
      case 'closeFriend':
        await _runAction(
          () => relationship?.closeFriend == true
              ? services.social.removeCloseFriend(profile.userId)
              : services.social.addCloseFriend(profile.userId),
        );
      case 'mute':
        await _runAction(
          () => relationship?.muted == true
              ? services.social.unmute(profile.userId)
              : services.social.mute(profile.userId),
          success: relationship?.muted == true
              ? l10n.profileUnmuted
              : l10n.profileMuted,
        );
      case 'restrict':
        final ok = await _confirmCurrent(
          title: l10n.profileRestrictTitle(profile.title),
          message: l10n.profileRestrictConfirm,
          confirmLabel: l10n.profileRestrict,
        );
        if (!ok || !_ownsAction(owner, session, revision)) return;
        await _runAction(() async {
          await services.social.restrict(profile.userId);
          if (_ownsAction(owner, session, revision)) _restricted = true;
        }, success: l10n.profileRestricted);
      case 'unrestrict':
        final ok = await _confirmCurrent(
          title: l10n.profileUnrestrictTitle(profile.title),
          message: l10n.profileUnrestrictConfirm,
          confirmLabel: l10n.profileUnrestrict,
        );
        if (!ok || !_ownsAction(owner, session, revision)) return;
        await _runAction(() async {
          await services.social.unrestrict(profile.userId);
          if (_ownsAction(owner, session, revision)) _restricted = false;
        }, success: l10n.profileUnrestricted);
      case 'block':
        final ok = await _confirmCurrent(
          title: l10n.postBlockTitle(profile.title),
          message: l10n.postBlockBody(Brand.name),
          confirmLabel: l10n.actionBlock,
        );
        if (!ok || !_ownsAction(owner, session, revision)) return;
        try {
          await services.social.block(profile.userId);
          if (!mounted || !_ownsAction(owner, session, revision)) return;
          showMessage(context, l10n.postBlocked);
          // The profile becomes a 404 for both parties, so staying on it would show an error screen.
          if (context.canPop()) {
            context.pop();
          } else {
            context.go('/feed');
          }
        } catch (error) {
          if (mounted && _ownsAction(owner, session, revision)) {
            showMessage(context, describeError(error), isError: true);
          }
        }
      case 'report':
        await showReportSheet(
          context,
          targetType: 'USER',
          targetId: profile.userId,
          sourceSurface: 'PROFILE',
          targetScopeCurrent: () => _ownsAction(owner, session, revision),
          targetScopeRetired: _scopeRetired,
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final profile = _ownsScope ? _profile : null;
    final owner = _scopeOwner,
        session = _scopeSession,
        revision = _scopeRevision;
    final signal = _scopeRetired;
    bool profileCurrent() =>
        _ownsAction(owner, session, revision) && identical(_profile, profile);

    return Scaffold(
      appBar: AppBar(
        title: Text(profile?.title ?? l10n.navProfile),
        actions: [
          if (_isOwnRoute)
            IconButton(
              onPressed: () => context.push('/settings'),
              icon: const Icon(Icons.settings_outlined),
              tooltip: l10n.settingsTitle,
            ),
          if (profile != null)
            IconButton(
              onPressed: _actionBusy ? null : _openOverflow,
              icon: const Icon(Icons.more_horiz),
              tooltip: l10n.postMoreOptions,
            ),
        ],
      ),
      body: !_ownsScope || _loading
          ? const SkeletonFeed(rows: 3)
          : _error != null
          ? ErrorStateView(error: _error!, onRetry: _load)
          : profile == null
          ? EmptyStateView(
              title: l10n.profileUnavailableTitle,
              message: l10n.profileUnavailableBody,
              icon: Icons.person_off_outlined,
            )
          : DefaultTabController(
              length: profileTabs.length,
              child: NestedScrollView(
                headerSliverBuilder: (context, _) => [
                  if (_fromCache)
                    SliverToBoxAdapter(
                      child: NoticeBanner(
                        message: l10n.profileSavedCopy,
                        icon: Icons.cloud_off_outlined,
                        actionLabel: l10n.actionRetry,
                        onAction: _load,
                      ),
                    ),
                  SliverToBoxAdapter(child: _header(context, profile)),
                  // Story highlights, gated server-side; draws nothing for an empty stranger's row.
                  SliverToBoxAdapter(
                    child: HighlightsRow(
                      key: ValueKey('highlights-${profile.userId}'),
                      userId: profile.userId,
                      isSelf: profile.isSelf,
                    ),
                  ),
                  SliverPersistentHeader(
                    pinned: true,
                    delegate: _TabBarHeader(
                      TabBar(
                        key: const Key('profile-tabs'),
                        isScrollable: profileTabs.length > 3,
                        tabs: [
                          for (final tab in profileTabs)
                            Tab(
                              icon: Icon(tab.icon, size: 20),
                              text: tab.label(l10n),
                            ),
                        ],
                      ),
                      context.colors.surface,
                    ),
                  ),
                ],
                body: TabBarView(
                  children: [
                    for (final tab in profileTabs)
                      switch (tab) {
                        ProfileTab.posts => _postsTab(context, profile),
                        ProfileTab.media => _ProfileContentTab(
                          key: ValueKey(('media', profile.userId, revision)),
                          profile: profile,
                          mediaMode: true,
                          scopeCurrent: profileCurrent,
                          scopeRetired: signal,
                        ),
                        ProfileTab.tagged => _ProfileContentTab(
                          key: ValueKey(('tagged', profile.userId, revision)),
                          profile: profile,
                          mediaMode: false,
                          scopeCurrent: profileCurrent,
                          scopeRetired: signal,
                        ),
                        ProfileTab.reels => ProfileReelsTab(
                          key: ValueKey('reels-${profile.userId}'),
                          profile: profile,
                        ),
                        ProfileTab.communities => ProfileCommunitiesTab(
                          key: ValueKey('communities-${profile.userId}'),
                          profile: profile,
                        ),
                      },
                  ],
                ),
              ),
            ),
    );
  }

  Widget _postsTab(BuildContext context, Profile profile) {
    final l10n = L10n.of(context);
    final owner = _scopeOwner,
        session = _scopeSession,
        revision = _scopeRevision;
    final signal = _postsRetired;
    bool current() =>
        _ownsAction(owner, session, revision) && identical(_profile, profile);
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        key: const Key('profile-posts-list'),
        padding: EdgeInsets.zero,
        children: [
          if (_postsError != null)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: Space.x40),
              child: ErrorStateView(
                key: const Key('profile-posts-error'),
                error: _postsError!,
                onRetry: () {
                  if (current() && !_postsLoadingMore) {
                    if (_postsOnlyRetry) {
                      _loadPosts(profile, append: false);
                    } else {
                      _load();
                    }
                  }
                },
              ),
            )
          else if (_posts.isEmpty &&
              _postsCursor == null &&
              !_postsRestartRequired &&
              !_postsLoadingMore)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: Space.x40),
              child: EmptyStateView(
                title: l10n.profileNothingToShow,
                message: profile.isSelf
                    ? l10n.profileOwnPostsEmpty
                    : l10n.profileNothingToShowBody,
                icon: Icons.article_outlined,
              ),
            )
          else
            for (final post in _posts)
              PostCard(
                key: ValueKey(post.id),
                post: post,
                privateScopeCurrent: () =>
                    current() && _posts.any((row) => identical(row, post)),
                privateScopeRetired: signal,
                onChanged: () {
                  if (current() && _posts.any((row) => identical(row, post))) {
                    setState(() {});
                  }
                },
                onRemoved: () {
                  if (current() && _posts.any((row) => identical(row, post))) {
                    setState(() {
                      _retirePostsRead();
                      _posts = _posts.where((p) => p.id != post.id).toList();
                    });
                  }
                },
                onEdited: (updated) {
                  if (current() && _posts.any((row) => identical(row, post))) {
                    setState(() {
                      _posts = [
                        for (final p in _posts)
                          p.id == updated.id ? updated : p,
                      ];
                    });
                  }
                },
              ),
          if (_postsLoadingMore)
            const PaginationFooter(isLoading: true)
          else if (_postsRestartRequired) ...[
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: Space.x16),
              child: Text(
                describeError(_postsAppendError!),
                textAlign: TextAlign.center,
              ),
            ),
            TextButton.icon(
              key: const Key('profile-posts-reload'),
              onPressed: _actionBusy
                  ? null
                  : () => _loadPosts(profile, append: false),
              icon: const Icon(Icons.refresh),
              label: Text(l10n.communityOwnPendingRefresh),
            ),
          ] else if (_postsAppendError != null)
            PaginationFooter(
              isLoading: false,
              error: _postsAppendError,
              onRetry: () => _loadPosts(profile, append: true),
            )
          else if (_postsCursor != null)
            TextButton(
              key: const Key('profile-posts-load-more'),
              onPressed: _actionBusy
                  ? null
                  : () => _loadPosts(profile, append: true),
              child: Text(l10n.ownListLoadMore),
            ),
          const SizedBox(height: Space.x24),
        ],
      ),
    );
  }

  Widget _header(BuildContext context, Profile profile) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final relationship = _relationship;
    final handle = profile.handle ?? profile.userId;
    final owner = _scopeOwner,
        session = _scopeSession,
        revision = _scopeRevision;
    bool current() =>
        _ownsAction(owner, session, revision) && identical(_profile, profile);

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
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Avatar(label: profile.title, seed: profile.userId, size: 64),
              const SizedBox(width: Space.x16),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            profile.title,
                            style: const TextStyle(
                              fontSize: 20,
                              fontWeight: FontWeight.w700,
                            ),
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        if (profile.verified) ...[
                          const SizedBox(width: Space.x6),
                          Icon(Icons.verified, size: 16, color: colors.accent),
                        ],
                      ],
                    ),
                    if (profile.handle != null)
                      Text(
                        '@${profile.handle}',
                        style: TextStyle(color: colors.textMuted, fontSize: 14),
                      ),
                    if (profile.relationshipLabel != null)
                      Padding(
                        padding: const EdgeInsetsDirectional.only(
                          top: Space.x6,
                        ),
                        child: Pill(label: profile.relationshipLabel!),
                      ),
                  ],
                ),
              ),
            ],
          ),
          if (profile.bio != null && profile.bio!.isNotEmpty) ...[
            const SizedBox(height: Space.x12),
            Text(
              profile.bio!,
              style: const TextStyle(fontSize: 14, height: 1.45),
            ),
          ],
          const SizedBox(height: Space.x12),
          Wrap(
            spacing: Space.x16,
            runSpacing: Space.x6,
            children: [
              if (profile.pronouns != null && profile.pronouns!.isNotEmpty)
                _MetaChip(icon: Icons.badge_outlined, label: profile.pronouns!),
              if (profile.locationText != null &&
                  profile.locationText!.isNotEmpty)
                _MetaChip(
                  icon: Icons.place_outlined,
                  label: profile.locationText!,
                ),
              // V1074: the links list, in the owner's order; a server that predates it sends the website only.
              if (profile.links.isNotEmpty)
                for (var i = 0; i < profile.links.length; i++)
                  _WebsiteChip(
                    key: Key('profile-link-$i'),
                    url: profile.links[i].url,
                    label: profile.links[i].label,
                  )
              else if (profile.websiteUrl != null &&
                  profile.websiteUrl!.isNotEmpty)
                _WebsiteChip(
                  key: const Key('profile-website'),
                  url: profile.websiteUrl!,
                ),
              if (_visibleBirthday(profile) case final birthday?)
                _MetaChip(
                  key: const Key('profile-birthday'),
                  icon: Icons.cake_outlined,
                  label: l10n.profileBirthday(
                    formatBirthday(
                      birthday,
                      Localizations.localeOf(context).toLanguageTag(),
                    ),
                  ),
                ),
              if (profile.joinedAt != null)
                _MetaChip(
                  icon: Icons.calendar_today_outlined,
                  label: l10n.profileJoined(
                    DateFormat.yMMMM(
                      Localizations.localeOf(context).toLanguageTag(),
                    ).format(profile.joinedAt!.toLocal()),
                  ),
                ),
            ],
          ),
          const SizedBox(height: Space.x16),
          Row(
            children: [
              _CountStat(
                label: l10n.profileFollowers,
                value: profile.followerCount,
                onTap: () {
                  if (current()) context.push('/u/$handle/followers');
                },
              ),
              _CountStat(
                label: l10n.profileFollowing,
                value: profile.followingCount,
                onTap: () {
                  if (current()) context.push('/u/$handle/following');
                },
              ),
              _CountStat(
                label: l10n.profileFriends,
                value: profile.friendCount,
                onTap: () {
                  if (current()) context.push('/u/$handle/friends');
                },
              ),
            ],
          ),
          const SizedBox(height: Space.x16),
          if (profile.isSelf)
            Row(
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: () {
                      if (current()) context.push('/profile/edit');
                    },
                    icon: const Icon(Icons.edit_outlined, size: 16),
                    label: Text(l10n.profileEdit),
                  ),
                ),
                const SizedBox(width: Space.x8),
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: () {
                      if (current()) context.push('/requests');
                    },
                    icon: const Icon(Icons.person_add_alt_outlined, size: 16),
                    label: Text(l10n.requestsTitle),
                  ),
                ),
              ],
            )
          else
            _relationshipActions(context, profile, relationship),
          if (_isOwnRoute && profile.isSelf && profile.userId == owner) ...[
            const SizedBox(height: Space.x8),
            OutlinedButton.icon(
              key: const Key('profile-creator-insights'),
              onPressed: () {
                if (current()) context.push('/me/insights');
              },
              icon: const Icon(Icons.insights_outlined, size: 16),
              label: Text(l10n.creatorInsightsTitle),
            ),
          ],
        ],
      ),
    );
  }

  Widget _relationshipActions(
    BuildContext context,
    Profile profile,
    Relationship? relationship,
  ) {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    final following = relationship?.following ?? false;
    final pending = relationship?.followPending;
    final owner = _scopeOwner;
    final session = _scopeSession;
    final revision = _scopeRevision;
    final friends = relationship?.friends ?? false;
    final friendPending = relationship?.friendRequestPending;

    return Row(
      children: [
        Expanded(
          child: following
              ? OutlinedButton(
                  onPressed: _actionBusy
                      ? null
                      : () {
                          if (_ownsAction(owner, session, revision) &&
                              identical(_profile, profile)) {
                            _runAction(
                              () => services.social.unfollow(profile.userId),
                            );
                          }
                        },
                  child: Text(l10n.actionFollowing),
                )
              : pending == true
              ? OutlinedButton(
                  key: const Key('profile-follow-requested'),
                  onPressed: _actionBusy
                      ? null
                      : () {
                          if (_ownsAction(owner, session, revision)) {
                            _cancelFollowRequest(profile);
                          }
                        },
                  child: Text(l10n.actionRequested),
                )
              : pending == false
              ? FilledButton(
                  onPressed: _actionBusy
                      ? null
                      : () {
                          if (_ownsAction(owner, session, revision)) {
                            _follow(profile);
                          }
                        },
                  child: Text(l10n.actionFollow),
                )
              : OutlinedButton(
                  onPressed: _actionBusy ? null : _load,
                  child: Text(l10n.actionRetry),
                ),
        ),
        const SizedBox(width: Space.x8),
        Expanded(
          child: OutlinedButton(
            onPressed: _actionBusy || relationship == null
                ? null
                : friends
                ? () async {
                    if (!_ownsAction(owner, session, revision)) return;
                    final ok = await _confirmCurrent(
                      title: l10n.profileRemoveFriendTitle,
                      message: l10n.profileRemoveFriendBody,
                      confirmLabel: l10n.actionRemove,
                    );
                    if (ok && _ownsAction(owner, session, revision)) {
                      await _runAction(
                        () => services.social.unfriend(profile.userId),
                      );
                    }
                  }
                : friendPending == true
                ? () {
                    if (_ownsAction(owner, session, revision)) {
                      _cancelFriend(profile);
                    }
                  }
                : friendPending == false
                ? () {
                    if (_ownsAction(owner, session, revision)) {
                      _requestFriend(profile);
                    }
                  }
                : _load,
            key: const Key('profile-friend-action'),
            child: Text(
              friends
                  ? l10n.profileFriends
                  : friendPending == true
                  ? l10n.actionRequested
                  : friendPending == false
                  ? l10n.actionAddFriend
                  : l10n.actionRetry,
            ),
          ),
        ),
        const SizedBox(width: Space.x8),
        // The server decides whether this viewer may message, from the target's own privacy setting.
        // Hidden rather than shown-and-failing when they may not.
        if (profile.canMessage)
          OutlinedButton(
            onPressed: _actionBusy
                ? null
                : () async {
                    if (!_ownsAction(owner, session, revision)) return;
                    try {
                      final conversation = await services.messages.openDirect(
                        profile.userId,
                      );
                      if (!context.mounted ||
                          !_ownsAction(owner, session, revision)) {
                        return;
                      }
                      context.push('/messages/${conversation.id}');
                    } catch (error) {
                      if (context.mounted &&
                          _ownsAction(owner, session, revision)) {
                        showMessage(
                          context,
                          describeError(error),
                          isError: true,
                        );
                      }
                    }
                  },
            style: OutlinedButton.styleFrom(
              minimumSize: const Size(kTapTarget, kTapTarget),
            ),
            child: const Icon(Icons.mail_outline, size: 18),
          ),
      ],
    );
  }
}

/// A profile's website: tappable when it is an http(s) link, which shows where it goes and offers Open and Copy
/// (`showExternalLinkSheet`). Anything else stays plain text, never a link.
/// The birthday as this profile should show it, or null. The owner's own read always carries the year; it is
/// dropped here unless they chose to show it, so the owner sees what everybody else does.
ProfileBirthday? _visibleBirthday(Profile profile) {
  final birthday = profile.birthday;
  if (birthday == null) return null;
  return profile.isSelf && profile.showBirthYear != true
      ? birthday.withoutYear()
      : birthday;
}

/// One profile link (or the legacy website). Opened through the external-link sheet, which shows the real
/// address before leaving the app — a label is the owner's words and may not say where the link goes.
class _WebsiteChip extends StatelessWidget {
  const _WebsiteChip({super.key, required this.url, this.label});

  final String url;

  /// The owner's label, when they gave one; the address is shown otherwise.
  final String? label;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final shown = ProfileLink(url: url, label: label).display;
    final target = ExternalLinks.webLink(url);
    if (target == null) return _MetaChip(icon: Icons.link, label: shown);
    final hasLabel = label != null && label!.trim().isNotEmpty;
    return Semantics(
      link: true,
      label: hasLabel
          ? l10n.profileLinkSemantics(label!.trim(), url.trim())
          : l10n.pageContactWebsiteLabel(url),
      hint: l10n.externalLinkOpenHint,
      excludeSemantics: true,
      child: InkWell(
        onTap: () =>
            showExternalLinkSheet(context, target: target, shown: url.trim()),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 48),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.link, size: 13, color: context.colors.accentText),
              const SizedBox(width: Space.x4),
              Text(
                shown,
                style: TextStyle(
                  color: context.colors.accentText,
                  fontSize: 12,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _MetaChip extends StatelessWidget {
  const _MetaChip({super.key, required this.icon, required this.label});

  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 13, color: colors.textSubtle),
        const SizedBox(width: Space.x4),
        Text(label, style: TextStyle(color: colors.textMuted, fontSize: 12)),
      ],
    );
  }
}

class _CountStat extends StatelessWidget {
  const _CountStat({
    required this.label,
    required this.value,
    required this.onTap,
  });

  final String label;
  final int? value;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final hidden = value == null;

    return Expanded(
      child: Semantics(
        button: !hidden,
        label: hidden
            ? L10n.of(context).profileCountHidden(label)
            : '${compactCount(value)} $label',
        child: InkWell(
          // Not tappable when hidden: the list behind it would be refused too, so offering the tap would
          // route to a 403 the user cannot do anything about.
          onTap: hidden ? null : onTap,
          borderRadius: BorderRadius.circular(Radii.md),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: Space.x6),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  hidden ? '—' : compactCount(value),
                  style: const TextStyle(
                    fontSize: 16,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                Text(
                  hidden ? '$label · ${L10n.of(context).profileHidden}' : label,
                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// The tabs a profile shows, in order: Posts (`GET /posts/by/{id}`), Media (`GET /posts/by/{id}/media`)
/// and Tagged (`GET /posts/tagged/{id}`). Each tab loads on its own the first time it is shown, so opening
/// a profile costs one list request rather than three.
enum ProfileTab {
  posts(Icons.view_agenda_outlined),
  media(Icons.grid_on_outlined),
  tagged(Icons.local_offer_outlined),
  reels(Icons.movie_outlined),
  communities(Icons.groups_outlined);

  const ProfileTab(this.icon);
  final IconData icon;

  String label(L10n l10n) => switch (this) {
    ProfileTab.posts => l10n.profilePosts,
    ProfileTab.media => l10n.profileTabMedia,
    ProfileTab.tagged => l10n.profileTabTagged,
    ProfileTab.reels => l10n.profileTabReels,
    ProfileTab.communities => l10n.profileTabCommunities,
  };
}

/// The tabs this build offers.
const profileTabs = ProfileTab.values;

/// Pins the profile's TabBar under the app bar while the header scrolls away.
class _TabBarHeader extends SliverPersistentHeaderDelegate {
  _TabBarHeader(this.tabBar, this.background);

  final TabBar tabBar;
  final Color background;

  @override
  double get minExtent => tabBar.preferredSize.height;

  @override
  double get maxExtent => tabBar.preferredSize.height;

  @override
  Widget build(
    BuildContext context,
    double shrinkOffset,
    bool overlapsContent,
  ) => ColoredBox(color: background, child: tabBar);

  @override
  bool shouldRebuild(covariant _TabBarHeader oldDelegate) =>
      oldDelegate.tabBar != tabBar || oldDelegate.background != background;
}

/// Existing profile Media and Tagged native pages, with the parent's current
/// selected profile scope and explicit opaque continuation.
class _ProfileContentTab extends StatefulWidget {
  const _ProfileContentTab({
    super.key,
    required this.profile,
    required this.mediaMode,
    required this.scopeCurrent,
    required this.scopeRetired,
  });
  final Profile profile;
  final bool mediaMode;
  final bool Function() scopeCurrent;
  final ValueListenable<bool> scopeRetired;

  @override
  State<_ProfileContentTab> createState() => _ProfileContentTabState();
}

class _ProfileContentTabState extends State<_ProfileContentTab> {
  var _list = GlobalKey<PagedListViewState<Post>>();
  Object? _unavailable;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final posts = NexoraScope.of(context).posts;
    final profile = widget.profile;
    final list = _list;
    final media = widget.mediaMode;
    bool current() => mounted && widget.scopeCurrent();
    if (!current()) return const SizedBox.shrink();
    if (_unavailable != null) {
      return ListView(
        children: [
          ErrorStateView(
            key: ValueKey(
              media ? 'profile-media-error' : 'profile-tagged-error',
            ),
            error: _unavailable!,
            onRetry: () {
              if (current()) {
                setState(() {
                  _unavailable = null;
                  _list = GlobalKey<PagedListViewState<Post>>();
                });
              }
            },
          ),
        ],
      );
    }
    return PagedListView<Post>(
      key: list,
      pageSize: media ? 24 : 20,
      loader: (cursor) async {
        if (!current()) throw const FormatException('Retired profile tab');
        try {
          final page = media
              ? await posts.mediaByAuthor(
                  profile.userId,
                  cursor: cursor as String?,
                )
              : await posts.taggedIn(profile.userId, cursor: cursor as String?);
          if (!current()) throw const FormatException('Retired profile tab');
          return PageResult(
            media
                ? page.items.where((post) => post.hasMedia).toList()
                : page.items,
            nextCursor: page.nextCursor,
          );
        } catch (error) {
          if (current() &&
              ((cursor == null && (list.currentState?.items.isEmpty ?? true)) ||
                  (error is ApiException &&
                      (error.status == 403 || error.status == 404)))) {
            // A first-page error has no rows to keep. Let it scroll in the
            // narrow nested profile viewport rather than clipping its action.
            setState(() => _unavailable = error);
          }
          rethrow;
        }
      },
      emptyTitle: media
          ? l10n.profileMediaEmptyTitle
          : l10n.profileTaggedEmptyTitle,
      emptyMessage: media
          ? (profile.isSelf
                ? l10n.profileMediaEmptyOwn
                : l10n.profileMediaEmptyOther)
          : (profile.isSelf
                ? l10n.profileTaggedEmptyOwn
                : l10n.profileTaggedEmptyOther),
      emptyIcon: media
          ? Icons.photo_library_outlined
          : Icons.local_offer_outlined,
      emptyContinuationLabel: l10n.ownListLoadMore,
      restartPageOnError: (error) =>
          error is ApiException &&
          error.status == 400 &&
          error.code == 'INVALID_CURSOR',
      restartPageLabel: l10n.actionRetry,
      itemBuilder: (context, post, index) => media
          ? _MediaRow(post: post, scopeCurrent: current)
          : PostCard(
              post: post,
              privateScopeCurrent: current,
              privateScopeRetired: widget.scopeRetired,
              onRemoved: () {
                if (current()) {
                  list.currentState?.removeWhere((item) => item.id == post.id);
                }
              },
            ),
    );
  }
}

class _MediaRow extends StatelessWidget {
  const _MediaRow({required this.post, required this.scopeCurrent});

  final Post post;
  final bool Function() scopeCurrent;

  @override
  Widget build(BuildContext context) {
    final prefix = 'profile-media-${post.id}';
    return Padding(
      padding: const EdgeInsetsDirectional.fromSTEB(
        Space.x12,
        Space.x6,
        Space.x12,
        Space.x6,
      ),
      child: PostMediaGrid(
        media: post.media,
        heroTagPrefix: prefix,
        onTap: (index) {
          if (!scopeCurrent()) return;
          context.push(
            '/media-viewer',
            extra: MediaViewerArgs(
              media: post.media,
              initialIndex: index,
              heroTagPrefix: prefix,
            ),
          );
        },
      ),
    );
  }
}
