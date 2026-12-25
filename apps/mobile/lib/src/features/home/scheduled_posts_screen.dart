import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/post.dart';
import '../../services/post_service.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/states.dart';
import 'post_extras.dart';

/// The caller's scheduled posts, soonest first: `GET /posts/scheduled`.
///
/// Readable by anyone (an account that lost the creator role must still see and delete what is queued
/// under its name), while rescheduling and publishing now need the scheduling permission — a refusal there
/// is reported with the server's message rather than hidden in advance, because the list cannot know.
class ScheduledPostsScreen extends StatefulWidget {
  const ScheduledPostsScreen({super.key});

  @override
  State<ScheduledPostsScreen> createState() => _ScheduledPostsScreenState();
}

typedef _RecoveryScope = ({Object serviceIdentity, int credentialEpoch, String userId});
typedef _Recovery = ({_RecoveryScope scope, ScheduledPostStatus? status});

class _ScheduledPostsScreenState extends State<ScheduledPostsScreen> {
  final _listKey = GlobalKey<PagedListViewState<Post>>();
  final Set<String> _busy = {};
  final Map<String, _Recovery> _recoveries = {};

  late final Services _services;
  late final _RecoveryScope? _origin;
  final _retired = ValueNotifier(false);
  StreamSubscription<void>? _credentials;

  bool get _ownsScope => mounted && !_retired.value && _origin != null && _origin == _statusScope();
  bool _selected(Post post) => _ownsScope && post.isOwn &&
      post.authorId == _origin?.userId &&
      (_listKey.currentState?.items.any((item) => identical(item, post)) ?? false);

