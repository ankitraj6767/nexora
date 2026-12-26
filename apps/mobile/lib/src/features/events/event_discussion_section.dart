import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/event.dart';
import '../../models/post.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';
import '../home/post_card.dart';

/// An event's discussion thread (`GET /events/{id}/discussion`), with a composer for the people who may post.
///
/// Every entry is an ordinary post, so it renders through the same [PostCard] the feed uses — reactions,
/// comments, saving and reporting work exactly as anywhere else, and the server applies the event's gate to
/// each of those routes.
///
/// Who may post is [Event.canDiscuss], derived from the event view the way `EventDiscussionController`
/// documents. Somebody who may not is told why rather than shown a composer whose submit would be refused.
/// A host or co-host gets a visible **Remove** on other people's entries; an author gets **Delete** on their
/// own (the same `DELETE /posts/{id}` the card's own menu uses). Both confirm first — neither can be undone.
class EventDiscussionSection extends StatefulWidget {
  const EventDiscussionSection({super.key, required this.event,this.scopeCurrent,this.scopeRetired});

  final Event event;
  final bool Function()? scopeCurrent;
  final ValueListenable<bool>? scopeRetired;

  @override
  State<EventDiscussionSection> createState() => _EventDiscussionSectionState();
}

class _EventDiscussionSectionState extends State<EventDiscussionSection> {
  final _composer = TextEditingController();
  bool get _current=>mounted && (widget.scopeCurrent?.call() ?? true);

  List<Post> _items = const [];
  String? _nextCursor;
  Object? _error;
  Object? _moreError;
  bool _loading = true;
  bool _loadingMore = false;
  bool _posting = false;

  /// Entries with a delete or remove in flight, so their buttons cannot be tapped twice.
  final Set<String> _removing = {};

  static const _pageSize = 20;
  static const _bodyMax = 5000;

