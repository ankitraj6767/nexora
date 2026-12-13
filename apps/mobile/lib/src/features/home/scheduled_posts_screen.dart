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

  Services get _services => NexoraScope.of(context);

  _RecoveryScope? _statusScope() {
    final services = _services;
    final session = services.session;
    final userId = session.me?.userId;
    if (session.status != AuthStatus.signedIn ||
        !session.isValidated ||
        !services.api.hasSession ||
        userId == null ||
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
    if (mounted && post.isOwn && scope != null && scope == _statusScope()) {
      setState(() => _recoveries[post.id] = (scope: scope, status: null));
    }
  }

  Future<void> _checkStatus(Post post) async {
    final recovery = _recoveries[post.id];
    if (recovery == null || recovery.scope != _statusScope() || _busy.contains(post.id)) {
      return;
    }
    await _run(post, () async {
      final status = await _services.posts.checkScheduledStatus(post.id);
      if (!mounted || recovery.scope != _statusScope() || _recoveries[post.id] != recovery) {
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
    if (_busy.contains(post.id)) return;
    setState(() => _busy.add(post.id));
    try {
      await action();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy.remove(post.id));
    }
  }

  Future<void> _publishNow(Post post) async {
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: l10n.scheduledPublishNowTitle,
      message: l10n.scheduledPublishNowBody,
      confirmLabel: l10n.scheduledPublishNow,
    );
    if (!ok || !mounted) return;
    await _run(post, () async {
      setState(() => _recoveries.remove(post.id));
      await _services.posts.publishNow(post.id);
      if (!mounted) return;
      _listKey.currentState?.removeWhere((item) => item.id == post.id);
      showMessage(context, l10n.scheduledPublished);
    });
  }

  Future<void> _reschedule(Post post) async {
    final l10n = L10n.of(context);
    final when = await pickScheduleTime(context, initial: post.scheduledFor);
    if (when == null || !mounted) return;
    await _run(post, () async {
      setState(() => _recoveries.remove(post.id));
      final updated = await _services.posts.reschedule(post.id, when);
      if (!mounted) return;
      _listKey.currentState?.replaceWhere((item) => item.id == post.id, updated);
      // Soonest first: a moved post may now belong elsewhere in the list.
      await _listKey.currentState?.refresh();
      if (!mounted) return;
      showMessage(context, l10n.composerScheduledFor(dateTimeOf(context, updated.scheduledFor ?? when)));
    });
  }

  Future<void> _delete(Post post) async {
    final l10n = L10n.of(context);
    final scope = _statusScope();
    final ok = await confirmDestructive(
      context,
      title: l10n.postDeleteTitle,
      message: l10n.scheduledDeleteBody,
      confirmLabel: l10n.actionDelete,
    );
    if (!ok || !mounted) return;
    await _run(post, () async {
      setState(() => _recoveries.remove(post.id));
      try {
        await _services.posts.cancelScheduled(post.id);
      } on ApiException catch (error) {
        if (error.isNotFound) {
          _offerStatus(post, scope);
          if (mounted) {
            showMessage(context, l10n.postUnavailableTitle, isError: true);
          }
          return;
        }
        if (error.isNetwork ||
            error.status == 408 ||
            error.status >= 500 ||
            (error.status >= 200 && error.status < 300)) {
          _offerStatus(post, scope);
          if (mounted) {
            showMessage(context, l10n.scheduledCancelUnconfirmed, isError: true);
          }
          return;
        }
        rethrow;
      }
      if (!mounted) return;
      _listKey.currentState?.removeWhere((item) => item.id == post.id);
      showMessage(context, l10n.postDeleted);
    });
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.scheduledPostsTitle)),
      body: ListenableBuilder(
        listenable: _services.session,
        builder: (context, _) => PagedListView<Post>(
          key: _listKey,
          loader: (cursor) async {
            final page = await _services.posts.scheduled(cursor: cursor as String?);
            return PageResult(page.items, nextCursor: page.nextCursor);
          },
          emptyTitle: l10n.scheduledPostsEmptyTitle,
          emptyMessage: l10n.scheduledPostsEmptyBody,
          emptyIcon: Icons.schedule,
          emptyAction: FilledButton(
            onPressed: () => context.push('/compose'),
            style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
            child: Text(l10n.actionPost),
          ),
          itemBuilder: (context, post, index) {
            final pending = _recoveries[post.id];
            final recovery = pending?.scope == _statusScope() ? pending : null;
            return _ScheduledRow(
              post: post,
              busy: _busy.contains(post.id),
              onPublishNow: () => _publishNow(post),
              onReschedule: () => _reschedule(post),
              onDelete: () => _delete(post),
              onCheckStatus: recovery == null ? null : () => _checkStatus(post),
              checkStatusText: _statusText(l10n, recovery?.status),
            );
          },
        ),
      ),
    );
  }
}

class _ScheduledRow extends StatelessWidget {
  const _ScheduledRow({
    required this.post,
    required this.busy,
    required this.onPublishNow,
    required this.onReschedule,
    required this.onDelete,
    this.onCheckStatus,
    this.checkStatusText,
  });

  final Post post;
  final bool busy;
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
            onTap: () => context.push('/p/${post.id}'),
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
                onPressed: busy ? null : onPublishNow,
                icon: const Icon(Icons.send_outlined, size: 16),
                label: Text(l10n.scheduledPublishNow),
                style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
              ),
              TextButton.icon(
                onPressed: busy ? null : onReschedule,
                icon: const Icon(Icons.edit_calendar_outlined, size: 16),
                label: Text(l10n.scheduledReschedule),
                style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
              ),
              TextButton.icon(
                onPressed: busy ? null : onDelete,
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