  void _scopeChanged() {
    if (!mounted || _retired.value || _ownsScope) return;
    _retired.value = true;
    setState(() {
      _busy.clear();
      _recoveries.clear();
    });
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _origin = _statusScope();
    _services.session.addListener(_scopeChanged);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _scopeChanged());
    if (!_ownsScope) _scopeChanged();
  }

  @override
  void dispose() {
    _services.session.removeListener(_scopeChanged);
    _credentials?.cancel();
    _retired.dispose();
    super.dispose();
  }

  Future<bool> _confirm(Post post, String title, String message, String confirmLabel) async {
    if (!_selected(post)) return false;
    final result = await showDialog<bool>(
      context: context,
      builder: (context) => ValueListenableBuilder<bool>(
        valueListenable: _retired,
        builder: (context, retired, _) {
          final l10n = L10n.of(context);
          if (retired || !_selected(post)) {
            return AlertDialog(
              content: Text(l10n.deleteAccountScreenSessionChanged),
              actions: [TextButton(onPressed: () => Navigator.of(context).pop(false),
                  child: Text(l10n.actionClose))],
            );
          }
          return AlertDialog(title: Text(title), content: Text(message), actions: [
            TextButton(onPressed: () => Navigator.of(context).pop(false), child: Text(l10n.actionCancel)),
            TextButton(onPressed: () => Navigator.of(context).pop(_selected(post)),
                style: TextButton.styleFrom(foregroundColor: context.colors.danger),
                child: Text(confirmLabel)),
          ]);
        },
      ),
    );
    return result == true && _selected(post);
  }

  bool _canMutate(Post post) {
    if (!_selected(post)) return false;
    final recovery = _recoveries[post.id];
    return recovery == null || recovery.status == ScheduledPostStatus.scheduled;
  }

  bool _ambiguous(ApiException error) => error.isNetwork || error.isNotFound ||
      error.status == 409 || error.status == 408 || error.status >= 500 ||
      (error.status >= 200 && error.status < 300);

  _RecoveryScope? _statusScope() {
    final services = _services;
    final session = services.session;
    final userId = session.profileCacheOwner;
    if (session.status != AuthStatus.signedIn ||
        !session.isValidated ||
        !services.api.hasSession ||
        userId == null || session.me?.userId != userId ||
        userId.isEmpty) {
      return null;
    }
    return (
      serviceIdentity: services,
      credentialEpoch: services.api.credentialEpoch,
      userId: userId,
    );
  }

  void _offerStatus(Post post, _RecoveryScope? scope) {
    if (_selected(post) && scope != null && scope == _statusScope()) {
      setState(() => _recoveries[post.id] = (scope: scope, status: null));
    }
  }

  Future<void> _checkStatus(Post post) async {
    final recovery = _recoveries[post.id];
    if (!_selected(post) || recovery == null || recovery.scope != _statusScope() || _busy.contains(post.id)) {
      return;
    }
    await _run(post, () async {
      final status = await _services.posts.checkScheduledStatus(post.id);
      if (!_ownsScope || recovery.scope != _statusScope() || _recoveries[post.id] != recovery) {
        return;
      }
      setState(() => _recoveries[post.id] = (scope: recovery.scope, status: status));
    });
  }

  String? _statusText(L10n l10n, ScheduledPostStatus? status) => switch (status) {
        ScheduledPostStatus.scheduled => l10n.scheduledReadStillScheduled,
        ScheduledPostStatus.published => l10n.scheduledReadPublished,
        ScheduledPostStatus.unavailable => l10n.scheduledReadUnavailable,
        ScheduledPostStatus.unconfirmed => l10n.scheduledReadUnconfirmed,
        null => null,
      };

  Future<void> _run(Post post, Future<void> Function() action) async {
    if (!_selected(post) || _busy.contains(post.id)) return;
    setState(() => _busy.add(post.id));
    try {
      await action();
    } catch (error) {
      if (mounted && _ownsScope) showMessage(context, describeError(error), isError: true);
    } finally {
      if (_ownsScope) setState(() => _busy.remove(post.id));
    }
  }

  Future<void> _publishNow(Post post) async {
    if (!_canMutate(post)) return;
    final l10n = L10n.of(context);
    final scope = _origin;
    await _run(post, () async {
      final ok = await _confirm(post, l10n.scheduledPublishNowTitle,
          l10n.scheduledPublishNowBody, l10n.scheduledPublishNow);
      if (!ok || !_selected(post)) return;
      setState(() => _recoveries.remove(post.id));
      try {
        await _services.posts.publishNow(post.id, owner: scope!.userId);
      } on ApiException catch (error) {
        if (!_ambiguous(error)) rethrow;
        _offerStatus(post, scope);
        if (mounted && _ownsScope) showMessage(context, l10n.scheduledReadUnconfirmed, isError: true);
        return;
      }
      if (!mounted || !_ownsScope) return;
      _listKey.currentState?.removeWhere((item) => item.id == post.id);
      showMessage(context, l10n.scheduledPublished);
    });
  }

  Future<void> _reschedule(Post post) async {
    if (!_canMutate(post)) return;
    final l10n = L10n.of(context);
    final scope = _origin;
    await _run(post, () async {
      final when = await pickScheduleTime(context, initial: post.scheduledFor, retired: _retired);
      if (when == null || !_selected(post)) return;
      setState(() => _recoveries.remove(post.id));
      final Post updated;
      try {
        updated = await _services.posts.reschedule(post.id, when, owner: scope!.userId);
      } on ApiException catch (error) {
        if (!_ambiguous(error)) rethrow;
        _offerStatus(post, scope);
        if (mounted && _ownsScope) showMessage(context, l10n.scheduledReadUnconfirmed, isError: true);
        return;
      }
      if (!mounted || !_ownsScope) return;
      _listKey.currentState?.replaceWhere((item) => item.id == post.id, updated);
      await _listKey.currentState?.refresh();
      if (!mounted || !_ownsScope) return;
      showMessage(context, l10n.composerScheduledFor(dateTimeOf(context, updated.scheduledFor!)));
    });
  }

  Future<void> _delete(Post post) async {
    if (!_canMutate(post)) return;
    final l10n = L10n.of(context);
    final scope = _origin;
    await _run(post, () async {
      final ok = await _confirm(post, l10n.postDeleteTitle, l10n.scheduledDeleteBody, l10n.actionDelete);
      if (!ok || !_selected(post)) return;
      setState(() => _recoveries.remove(post.id));
      try {
        await _services.posts.cancelScheduled(post.id);
      } on ApiException catch (error) {
        if (!_ambiguous(error)) rethrow;
        _offerStatus(post, scope);
        if (mounted && _ownsScope) {
          showMessage(context, error.isNotFound ? l10n.postUnavailableTitle : l10n.scheduledCancelUnconfirmed, isError: true);
        }
        return;
      }
      if (!mounted || !_ownsScope) return;
      _listKey.currentState?.removeWhere((item) => item.id == post.id);
      showMessage(context, l10n.postDeleted);
    });
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.scheduledPostsTitle)),
      body: !_ownsScope
        ? Padding(padding: const EdgeInsets.all(Space.x16), child: Text(l10n.deleteAccountScreenSessionChanged))
        : PagedListView<Post>(
          key: _listKey,
          loader: (cursor) async {
            if (!_ownsScope) throw StateError('Retired scheduled list');
            final page = await _services.posts.scheduled(cursor: cursor as String?);
            if (!_ownsScope || page.items.any((post) => !post.isOwn ||
                post.authorId != _origin!.userId || !post.isScheduled || post.scheduledFor == null)) {
              throw StateError('Unconfirmed scheduled list');
            }
            return PageResult(page.items, nextCursor: page.nextCursor);
          },
          emptyTitle: l10n.scheduledPostsEmptyTitle,
          emptyMessage: l10n.scheduledPostsEmptyBody,
          emptyIcon: Icons.schedule,
          emptyAction: FilledButton(
            onPressed: () { if (_ownsScope) context.push('/compose'); },
            style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
            child: Text(l10n.actionPost),
          ),
          itemBuilder: (context, post, index) {
            final pending = _recoveries[post.id];
            final recovery = pending?.scope == _statusScope() ? pending : null;
            return _ScheduledRow(
              post: post,
              busy: _busy.contains(post.id),
              canMutate: _canMutate(post),
              onOpen: () { if (_selected(post)) context.push('/p/${post.id}'); },
              onPublishNow: () => _publishNow(post),
              onReschedule: () => _reschedule(post),
              onDelete: () => _delete(post),
              onCheckStatus: recovery == null ? null : () => _checkStatus(post),
              checkStatusText: _statusText(l10n, recovery?.status),
            );
          },
      ),
    );
  }
}