  @override
  void initState() {
    super.initState();
    _composer.addListener(() => setState(() {}));
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_current) _load();
    });
  }

  @override
  void didUpdateWidget(EventDiscussionSection oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.event.id != widget.event.id) _load();
  }

  @override
  void dispose() {
    _composer.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    if (!_current) return;
    setState(() {
      _loading = true;
      _error = null;
      _moreError = null;
    });
    try {
      final page = await NexoraScope.of(context)
          .posts
          .eventDiscussion(widget.event.id, limit: _pageSize);
      if (!_current) return;
      setState(() {
        _items = page.items;
        _nextCursor = page.nextCursor;
        _loading = false;
      });
    } catch (error) {
      if (!_current) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _loadMore() async {
    final cursor = _nextCursor;
    if (!_current || cursor == null || _loadingMore) return;
    setState(() {
      _loadingMore = true;
      _moreError = null;
    });
    try {
      final page = await NexoraScope.of(context)
          .posts
          .eventDiscussion(widget.event.id, cursor: cursor, limit: _pageSize);
      if (!_current) return;
      final seen = _items.map((post) => post.id).toSet();
      setState(() {
        _items = [..._items, ...page.items.where((post) => !seen.contains(post.id))];
        _nextCursor = page.nextCursor;
        _loadingMore = false;
      });
    } catch (error) {
      if (!_current) return;
      setState(() {
        _moreError = error;
        _loadingMore = false;
      });
    }
  }

  Future<void> _post() async {
    final body = _composer.text.trim();
    if (!_current || !widget.event.canDiscuss || body.isEmpty || _posting) return;
    final l10n = L10n.of(context);
    setState(() => _posting = true);
    try {
      final post =
          await NexoraScope.of(context).posts.postToEventDiscussion(widget.event.id, body);
      if (!mounted || !_current) return;
      _composer.clear();
      setState(() {
        _items = [post, ..._items.where((item) => item.id != post.id)];
        _posting = false;
      });
      showMessage(context, l10n.eventDiscussionPosted);
    } catch (error) {
      if (!mounted || !_current) return;
      // The text stays in the composer, so a refused or dropped post is not lost.
      setState(() => _posting = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  /// The author's own delete, or a host removing somebody else's entry.
  Future<void> _remove(Post post, {required bool asHost}) async {
    if (!_current || !_items.contains(post) || (asHost ? !widget.event.canManage : !post.isOwn)) return;
    final l10n = L10n.of(context);
    final confirmed = await confirmDestructive(
      context,
      title: asHost ? l10n.eventDiscussionRemoveTitle : l10n.postDeleteTitle,
      message: asHost ? l10n.eventDiscussionRemoveBody : l10n.postDeleteBody,
      confirmLabel: asHost ? l10n.actionRemove : l10n.actionDelete,
    );
    if (!confirmed || !mounted || !_current) return;
    setState(() => _removing.add(post.id));
    final posts = NexoraScope.of(context).posts;
    try {
      if (asHost) {
        await posts.removeFromEventDiscussion(widget.event.id, post.id);
      } else {
        await posts.delete(post.id);
      }
      if (!mounted || !_current) return;
      setState(() => _items = _items.where((item) => item.id != post.id).toList());
      showMessage(context, asHost ? l10n.eventDiscussionRemoved : l10n.postDeleted);
    } catch (error) {
      if (mounted && _current) showMessage(context, describeError(error), isError: true);
    } finally {
      if (_current) setState(() => _removing.remove(post.id));
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!_current) return const SizedBox.shrink();
    final l10n = L10n.of(context);
    final colors = context.colors;
    final event = widget.event;
    return Column(
      key: const Key('event-discussion'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          header: true,
          child: Text(
            l10n.eventDiscussionTitle,
            style: TextStyle(
              color: colors.textSubtle,
              fontSize: 11,
              fontWeight: FontWeight.w600,
              letterSpacing: 0.6,
            ),
          ),
        ),
        const SizedBox(height: Space.x8),
        if (event.canDiscuss) _composerRow(l10n) else _cannotPost(l10n, event),
        const SizedBox(height: Space.x12),
        ..._thread(l10n, event),
      ],
    );
  }

  Widget _composerRow(L10n l10n) {
    final canSend = _composer.text.trim().isNotEmpty && !_posting;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        Expanded(
          child: TextField(
            key: const Key('event-discussion-composer'),
            controller: _composer,
            enabled: !_posting,
            minLines: 1,
            maxLines: 5,
            maxLength: _bodyMax,
            textCapitalization: TextCapitalization.sentences,
            decoration: InputDecoration(
              labelText: l10n.eventDiscussionComposerLabel,
              hintText: l10n.eventDiscussionComposerHint,
              counterText: '',
            ),
          ),
        ),
        const SizedBox(width: Space.x8),
        FilledButton(
          key: const Key('event-discussion-post'),
          onPressed: canSend ? _post : null,
          style: FilledButton.styleFrom(
            minimumSize: const Size(kMinInteractiveDimension, kMinInteractiveDimension),
          ),
          child: _posting
              ? const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                )
              : Text(l10n.actionPost),
        ),
      ],
    );
  }

  Widget _cannotPost(L10n l10n, Event event) {
    final colors = context.colors;
    return Container(
      padding: const EdgeInsets.all(Space.x12),
      decoration: BoxDecoration(
        color: colors.surfaceSunken,
        borderRadius: BorderRadius.circular(Radii.md),
      ),
      child: Row(
        children: [
          Icon(Icons.info_outline, size: 16, color: colors.textMuted),
          const SizedBox(width: Space.x8),
          Expanded(
            child: Text(
              event.isCancelled
                  ? l10n.eventDiscussionCancelledNotice
                  : l10n.eventDiscussionNoStakeNotice,
              style: TextStyle(color: colors.textMuted, fontSize: 13, height: 1.4),
            ),
          ),
        ],
      ),
    );
  }

  List<Widget> _thread(L10n l10n, Event event) {
    if (_loading) {
      return const [
        Padding(
          padding: EdgeInsets.symmetric(vertical: Space.x24),
          child: Center(child: CircularProgressIndicator.adaptive()),
        ),
      ];
    }
    if (_error != null) {
      return [ErrorStateView(error: _error!, onRetry: _load)];
    }
    if (_items.isEmpty) {
      return [
        EmptyStateView(
          title: l10n.eventDiscussionEmptyTitle,
          message: event.canDiscuss
              ? l10n.eventDiscussionEmptyCanPost
              : l10n.eventDiscussionEmptyReadOnly,
          icon: Icons.forum_outlined,
        ),
      ];
    }
    return [
      for (final post in _items) _entry(l10n, event, post),
      if (_loadingMore)
        const PaginationFooter(isLoading: true)
      else if (_moreError != null)
        PaginationFooter(isLoading: false, error: _moreError, onRetry: _loadMore)
      else if (_nextCursor != null)
        Center(
          child: TextButton(
            key: const Key('event-discussion-more'),
            onPressed: _loadMore,
            style: TextButton.styleFrom(
              minimumSize: const Size(kMinInteractiveDimension, kMinInteractiveDimension),
            ),
            child: Text(l10n.eventDiscussionLoadMore),
          ),
        ),
    ];
  }

  Widget _entry(L10n l10n, Event event, Post post) {
    final removing = _removing.contains(post.id);
    // An author deletes their own entry; a host removes anybody else's. A host's own entry is theirs to delete.
    final (label, semantics, asHost) = post.isOwn
        ? (l10n.actionDelete, l10n.eventDiscussionDeleteOwnLabel, false)
        : event.canManage
            ? (l10n.actionRemove, l10n.eventDiscussionRemoveLabel(post.bylineTitle), true)
            : (null, null, false);
    return Padding(
      padding: const EdgeInsets.only(bottom: Space.x8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          PostCard(
            key: ValueKey('event-discussion-${post.id}'),
            post: post,
            privateScopeCurrent:()=>_current,
            privateScopeRetired:widget.scopeRetired,
            onChanged: () { if (_current) setState(() {}); },
            onRemoved: () { if (_current) setState(() => _items = _items.where((item) => item.id != post.id).toList()); },
          ),
          if (label != null)
            Align(
              alignment: AlignmentDirectional.centerEnd,
              child: Semantics(
                button: true,
                label: semantics,
                excludeSemantics: true,
                child: TextButton.icon(
                  onPressed: removing ? null : () => _remove(post, asHost: asHost),
                  style: TextButton.styleFrom(
                    foregroundColor: context.colors.danger,
                    minimumSize: const Size(kMinInteractiveDimension, kMinInteractiveDimension),
                  ),
                  icon: const Icon(Icons.delete_outline, size: 18),
                  label: Text(label),
                ),
              ),
            ),
        ],
      ),
    );
  }
}