class _ScheduledRow extends StatelessWidget {
  const _ScheduledRow({
    required this.post,
    required this.busy,
    required this.canMutate,
    required this.onOpen,
    required this.onPublishNow,
    required this.onReschedule,
    required this.onDelete,
    this.onCheckStatus,
    this.checkStatusText,
  });

  final Post post;
  final bool busy;
  final bool canMutate;
  final VoidCallback onOpen;
  final VoidCallback onPublishNow;
  final VoidCallback onReschedule;
  final VoidCallback onDelete;
  final VoidCallback? onCheckStatus;
  final String? checkStatusText;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final when = post.scheduledFor;
    return Container(
      decoration: BoxDecoration(
        color: colors.surface,
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x12, Space.x8, Space.x4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.schedule, size: 16, color: colors.accentText),
              const SizedBox(width: Space.x6),
              Expanded(
                child: Text(
                  when == null ? l10n.postScheduledPill : l10n.postScheduledFor(dateTimeOf(context, when)),
                  style: TextStyle(color: colors.accentText, fontWeight: FontWeight.w600, fontSize: 13),
                ),
              ),
              if (busy) const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
            ],
          ),
          const SizedBox(height: Space.x8),
          InkWell(
            onTap: onOpen,
            child: Text(
              post.body.isEmpty ? l10n.postPhotoCount(post.media.length) : post.body,
              maxLines: 4,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 15, height: 1.4),
            ),
          ),
          if (post.feeling != null || post.placeName != null) ...[
            const SizedBox(height: Space.x6),
            PostContextLine(feeling: post.feeling, place: post.placeName),
          ],
          Wrap(
            spacing: Space.x4,
            children: [
              TextButton.icon(
                onPressed: busy || !canMutate ? null : onPublishNow,
                icon: const Icon(Icons.send_outlined, size: 16),
                label: Text(l10n.scheduledPublishNow),
                style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
              ),
              TextButton.icon(
                onPressed: busy || !canMutate ? null : onReschedule,
                icon: const Icon(Icons.edit_calendar_outlined, size: 16),
                label: Text(l10n.scheduledReschedule),
                style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
              ),
              TextButton.icon(
                onPressed: busy || !canMutate ? null : onDelete,
                icon: Icon(Icons.delete_outline, size: 16, color: colors.danger),
                label: Text(l10n.actionDelete, style: TextStyle(color: colors.danger)),
                style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
              ),
              if (onCheckStatus != null)
                TextButton.icon(
                  onPressed: busy ? null : onCheckStatus,
                  icon: const Icon(Icons.info_outline, size: 16),
                  label: Text(l10n.scheduledCheckStatus),
                  style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                ),
            ],
          ),
          if (checkStatusText != null)
            Semantics(liveRegion: true, child: Text(checkStatusText!)),
        ],
      ),
    );
  }
}
