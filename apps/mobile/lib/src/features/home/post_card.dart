import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../core/system_share.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/post.dart';
import '../../services/outbox.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../util/l10n_format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/link_preview_card.dart';
import '../../util/catalog_labels.dart';
import '../../widgets/poll_view.dart';
import '../../widgets/post_body.dart';
import '../../widgets/post_media.dart';
import '../../widgets/reaction_bar.dart';
import '../../widgets/reactions_sheet.dart';
import '../../widgets/states.dart';
import '../../widgets/translatable_text.dart';
import '../media/captions_sheet.dart';
import '../media/media_viewer_screen.dart';
import '../moderation/report_sheet.dart';
import 'bookmark_collections.dart';
import 'post_extras.dart';
import 'post_insights_sheet.dart';
import 'post_message_share_sheet.dart';
import '../../theme/brand.dart';
import '../communities/community_removal.dart';

/// One post, everywhere it appears.
///
/// Owns its own actions rather than taking a callback per action. Twelve callbacks would mean every
/// caller re-implements reacting, saving, reporting and blocking, and the fourth caller would get one of
/// them subtly wrong — the feed would roll back a failed reaction and the profile would not.
///
/// **Optimistic where it is safe, and only there.** Reactions, bookmarks and shares flip locally and roll
/// back on refusal (brief §81). Nothing that changes visibility or safety does: a block, a report, an
/// edit and an audience change wait for the server, because showing those as done before they are is a
/// lie about the user's own safety — or, for an edit, about what other people are reading.
///
/// **A reaction made offline is queued, not rolled back.** `PUT /reactions/…` is a state set, so the outbox
/// can send it later without risk of doubling; rolling it back would throw away a decision the person made
/// only because the train went into a tunnel.
class PostCard extends StatefulWidget {
  const PostCard({
    super.key,
    required this.post,
    this.onChanged,
    this.onRemoved,
    this.onEdited,
    this.isDetail = false,
    this.showThreadLine = false,
    this.extraActions = const [],
    this.privateScopeCurrent,
    this.privateScopeRetired,
  });

  final Post post;

  /// Optional lifetime of an own-private surface such as the archive.
  /// A card opened there must not outlive the session that owned its list.
  final bool Function()? privateScopeCurrent;
  final ValueListenable<bool>? privateScopeRetired;

  /// Surface-specific entries for the overflow menu, listed after the sharing entries — for example a
  /// community's Pin / Unpin, which the community screen passes only to its moderators. Empty by default, so
  /// every other surface is unchanged.
  final List<PostCardAction> extraActions;

  /// Called after a change the parent may want to persist or re-sort on.
  final VoidCallback? onChanged;

  /// Called when the post should leave the list — deleted, hidden, or its author blocked.
  final VoidCallback? onRemoved;

  /// Called with the server's copy after an edit or audience change, so a list can replace its own copy
  /// (see `PagedListViewState.replaceWhere`) instead of resurrecting the old text on the next scroll.
  final ValueChanged<Post>? onEdited;

  /// In detail mode the body is never truncated and the card does not navigate on tap.
  final bool isDetail;

  final bool showThreadLine;

  @override
  State<PostCard> createState() => _PostCardState();
}

/// One surface-supplied entry in a [PostCard]'s overflow menu ([PostCard.extraActions]).
///
/// The card only draws and dispatches it; the surface owns the action, its permission check and its feedback.
/// Give it a [key] so tests can find it, and a [semanticsLabel] when the short [label] needs the post's context
/// to make sense to a screen reader ("Pin" vs "Pin Asha's post to the top of the community").
@immutable
class PostCardAction {
  const PostCardAction({
    this.key,
    required this.icon,
    required this.label,
    this.semanticsLabel,
    this.enabled = true,
    required this.onSelected,
  });

  final Key? key;
  final IconData icon;
  final String label;
  final String? semanticsLabel;

  /// False while the surface has this action in flight, so it cannot be chosen twice.
  final bool enabled;

  /// Runs after the menu has closed.
  final Future<void> Function() onSelected;
}

/// Prefix of the value an extra menu entry pops with; the index follows it.
const String _extraPrefix = 'extra:';

class _PostCardState extends State<PostCard> {
  bool _busy = false;
  bool _ownerMutationBusy = false;
  bool _ownerMutationUnconfirmed = false;
  bool _repostReview = false;
  bool _feedActionBusy = false;
  final Set<String> _feedActionReview = {};
  bool _reactionBusy = false;
  bool _bookmarkBusy = false;
  bool _bookmarkReview = false;
  StreamSubscription<ReactionQueueReceipt>? _reactionReceipts;

  /// The server's answer to an edit, until the parent hands down a newer post.
  Post? _edited;

  Post get _post => _edited ?? widget.post;

  Services get _services => NexoraScope.of(context);

  bool get _privateCurrent =>
      mounted && (widget.privateScopeCurrent?.call() ?? true);

  String? _currentOwner() {
    final services = _services;
    if (!services.api.hasSession ||
        !services.session.isValidated ||
        services.session.status != AuthStatus.signedIn) {
      return null;
    }
    return services.session.profileCacheOwner;
  }

  bool _ownedBy(Post post, String owner) =>
      post.isOwn &&
      (post.authorPage == null
          ? post.authorId == owner
          : post.authorId.isEmpty && post.authorPage!.pageId.isNotEmpty);

  bool _ownActionCurrent(Post post, String? owner, int epoch) =>
      _privateCurrent &&
      owner != null &&
      owner == _currentOwner() &&
      _services.api.credentialEpoch == epoch &&
      _ownedBy(post, owner) &&
      _post.id == post.id &&
      _post.authorId == post.authorId &&
      _post.authorPage?.pageId == post.authorPage?.pageId;

  Widget _privateModal(BuildContext context, Widget child) {
    final signal = widget.privateScopeRetired;
    if (signal == null) return child;
    return ValueListenableBuilder<bool>(
      valueListenable: signal,
      builder: (context, retired, _) {
        if (!retired) return child;
        final l10n = L10n.of(context);
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(Space.x16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(l10n.deleteAccountScreenSessionChanged),
                TextButton(
                  onPressed: () => Navigator.of(context).pop(),
                  child: Text(l10n.actionClose),
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  /// Unique per card *instance*, so the same post alive in two tabs cannot produce two heroes with one tag.
  late final String _heroPrefix =
      'post-${widget.post.id}-${identityHashCode(this)}';

  @override
  void didUpdateWidget(covariant PostCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.post, widget.post)) {
      _edited = null;
      _ownerMutationUnconfirmed = false;
      _repostReview = false;
      _bookmarkReview = false;
      _feedActionReview.clear();
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _reactionReceipts ??= _services.outbox.reactionReceipts.listen((receipt) {
      if (!mounted ||
          _reactionBusy ||
          receipt.targetType != 'POST' ||
          !_reactionCurrent(_post, receipt.owner, receipt.epoch) ||
          receipt.targetId != _post.id) {
        return;
      }
      setState(() {
        _post.viewerReaction = receipt.summary.viewerReaction;
        _post.reactionCount = receipt.summary.total;
      });
      widget.onChanged?.call();
    });
  }

  @override
  void dispose() {
    _reactionReceipts?.cancel();
    super.dispose();
  }

  void _adopt(Post updated) {
    setState(() => _edited = updated);
    widget.onEdited?.call(updated);
    widget.onChanged?.call();
  }

  // ------------------------------------------------------------------ actions

  /// Tap reacts with the default type; long-press opens the picker.
  ///
  /// The default is the *first configured* type rather than a hardcoded `LIKE`, so a deployment that
  /// reorders or renames its reactions gets a sensible tap action without an app change.
  String? _reactionOwner() {
    final services = _services;
    if (!services.api.hasSession ||
        services.session.status != AuthStatus.signedIn) {
      return null;
    }
    return services.session.profileCacheOwner;
  }

  bool _reactionCurrent(Post selected, String? owner, int? epoch) =>
      _privateCurrent &&
      owner != null &&
      _reactionOwner() == owner &&
      _services.api.credentialEpoch == epoch &&
      _post.id == selected.id;

  Future<void> _toggleDefaultReaction() async {
    if (!_privateCurrent || _reactionBusy) return;
    final selected = _post;
    final owner = _reactionOwner();
    final epoch = _services.api.credentialEpoch;
    if (!_reactionCurrent(selected, owner, epoch)) return;
    final queue = _services.outbox;
    final review = queue.reviewedReactionFor('POST', selected.id);
    if (review != null) {
      await _checkReaction(selected, owner!, epoch, review);
      return;
    }
    final types = await _services.reactions.types();
    if (!_reactionCurrent(selected, owner, epoch)) return;
    final fallback = types.isEmpty ? 'LIKE' : types.first.key;
    final pending = queue.pendingReactionFor('POST', selected.id);
    final current = pending == null
        ? selected.viewerReaction
        : pending.reactionType;
    await _applyReaction(
      selected,
      owner!,
      epoch,
      current == null ? fallback : null,
    );
  }

  Future<void> _openReactionPicker() async {
    if (!_privateCurrent || _reactionBusy) return;
    final selected = _post;
    final owner = _reactionOwner();
    final epoch = _services.api.credentialEpoch;
    if (!_reactionCurrent(selected, owner, epoch)) return;
    final queue = _services.outbox;
    final review = queue.reviewedReactionFor('POST', selected.id);
    if (review != null) {
      await _checkReaction(selected, owner!, epoch, review);
      return;
    }
    HapticFeedback.mediumImpact();
    final types = await _services.reactions.types();
    if (!mounted || !_reactionCurrent(selected, owner, epoch)) return;
    final pending = queue.pendingReactionFor('POST', selected.id);
    final chosen = await showReactionPicker(
      context,
      types: types,
      current: pending == null ? selected.viewerReaction : pending.reactionType,
    );
    if (chosen == null || !_reactionCurrent(selected, owner, epoch)) return;
    await _applyReaction(
      selected,
      owner!,
      epoch,
      chosen.isEmpty ? null : chosen,
    );
  }

  void _setReaction(String? previous, String? next) {
    _post.viewerReaction = next;
    if (previous == null && next != null) _post.reactionCount += 1;
    if (previous != null && next == null) {
      _post.reactionCount = (_post.reactionCount - 1).clamp(0, 1 << 31);
    }
  }

  Future<void> _checkReaction(
    Post selected,
    String owner,
    int epoch,
    OutboxEntry entry,
  ) async {
    if (_reactionBusy || !_reactionCurrent(selected, owner, epoch)) return;
    final services = _services;
    final l10n = L10n.of(context);
    setState(() => _reactionBusy = true);
    try {
      final result = await services.outbox.reconcileReaction(entry);
      if (!mounted || !_reactionCurrent(selected, owner, epoch)) return;
      if (result != null) {
        setState(() {
          _post.viewerReaction = result.viewerReaction;
          _post.reactionCount = result.total;
        });
        widget.onChanged?.call();
      }
      if (result == null ||
          services.outbox.reviewedReactionFor('POST', selected.id) != null) {
        showMessage(context, l10n.postReactionUnconfirmed, isError: true);
      }
    } finally {
      if (mounted) setState(() => _reactionBusy = false);
    }
  }

  Future<void> _applyReaction(
    Post selected,
    String owner,
    int epoch,
    String? next,
  ) async {
    if (_reactionBusy || !_reactionCurrent(selected, owner, epoch)) return;
    final services = _services;
    if (services.outbox.reviewedReactionFor('POST', selected.id) != null) {
      return;
    }
    final previous = _post.viewerReaction;
    final previousCount = _post.reactionCount;
    if (previous == next &&
        services.outbox.pendingReactionFor('POST', selected.id) == null) {
      return;
    }
    final l10n = L10n.of(context);
    final offlineBeforeDispatch =
        services.network.deviceOffline || !services.session.isValidated;
    OutboxEntry? review;
    HapticFeedback.selectionClick();
    setState(() {
      _reactionBusy = true;
      _setReaction(previous, next);
    });
    widget.onChanged?.call();
    try {
      if (offlineBeforeDispatch) {
        await services.outbox.enqueueReaction(
          targetType: 'POST',
          targetId: selected.id,
          reactionType: next,
          expectedOwner: owner,
        );
        if (mounted && _reactionCurrent(selected, owner, epoch)) {
          showMessage(context, l10n.postReactionQueued);
        }
        return;
      }
      review = await services.outbox.rememberReactionForReview(
        targetType: 'POST',
        targetId: selected.id,
        reactionType: next,
        expectedOwner: owner,
      );
      if (!_reactionCurrent(selected, owner, epoch) ||
          !services.outbox.mayDispatchReaction(review)) {
        return;
      }
      final result = await services.reactions.setReactionExact(
        targetType: 'POST',
        targetId: selected.id,
        reactionType: next,
      );
      if (!_reactionCurrent(selected, owner, epoch)) return;
      if (!await services.outbox.completeReaction(review, result)) {
        throw StateError('Reaction receipt not current');
      }
      if (!mounted || !_reactionCurrent(selected, owner, epoch)) return;
      setState(() {
        _post.viewerReaction = result.viewerReaction;
        _post.reactionCount = result.total;
      });
      widget.onChanged?.call();
      if (next != null) {
        services.analytics.record(
          'reaction_added',
          properties: {
            'targetType': 'POST',
            'targetId': selected.id,
            'reactionType': next,
            'previousType': previous,
          },
        );
      }
    } catch (error) {
      if (!_reactionCurrent(selected, owner, epoch)) return;
      final refused = reactionDefiniteRefusal(error);
      if (review != null && refused) {
        try {
          await services.outbox.refuseReaction(review);
        } catch (_) {}
      }
      if (!mounted || !_reactionCurrent(selected, owner, epoch)) return;
      HapticFeedback.heavyImpact();
      setState(() {
        _post.viewerReaction = previous;
        _post.reactionCount = previousCount;
      });
      widget.onChanged?.call();
      showMessage(
        context,
        refused ? describeError(error) : l10n.postReactionUnconfirmed,
        isError: true,
      );
    } finally {
      if (review != null) services.outbox.finishReactionAttempt(review);
      if (mounted) setState(() => _reactionBusy = false);
    }
  }

  void _openReactions() {
    showReactionsSheet(context, targetType: 'POST', targetId: _post.id);
  }

  Future<void> _bookmarkButton() async {
    if (!_privateCurrent) return;
    final owner = _currentOwner(), epoch = _services.api.credentialEpoch;
    if (_bookmarkReview && owner != null) {
      context.push('/saved');
      return;
    }
    await _toggleBookmark(_post, owner, epoch);
  }

  Future<void> _toggleBookmark(Post selected, String? owner, int epoch) async {
    if (!_shareCurrent(selected, owner, epoch) ||
        _bookmarkBusy ||
        _bookmarkReview) {
      return;
    }
    final services = _services;
    final l10n = L10n.of(context);
    final desired = !selected.viewerBookmarked;
    setState(() => _bookmarkBusy = true);
    try {
      if (desired) {
        await services.posts.bookmark(selected.id);
      } else {
        await services.posts.removeBookmark(selected.id);
      }
      if (!mounted || !_shareCurrent(selected, owner, epoch)) return;
      setState(() => _post.viewerBookmarked = desired);
      widget.onChanged?.call();
      showMessage(context, desired ? l10n.postSaved : l10n.postUnsaved);
    } catch (error) {
      if (!mounted || !_shareCurrent(selected, owner, epoch)) return;
      if (reactionDefiniteRefusal(error)) {
        showMessage(context, describeError(error), isError: true);
        return;
      }
      // Read-only reconciliation of the visible post's actual own state.
      final confirmed = await services.posts.readBookmarkState(selected.id);
      if (!mounted || !_shareCurrent(selected, owner, epoch)) return;
      if (confirmed != null) {
        setState(() => _post.viewerBookmarked = confirmed);
        widget.onChanged?.call();
      }
      if (confirmed == desired) {
        showMessage(context, desired ? l10n.postSaved : l10n.postUnsaved);
      } else {
        setState(() => _bookmarkReview = true);
        showMessage(context, l10n.postBookmarkUnconfirmed, isError: true);
      }
    } finally {
      if (mounted && _shareCurrent(selected, owner, epoch)) {
        setState(() => _bookmarkBusy = false);
      }
    }
  }

  /// A collection move is deliberate, including an explicit default selection.
  /// A bookmark boolean alone cannot confirm the collection's identity.
  Future<void> _saveToCollection(
    Post selected,
    String? owner,
    int epoch,
  ) async {
    if (!_shareCurrent(selected, owner, epoch) ||
        _bookmarkBusy ||
        _bookmarkReview) {
      return;
    }
    final l10n = L10n.of(context);
    final services = _services;
    setState(() => _bookmarkBusy = true);
    try {
      final choice = await pickBookmarkCollection(context);
      if (choice == null || !_shareCurrent(selected, owner, epoch)) return;
      final receipt = await services.bookmarks.saveTo(selected.id, choice.name);
      if (!mounted || !_shareCurrent(selected, owner, epoch)) return;
      setState(() => _post.viewerBookmarked = true);
      widget.onChanged?.call();
      showMessage(
        context,
        receipt.collection == null
            ? l10n.postSaved
            : l10n.savedMovedTo(receipt.collection!),
      );
    } catch (error) {
      if (!mounted || !_shareCurrent(selected, owner, epoch)) return;
      if (reactionDefiniteRefusal(error)) {
        showMessage(context, describeError(error), isError: true);
      } else {
        setState(() => _bookmarkReview = true);
        showMessage(context, l10n.postBookmarkUnconfirmed, isError: true);
      }
    } finally {
      if (mounted && _shareCurrent(selected, owner, epoch)) {
        setState(() => _bookmarkBusy = false);
      }
    }
  }

  void _openComments() {
    // Detail mode is already the comment surface, so tapping there scrolls rather than pushing a second
    // copy of the same screen onto the stack.
    if (widget.isDetail) return;
    context.push('/p/${_post.id}');
  }

  /// Opens the byline's target: a page for a page post, a profile otherwise.
  ///
  /// Does nothing when the server withheld the identity — a deleted account, or a page unpublished after
  /// it posted. Silence is right here: there is no destination, and pushing a route built from an id would
  /// land on "not found" instead.
  void _openAuthor() {
    final route = _post.bylineRoute;
    if (route == null) return;
    context.push(route);
  }

  void _openMedia(int index) {
    context.push(
      '/media-viewer',
      extra: MediaViewerArgs(
        media: _post.media,
        initialIndex: index,
        heroTagPrefix: _heroPrefix,
      ),
    );
  }

  Future<void> _share(BuildContext anchor) async {
    if (!_privateCurrent) return;
    final selected = _post;
    final owner = _currentOwner();
    final epoch = _services.api.credentialEpoch;
    bool current() =>
        _privateCurrent &&
        _post.id == selected.id &&
        _currentOwner() == owner &&
        _services.api.credentialEpoch == epoch;
    final l10n = L10n.of(context);
    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => _privateModal(
        context,
        SafeArea(
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (selected.allowReshare) ...[
                  ListTile(
                    leading: const Icon(Icons.repeat),
                    title: Text(l10n.postRepost),
                    subtitle: Text(l10n.postRepostBody),
                    enabled: !_repostReview,
                    onTap: _repostReview
                        ? null
                        : () => Navigator.of(context).pop('repost'),
                  ),
                  ListTile(
                    leading: const Icon(Icons.format_quote),
                    title: Text(l10n.postQuote),
                    subtitle: Text(l10n.postQuoteBody),
                    onTap: () => Navigator.of(context).pop('quote'),
                  ),
                ] else
                  ListTile(
                    leading: const Icon(Icons.repeat),
                    // Stated rather than silently absent: the author turned resharing off, and that is
                    // information, not a missing feature.
                    title: Text(l10n.postReshareOff),
                    subtitle: Text(l10n.postReshareOffBody),
                    enabled: false,
                  ),
                if (owner != null && isPostMessageShareId(selected.id))
                  ListTile(
                    leading: const Icon(Icons.chat_bubble_outline),
                    title: Text(l10n.postMessageShareTitle),
                    onTap: () => Navigator.of(context).pop('message'),
                  ),
                ListTile(
                  leading: const Icon(Icons.ios_share),
                  title: Text(l10n.postShareVia),
                  onTap: () => Navigator.of(context).pop('system'),
                ),
                ListTile(
                  leading: const Icon(Icons.link),
                  title: Text(l10n.actionCopyLink),
                  onTap: () => Navigator.of(context).pop('copy'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    if (action == null || !mounted || !current()) return;

    switch (action) {
      case 'copy':
        await _copyLink(selected, owner, epoch);
      case 'message':
        if (owner != null && current()) {
          final services = _services;
          final session = services.api.sessionGeneration;
          await showModalBottomSheet<void>(
            context: context,
            isScrollControlled: true,
            builder: (context) => _privateModal(
              context,
              PostMessageShareSheet(
                services: services,
                owner: owner,
                epoch: epoch,
                session: session,
                postId: selected.id,
                sourceCurrent: () => current() && identical(_post, selected),
              ),
            ),
          );
        }
      case 'system':
        if (anchor.mounted) {
          await _systemShare(anchor, selected, owner, epoch);
        }
      case 'repost':
        if (owner != null && selected.allowReshare) {
          await _repost(selected, owner, epoch);
        }
      case 'quote':
        if (!mounted || owner == null || !selected.allowReshare || !current()) {
          return;
        }
        context.push('/compose', extra: {'quotePostId': selected.id});
    }
  }

  /// The platform share sheet with the post's web link. Only the link: the body may be narrower-audience
  /// than wherever it is pasted, and the web page applies the audience check the paste cannot.
  bool _shareCurrent(Post selected, String? owner, int epoch) =>
      _privateCurrent &&
      owner != null &&
      _currentOwner() == owner &&
      _services.api.credentialEpoch == epoch &&
      _post.id == selected.id;

  Future<void> _systemShare(
    BuildContext anchor,
    Post selected,
    String? owner,
    int epoch,
  ) async {
    if (!_shareCurrent(selected, owner, epoch)) return;
    final origin = SystemShare.originOf(anchor);
    final services = _services;
    final subject = _authorTitle;
    try {
      final outcome = await SystemShare.shareUri(
        postWebUri(selected.id),
        subject: subject,
        origin: origin,
      );
      if (!_shareCurrent(selected, owner, epoch) ||
          outcome != SystemShareOutcome.shared) {
        return;
      }
      services.analytics.record(
        'share_created',
        properties: {'postId': selected.id, 'channel': 'external'},
      );
    } catch (error) {
      if (mounted && _shareCurrent(selected, owner, epoch)) {
        showMessage(context, describeError(error), isError: true);
      }
    }
  }

  Future<void> _repost(Post selected, String owner, int epoch) async {
    bool current() =>
        _privateCurrent &&
        _currentOwner() == owner &&
        _services.api.credentialEpoch == epoch &&
        _post.id == selected.id;
    if (!current() || _busy || _repostReview || !selected.allowReshare) return;
    final l10n = L10n.of(context);
    final root = selected.kind == 'REPOST'
        ? selected.originalPost?.id
        : selected.id;
    if (root == null || root.isEmpty) {
      showMessage(context, l10n.postUnavailableTitle, isError: true);
      return;
    }
    final services = _services;
    final generation = services.store.privatePageGeneration;
    final fingerprint = sha256
        .convert(utf8.encode('plain-repost:$root'))
        .toString();
    final key =
        'repost-${DateTime.now().microsecondsSinceEpoch.toRadixString(36)}-${Random.secure().nextInt(1 << 32).toRadixString(36)}';
    Future<void> clearReview() => services.store.clearPostCreateReview(
      fingerprint,
      key,
      viewerId: owner,
      generation: generation,
    );
    void review() {
      if (!mounted || !current()) return;
      setState(() => _repostReview = true);
      showMessage(context, l10n.postRepostUnconfirmed, isError: true);
    }

    setState(() => _busy = true);
    try {
      final reserved = await services.store.reservePostCreateReview(
        fingerprint,
        key,
        viewerId: owner,
        generation: generation,
      );
      if (!reserved || !current()) {
        review();
        return;
      }
      await services.posts.repostExact(
        selected.id,
        expectedRoot: root,
        owner: owner,
        idempotencyKey: key,
      );
      if (!current()) return;
      await clearReview();
      if (!current()) return;
      // A receipt describes the own repost, not the displayed post's count.
      // Read back the displayed post only, since a repost-of-repost acts on
      // the root but the selected wrapper still has its own separate count.
      final count = await services.posts.readShareCount(selected.id);
      if (!mounted || !current()) return;
      if (count != null) setState(() => _post.shareCount = count);
      showMessage(context, l10n.postReposted);
      widget.onChanged?.call();
    } on ApiException catch (error) {
      if (!mounted || !current()) return;
      final refused =
          error.status >= 400 &&
          error.status < 500 &&
          !const [408, 409, 425, 429].contains(error.status);
      if (!refused) {
        review();
        return;
      }
      try {
        await clearReview();
      } catch (_) {
        review();
        return;
      }
      if (mounted && current()) {
        showMessage(context, describeError(error), isError: true);
      }
    } catch (_) {
      review();
    } finally {
      if (mounted && current()) setState(() => _busy = false);
    }
  }

  Future<void> _copyLink(Post selected, String? owner, int epoch) async {
    if (!_shareCurrent(selected, owner, epoch)) return;
    final l10n = L10n.of(context);
    final services = _services;
    try {
      await Clipboard.setData(
        ClipboardData(text: postWebUri(selected.id).toString()),
      );
      if (!mounted || !_shareCurrent(selected, owner, epoch)) return;
      services.analytics.record(
        'share_created',
        properties: {'postId': selected.id, 'channel': 'copy_link'},
      );
      showMessage(context, l10n.postLinkCopied);
    } catch (error) {
      if (mounted && _shareCurrent(selected, owner, epoch)) {
        showMessage(context, describeError(error), isError: true);
      }
    }
  }

  /// Whether the edit option is worth offering. The server enforces the window; this only avoids a control
  /// that can do nothing but fail. Reposts have no body of their own to edit.
  bool get _canEdit {
    if (!_post.isOwn || _post.kind == 'REPOST') return false;
    // A scheduled post has not been read by anybody yet, so the server lets its author edit it at any time.
    if (_post.isScheduled) return true;
    final window = _services.config.config.postEditWindowSeconds;
    if (window <= 0) return true;
    return DateTime.now()
            .toUtc()
            .difference(_post.createdAt.toUtc())
            .inSeconds <
        window;
  }

  Future<void> _edit() async {
    final post = _post;
    final owner = _currentOwner();
    final epoch = _services.api.credentialEpoch;
    if (!_ownActionCurrent(post, owner, epoch)) return;
    final l10n = L10n.of(context);
    final updated = await showModalBottomSheet<Post>(
      context: context,
      isScrollControlled: true,
      builder: (context) => EditPostSheet(post: post),
    );
    if (updated == null || !mounted || !_ownActionCurrent(post, owner, epoch)) {
      return;
    }
    _adopt(updated);
    showMessage(context, l10n.postEditSaved);
  }

  bool _ambiguousOwnMutation(Object error) =>
      error is! ApiException ||
      error.isNetwork ||
      error.isNotFound ||
      error.status == 409 ||
      error.status == 408 ||
      error.status >= 500 ||
      (error.status >= 200 && error.status < 300);

  Future<void> _delete() async {
    final post = _post;
    final owner = _currentOwner();
    final epoch = _services.api.credentialEpoch;
    if (_ownerMutationBusy ||
        _ownerMutationUnconfirmed ||
        !_ownActionCurrent(post, owner, epoch)) {
      return;
    }
    final l10n = L10n.of(context);
    setState(() => _ownerMutationBusy = true);
    try {
      final confirmed = await confirmDestructive(
        context,
        title: l10n.postDeleteTitle,
        message: l10n.postDeleteBody,
        confirmLabel: l10n.actionDelete,
      );
      if (!confirmed || !mounted || !_ownActionCurrent(post, owner, epoch)) {
        return;
      }
      await _services.posts.delete(post.id);
      if (!mounted || !_ownActionCurrent(post, owner, epoch)) return;
      showMessage(context, l10n.postDeleted);
      widget.onRemoved?.call();
    } catch (error) {
      if (mounted && _ownActionCurrent(post, owner, epoch)) {
        if (_ambiguousOwnMutation(error)) {
          setState(() => _ownerMutationUnconfirmed = true);
        }
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (mounted && _ownActionCurrent(post, owner, epoch)) {
        setState(() => _ownerMutationBusy = false);
      }
    }
  }

  /// Archives/restores the selected own post only after the exact response.
  /// An unconfirmed visibility mutation requires a freshly loaded card.
  Future<void> _setArchived(bool archived) async {
    final post = _post;
    final owner = _currentOwner();
    final epoch = _services.api.credentialEpoch;
    if (_ownerMutationBusy ||
        _ownerMutationUnconfirmed ||
        !_ownActionCurrent(post, owner, epoch)) {
      return;
    }
    final l10n = L10n.of(context);
    setState(() => _ownerMutationBusy = true);
    try {
      final updated = archived
          ? await _services.posts.archive(
              post.id,
              expectedAuthor: post.authorId,
              expectedAuthorPage: post.authorPage?.pageId,
            )
          : await _services.posts.unarchive(
              post.id,
              expectedAuthor: post.authorId,
              expectedAuthorPage: post.authorPage?.pageId,
            );
      if (!mounted || !_ownActionCurrent(post, owner, epoch)) return;
      showMessage(
        context,
        archived ? l10n.postArchivedDone : l10n.postUnarchivedDone,
      );
      if (widget.isDetail || widget.onRemoved == null) {
        _adopt(updated);
      } else {
        widget.onRemoved?.call();
      }
    } catch (error) {
      if (mounted && _ownActionCurrent(post, owner, epoch)) {
        if (_ambiguousOwnMutation(error)) {
          setState(() => _ownerMutationUnconfirmed = true);
        }
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (mounted && _ownActionCurrent(post, owner, epoch)) {
        setState(() => _ownerMutationBusy = false);
      }
    }
  }

  Future<void> _changeAudience() async {
    final post = _post;
    final owner = _currentOwner();
    final epoch = _services.api.credentialEpoch;
    if (!_ownActionCurrent(post, owner, epoch)) return;
    final l10n = L10n.of(context);
    final chosen = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Padding(
                padding: const EdgeInsets.all(Space.x16),
                child: Text(
                  l10n.postAudienceExplainer,
                  style: const TextStyle(fontSize: 13),
                ),
              ),
              for (final value in postAudiences)
                ListTile(
                  title: Text(audienceLabelOf(l10n, value)),
                  trailing: _post.audience == value
                      ? const Icon(Icons.check)
                      : null,
                  onTap: () => Navigator.of(context).pop(value),
                ),
            ],
          ),
        ),
      ),
    );
    if (chosen == null ||
        chosen == post.audience ||
        !mounted ||
        !_ownActionCurrent(post, owner, epoch)) {
      return;
    }
    try {
      // The server's answer is adopted rather than the requested value: an account-level ceiling may
      // narrow it further than asked.
      final updated = await _services.posts.changeAudience(post.id, chosen);
      if (!mounted || !_ownActionCurrent(post, owner, epoch)) return;
      _adopt(updated);
      showMessage(
        context,
        updated.audience == chosen
            ? l10n.postAudienceUpdated
            : l10n.postAudienceNarrowed(
                audienceLabelOf(l10n, updated.audience),
              ),
      );
    } catch (error) {
      if (mounted && _ownActionCurrent(post, owner, epoch)) {
        showMessage(context, describeError(error), isError: true);
      }
    }
  }

  bool _canTargetAuthor(Post selected, String? owner) =>
      selected.authorPage == null &&
      selected.authorId.isNotEmpty &&
      selected.authorId != owner;

  Future<void> _feedAction(
    String action,
    Post selected,
    String? owner,
    int epoch,
  ) async {
    bool current() =>
        _shareCurrent(selected, owner, epoch) &&
        _post.authorId == selected.authorId &&
        _post.authorPage?.pageId == selected.authorPage?.pageId;
    if (!current() || _feedActionBusy || _feedActionReview.contains(action)) {
      return;
    }
    if ((action == 'mute' || action == 'block') &&
        !_canTargetAuthor(selected, owner)) {
      return;
    }
    final services = _services;
    final l10n = L10n.of(context);
    setState(() => _feedActionBusy = true);
    try {
      if (action == 'block') {
        final confirmed = await confirmDestructive(
          context,
          title: l10n.postBlockTitle(_authorTitle),
          message: l10n.postBlockBody(Brand.name),
          confirmLabel: l10n.actionBlock,
        );
        if (!confirmed || !current()) return;
        await services.social.block(selected.authorId);
      } else if (action == 'mute') {
        await services.social.mute(selected.authorId);
      } else if (action == 'hide' || action == 'notInterested') {
        await services.discovery.feedSignal(
          action == 'hide' ? 'HIDE_POST' : 'NOT_INTERESTED',
          postId: selected.id,
        );
      } else {
        return;
      }
      if (!mounted || !current()) return;
      final notice = switch (action) {
        'block' => l10n.postBlocked,
        'mute' => l10n.postMutedDone,
        'notInterested' => l10n.postNotInterestedDone,
        _ => null,
      };
      if (notice != null) showMessage(context, notice);
      widget.onRemoved?.call();
    } catch (error) {
      if (!mounted || !current()) return;
      if (_ambiguousOwnMutation(error)) {
        setState(() => _feedActionReview.add(action));
        showMessage(context, l10n.postFeedActionUnconfirmed, isError: true);
      } else {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (mounted) setState(() => _feedActionBusy = false);
    }
  }

  Future<void> _report() async {
    final filed = await showReportSheet(
      context,
      targetType: 'POST',
      targetId: _post.id,
      sourceSurface: widget.isDetail ? 'POST_DETAIL' : 'FEED',
    );
    if (filed == true && mounted) widget.onRemoved?.call();
  }

  Future<void> _openOverflow(BuildContext anchor) async {
    if (!_privateCurrent) return;
    final selected = _post;
    final owner = _currentOwner();
    final epoch = _services.api.credentialEpoch;
    final l10n = L10n.of(context);
    final isOwn = _post.isOwn;
    final canEdit = _canEdit;
    // Captions attach to the author's own video asset (owner-only on the server), so only on their post.
    final hasVideo = isOwn && _post.media.any((asset) => asset.isVideo);
    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => _privateModal(
        context,
        SafeArea(
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                ListTile(
                  leading: Icon(
                    _post.viewerBookmarked
                        ? Icons.bookmark
                        : Icons.bookmark_border,
                  ),
                  title: Text(
                    _post.viewerBookmarked
                        ? l10n.actionUnsaveItem
                        : l10n.actionSaveItem,
                  ),
                  enabled: !_bookmarkBusy && !_bookmarkReview,
                  onTap: _bookmarkBusy || _bookmarkReview
                      ? null
                      : () => Navigator.of(context).pop('bookmark'),
                ),
                ListTile(
                  leading: const Icon(Icons.collections_bookmark_outlined),
                  title: Text(l10n.savedSaveToCollection),
                  enabled: !_bookmarkBusy && !_bookmarkReview,
                  onTap: _bookmarkBusy || _bookmarkReview
                      ? null
                      : () => Navigator.of(context).pop('collection'),
                ),
                ListTile(
                  leading: const Icon(Icons.link),
                  title: Text(l10n.actionCopyLink),
                  onTap: () => Navigator.of(context).pop('copy'),
                ),
                ListTile(
                  leading: const Icon(Icons.ios_share),
                  title: Text(l10n.postShareVia),
                  onTap: () => Navigator.of(context).pop('system'),
                ),
                for (var i = 0; i < widget.extraActions.length; i++)
                  ListTile(
                    key: widget.extraActions[i].key,
                    leading: Icon(widget.extraActions[i].icon),
                    title: Text(
                      widget.extraActions[i].label,
                      semanticsLabel: widget.extraActions[i].semanticsLabel,
                    ),
                    enabled: widget.extraActions[i].enabled,
                    onTap: () => Navigator.of(context).pop('$_extraPrefix$i'),
                  ),
                if (isOwn) ...[
                  if (canEdit)
                    ListTile(
                      leading: const Icon(Icons.edit_outlined),
                      title: Text(l10n.postMenuEdit),
                      onTap: () => Navigator.of(context).pop('edit'),
                    ),
                  ListTile(
                    leading: const Icon(Icons.visibility_outlined),
                    title: Text(l10n.postMenuChangeAudience),
                    onTap: () => Navigator.of(context).pop('audience'),
                  ),
                  ListTile(
                    key: const Key('post-menu-insights'),
                    leading: const Icon(Icons.insights_outlined),
                    title: Text(l10n.postMenuInsights),
                    onTap: () => Navigator.of(context).pop('insights'),
                  ),
                  if (hasVideo)
                    ListTile(
                      key: const Key('post-menu-captions'),
                      leading: const Icon(Icons.closed_caption_outlined),
                      title: Text(l10n.postMenuCaptions),
                      onTap: () => Navigator.of(context).pop('captions'),
                    ),
                  // Only a published post can be archived: a scheduled or held one is already visible to
                  // nobody but its author, and the server refuses it (409).
                  // A post its community's moderators removed (V1078) is archived too, but not the author's to
                  // restore — the server refuses the unarchive — so the toggle is not offered for it.
                  if (!_post.isRemovedByCommunity &&
                      (_post.isArchived ||
                          (!_post.isScheduled && !_post.pendingApproval)))
                    ListTile(
                      key: const Key('post-menu-archive'),
                      leading: Icon(
                        _post.isArchived
                            ? Icons.unarchive_outlined
                            : Icons.archive_outlined,
                      ),
                      title: Text(
                        _post.isArchived
                            ? l10n.postMenuUnarchive
                            : l10n.postMenuArchive,
                      ),
                      subtitle: Text(
                        _post.isArchived
                            ? l10n.postMenuUnarchiveBody
                            : l10n.postMenuArchiveBody,
                      ),
                      enabled:
                          !_ownerMutationBusy && !_ownerMutationUnconfirmed,
                      onTap: _ownerMutationBusy || _ownerMutationUnconfirmed
                          ? null
                          : () => Navigator.of(
                              context,
                            ).pop(_post.isArchived ? 'unarchive' : 'archive'),
                    ),
                  ListTile(
                    leading: const Icon(Icons.delete_outline),
                    title: Text(l10n.actionDelete),
                    enabled: !_ownerMutationBusy && !_ownerMutationUnconfirmed,
                    onTap: _ownerMutationBusy || _ownerMutationUnconfirmed
                        ? null
                        : () => Navigator.of(context).pop('delete'),
                  ),
                ] else ...[
                  ListTile(
                    leading: const Icon(Icons.thumb_down_outlined),
                    title: Text(l10n.postMenuNotInterested),
                    enabled:
                        !_feedActionBusy &&
                        !_feedActionReview.contains('notInterested'),
                    onTap:
                        _feedActionBusy ||
                            _feedActionReview.contains('notInterested')
                        ? null
                        : () => Navigator.of(context).pop('notInterested'),
                  ),
                  ListTile(
                    leading: const Icon(Icons.visibility_off_outlined),
                    title: Text(l10n.postMenuHide),
                    enabled:
                        !_feedActionBusy && !_feedActionReview.contains('hide'),
                    onTap: _feedActionBusy || _feedActionReview.contains('hide')
                        ? null
                        : () => Navigator.of(context).pop('hide'),
                  ),
                  if (_canTargetAuthor(selected, owner))
                    ListTile(
                      leading: const Icon(Icons.volume_off_outlined),
                      title: Text(l10n.postMenuMute(_authorTitle)),
                      subtitle: Text(l10n.postMenuMuteBody),
                      enabled:
                          !_feedActionBusy &&
                          !_feedActionReview.contains('mute'),
                      onTap:
                          _feedActionBusy || _feedActionReview.contains('mute')
                          ? null
                          : () => Navigator.of(context).pop('mute'),
                    ),
                  if (_canTargetAuthor(selected, owner))
                    ListTile(
                      leading: const Icon(Icons.block),
                      title: Text(l10n.postMenuBlock(_authorTitle)),
                      enabled:
                          !_feedActionBusy &&
                          !_feedActionReview.contains('block'),
                      onTap:
                          _feedActionBusy || _feedActionReview.contains('block')
                          ? null
                          : () => Navigator.of(context).pop('block'),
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
        ),
      ),
    );
    if (action == null || !mounted) return;

    if (action.startsWith(_extraPrefix)) {
      final index = int.tryParse(action.substring(_extraPrefix.length));
      if (index != null && index < widget.extraActions.length) {
        await widget.extraActions[index].onSelected();
      }
      return;
    }

    switch (action) {
      case 'bookmark':
        await _toggleBookmark(selected, owner, epoch);
      case 'collection':
        await _saveToCollection(selected, owner, epoch);
      case 'copy':
        await _copyLink(selected, owner, epoch);
      case 'system':
        if (anchor.mounted) {
          await _systemShare(anchor, selected, owner, epoch);
        }
      case 'edit':
        await _edit();
      case 'audience':
        await _changeAudience();
      case 'captions':
        await showCaptionsSheet(context, _post.media);
      case 'insights':
        await showPostInsightsSheet(context, _post.id);
      case 'delete':
        await _delete();
      case 'archive':
        await _setArchived(true);
      case 'unarchive':
        await _setArchived(false);
      case 'notInterested':
      case 'hide':
      case 'mute':
      case 'block':
        await _feedAction(action, selected, owner, epoch);
      case 'report':
        await _report();
    }
  }

  String get _authorTitle => _post.bylineTitle;

  // -------------------------------------------------------------------- build

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final reacted = _post.viewerReaction != null;
    final reactionKey = _post.viewerReaction;

    final card = Container(
      decoration: BoxDecoration(
        color: colors.surface,
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      padding: const EdgeInsetsDirectional.fromSTEB(
        Space.x16,
        Space.x16,
        Space.x8,
        Space.x4,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _header(context),
          if (_post.body.isNotEmpty) ...[
            const SizedBox(height: Space.x12),
            Padding(
              padding: const EdgeInsetsDirectional.only(end: Space.x8),
              // "See translation" when the server can translate and the post is in a language the reader does not
              // read; exactly the body otherwise. Lists translate on sight when the reader turned that on.
              child: TranslatableText(
                targetType: 'POST',
                targetId: _post.id,
                language: _post.language,
                automatic: true,
                child: PostBody(
                  body: _post.body,
                  entities: _post.entities,
                  maxLines: widget.isDetail ? null : 12,
                  onOpenUser: (userId) => context.push('/u/$userId'),
                  onOpenHashtag: (tag) => context.push(hashtagRoute(tag)),
                  onOpenLink: (url) => _copyExternal(url),
                ),
              ),
            ),
          ],
          if (_post.hasMedia) ...[
            const SizedBox(height: Space.x12),
            Padding(
              padding: const EdgeInsetsDirectional.only(end: Space.x8),
              child: PostMediaGrid(
                media: _post.media,
                heroTagPrefix: _heroPrefix,
                onTap: _openMedia,
              ),
            ),
            PostImageDescriptions(media: _post.media),
          ],
          if (_post.poll != null) ...[
            const SizedBox(height: Space.x12),
            Padding(
              padding: const EdgeInsetsDirectional.only(end: Space.x8),
              child: PollView(postId: _post.id, poll: _post.poll!),
            ),
          ],
          // A link card only when the post has no photos of its own: two images for one post crowd the feed,
          // and the link is still tappable in the body.
          if (_post.linkPreview != null && !_post.hasMedia) ...[
            const SizedBox(height: Space.x12),
            Padding(
              padding: const EdgeInsetsDirectional.only(end: Space.x8),
              child: LinkPreviewCard(
                preview: _post.linkPreview!,
                onOpen: _copyExternal,
              ),
            ),
          ],
          if (_post.originalPost != null) ...[
            const SizedBox(height: Space.x12),
            _QuotedPost(post: _post.originalPost!),
          ],
          if (_post.feeling != null || _post.placeName != null) ...[
            const SizedBox(height: Space.x8),
            PostContextLine(feeling: _post.feeling, place: _post.placeName),
          ],
          // Author only: a held post no moderator can review, because the author has blocked them all.
          if (_post.pendingApproval && _post.pendingReviewUnavailable) ...[
            const SizedBox(height: Space.x8),
            Padding(
              padding: const EdgeInsetsDirectional.only(end: Space.x8),
              child: Text(
                l10n.postReviewUnavailable,
                key: const Key('post-review-unavailable'),
                style: TextStyle(color: colors.warning, fontSize: 12),
              ),
            ),
          ],
          if (_post.reactionCount > 0)
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: TextButton(
                onPressed: _openReactions,
                style: TextButton.styleFrom(
                  minimumSize: const Size(48, 36),
                  padding: const EdgeInsetsDirectional.only(
                    start: 0,
                    end: Space.x8,
                  ),
                  foregroundColor: colors.textMuted,
                  textStyle: const TextStyle(fontSize: 12),
                ),
                child: Text(l10n.countReactions(_post.reactionCount)),
              ),
            )
          else
            const SizedBox(height: Space.x4),
          _actions(context, reacted, reactionKey),
          ListenableBuilder(
            listenable: _services.outbox,
            builder: (context, _) {
              final queue = _services.outbox;
              final review = queue.reviewedReactionFor('POST', _post.id);
              final pending = queue.pendingReactionFor('POST', _post.id);
              if (_reactionBusy) return const SizedBox.shrink();
              if (review != null) {
                return Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: TextButton(
                    onPressed: _toggleDefaultReaction,
                    child: Text(l10n.postReactionCheck),
                  ),
                );
              }
              if (pending != null) {
                return Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: Text(
                    l10n.postReactionPending,
                    style: TextStyle(color: colors.textMuted, fontSize: 12),
                  ),
                );
              }
              return const SizedBox.shrink();
            },
          ),
        ],
      ),
    );

    if (widget.isDetail) return card;

    return Semantics(
      button: true,
      label: l10n.postSemantics(_authorTitle),
      child: InkWell(onTap: _openComments, child: card),
    );
  }

  Widget _header(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        GestureDetector(
          onTap: _openAuthor,
          child: Avatar(label: _authorTitle, seed: _post.authorId),
        ),
        const SizedBox(width: Space.x12),
        Expanded(
          child: GestureDetector(
            onTap: _openAuthor,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                LayoutBuilder(
                  builder: (context, constraints) => Row(
                    children: [
                      Flexible(
                        child: Text(
                          _authorTitle,
                          style: const TextStyle(fontWeight: FontWeight.w600),
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      if (_post.authorPage?.verified ?? false) ...[
                        const SizedBox(width: Space.x4),
                        // Keep the verification label distinct from the name
                        // and timestamp for assistive technology.
                        Semantics(
                          label: l10n.postVerifiedPage,
                          child: Icon(
                            Icons.verified,
                            size: 14,
                            color: colors.accent,
                          ),
                        ),
                      ],
                      const SizedBox(width: Space.x6),
                      // Long localized relative dates and edited markers must
                      // not consume the entire byline at larger text scales.
                      // Retain full visible and accessible text by wrapping,
                      // and leave room for the author and verification badge.
                      ConstrainedBox(
                        constraints: BoxConstraints(
                          maxWidth: constraints.maxWidth * 0.55,
                        ),
                        child: Wrap(
                          spacing: Space.x4,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            Text(
                              relativeTimeOf(context, _post.createdAt),
                              style: TextStyle(
                                color: colors.textSubtle,
                                fontSize: 12,
                              ),
                            ),
                            if (_post.editedAt != null)
                              Text(
                                '· ${l10n.postEditedSuffix}',
                                style: TextStyle(
                                  color: colors.textSubtle,
                                  fontSize: 12,
                                ),
                              ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
                Text(
                  // The subtitle is null when the server withheld the identity, and the audience alone is
                  // then the whole line rather than a stray leading separator.
                  // An archived post is readable by its author alone, whatever its audience says.
                  [
                    _post.bylineSubtitle,
                    _post.isRemovedByCommunity
                        ? l10n.postRemovedByCommunityBadge
                        : _post.isArchived
                        ? l10n.postArchivedBadge
                        : audienceLabelOf(l10n, _post.audience),
                  ].whereType<String>().join(' · '),
                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                  overflow: TextOverflow.ellipsis,
                ),
              ],
            ),
          ),
        ),
        if (_post.isScheduled && _post.scheduledFor != null)
          Semantics(
            label: l10n.postScheduledFor(
              dateTimeOf(context, _post.scheduledFor!),
            ),
            excludeSemantics: true,
            child: Pill(
              label: l10n.postScheduledPill,
              icon: Icons.schedule,
              color: colors.accentText,
              background: colors.accentSubtle,
            ),
          ),
        if (_post.pendingApproval)
          Pill(
            label: l10n.postUnderReview,
            color: colors.warning,
            background: colors.warningSubtle,
          ),
        // Author only (V1078): the community's moderators removed it. The pill names the reason; the full
        // sentence is what assistive technology reads.
        if (_post.isRemovedByCommunity)
          Semantics(
            label: l10n.postRemovedByCommunity(
              communityRemovalReasonLabel(l10n, _post.communityRemovalReason!),
            ),
            excludeSemantics: true,
            child: Pill(
              key: const Key('post-removed-by-community'),
              label: communityRemovalReasonLabel(
                l10n,
                _post.communityRemovalReason!,
              ),
              icon: Icons.gavel_outlined,
              color: colors.warning,
              background: colors.warningSubtle,
            ),
          ),
        Builder(
          builder: (anchor) => IconButton(
            onPressed: _busy ? null : () => _openOverflow(anchor),
            iconSize: 18,
            visualDensity: VisualDensity.compact,
            tooltip: l10n.postMoreOptions,
            icon: Icon(Icons.more_horiz, color: colors.textMuted),
          ),
        ),
      ],
    );
  }

  Widget _actions(BuildContext context, bool reacted, String? reactionKey) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Row(
      children: [
        ActionButton(
          icon: reacted
              ? ReactionVisuals.icon(reactionKey!)
              : Icons.thumb_up_alt_outlined,
          label: compactCount(_post.reactionCount),
          active: reacted,
          activeColor: reacted
              ? ReactionVisuals.colour(context, reactionKey!)
              : null,
          onTap: _busy || _reactionBusy ? null : _toggleDefaultReaction,
          onLongPress: _busy || _reactionBusy ? null : _openReactionPicker,
          semanticLabel: reacted
              ? l10n.postYourReaction(ReactionVisuals.label(l10n, reactionKey!))
              : l10n.postReactHint,
        ),
        ActionButton(
          icon: Icons.mode_comment_outlined,
          label: compactCount(_post.commentCount),
          onTap: _openComments,
          semanticLabel: l10n.postCommentsTitle,
        ),
        Builder(
          builder: (anchor) => ActionButton(
            icon: Icons.repeat,
            label: compactCount(_post.shareCount),
            onTap: _busy ? null : () => _share(anchor),
            semanticLabel: l10n.actionShare,
          ),
        ),
        const Spacer(),
        ActionButton(
          icon: _post.viewerBookmarked ? Icons.bookmark : Icons.bookmark_border,
          label: '',
          active: _post.viewerBookmarked,
          onTap: _busy || _bookmarkBusy ? null : _bookmarkButton,
          semanticLabel: _bookmarkReview
              ? l10n.postBookmarkReviewSaved
              : _post.viewerBookmarked
              ? l10n.actionUnsaveItem
              : l10n.actionSaveItem,
        ),
        if (_post.hasPendingMedia)
          Padding(
            padding: const EdgeInsetsDirectional.only(end: Space.x8),
            child: Tooltip(
              message: l10n.postMediaProcessing,
              child: Icon(
                Icons.hourglass_top,
                size: 14,
                color: colors.textSubtle,
              ),
            ),
          ),
      ],
    );
  }

  Future<void> _copyExternal(String url) async {
    final l10n = L10n.of(context);
    // Deliberately copies rather than launching. Opening an arbitrary URL from user content needs
    // `url_launcher` plus a decision about what to do with non-http schemes; copying is useful today and
    // makes no promise the app cannot keep.
    await Clipboard.setData(ClipboardData(text: url));
    if (mounted) showMessage(context, l10n.postLinkCopied);
  }
}

/// Editing a post: `PATCH /posts/{id}` with whatever changed — text, feeling, place — popping with the
/// server's copy.
///
/// Not optimistic. An edit changes what other people read, and "saved" must mean the server accepted it
/// — within the edit window (a `410` past it, with the server's own message), under the length cap, past
/// the content checks. On refusal the sheet stays open with everything the person typed.
class EditPostSheet extends StatefulWidget {
  const EditPostSheet({super.key, required this.post});

  final Post post;

  @override
  State<EditPostSheet> createState() => _EditPostSheetState();
}

class _EditPostSheetState extends State<EditPostSheet> {
  late final TextEditingController _body = TextEditingController(
    text: widget.post.body,
  );
  late String? _feeling = widget.post.feeling;
  late String? _place = widget.post.placeName;
  bool _saving = false;
  String? _error;
  late final Services _services;
  late final String? _owner;
  late final int _epoch;
  final _retired = ValueNotifier(false);
  StreamSubscription<void>? _credentials;

  bool get _current =>
      mounted &&
      !_retired.value &&
      _owner != null &&
      _services.api.hasSession &&
      _services.session.isValidated &&
      _services.session.status == AuthStatus.signedIn &&
      _services.session.profileCacheOwner == _owner &&
      _services.api.credentialEpoch == _epoch &&
      widget.post.isOwn &&
      (widget.post.authorPage == null
          ? widget.post.authorId == _owner
          : widget.post.authorId.isEmpty &&
                widget.post.authorPage!.pageId.isNotEmpty);

  void _scopeChanged() {
    if (!mounted || _retired.value || _current) return;
    _retired.value = true;
    _body.clear();
    setState(() {
      _feeling = null;
      _place = null;
      _saving = false;
      _error = null;
    });
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _epoch = _services.api.credentialEpoch;
    _services.session.addListener(_scopeChanged);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
    if (!_current) _scopeChanged();
  }

  @override
  void dispose() {
    _services.session.removeListener(_scopeChanged);
    _credentials?.cancel();
    _retired.dispose();
    _body.dispose();
    super.dispose();
  }

  Future<void> _chooseFeeling() async {
    if (!_current) return;
    final choice = await showFeelingPicker(
      context,
      current: _feeling,
      retired: _retired,
    );
    if (choice != null && _current) setState(() => _feeling = choice.key);
  }

  Future<void> _choosePlace() async {
    if (!_current) return;
    final name = await showPlaceDialog(
      context,
      current: _place,
      retired: _retired,
    );
    if (name != null && _current) {
      setState(() => _place = name.isEmpty ? null : name);
    }
  }

  Future<void> _save() async {
    if (!_current || _saving) return;
    final l10n = L10n.of(context);
    final post = widget.post;
    final text = _body.text.trim();
    final bodyChanged = text != post.body.trim();
    final feelingChanged = _feeling != post.feeling;
    final placeChanged = _place != post.placeName;
    if (!bodyChanged && !feelingChanged && !placeChanged) {
      Navigator.of(context).pop();
      return;
    }
    // The server refuses a blank body on edit, so text can be changed but not emptied.
    if (bodyChanged && text.isEmpty) {
      setState(() => _error = l10n.postEditEmpty);
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final updated = await NexoraScope.of(context).posts.edit(
        post.id,
        body: bodyChanged ? text : null,
        feeling: feelingChanged ? _feeling : null,
        clearFeeling: feelingChanged && _feeling == null,
        location: placeChanged && _place != null
            ? PostLocation(name: _place)
            : null,
        clearLocation: placeChanged && _place == null,
      );
      if (!mounted || !_current) return;
      if (updated.id != post.id ||
          updated.authorId != post.authorId ||
          !updated.isOwn ||
          updated.authorPage?.pageId != post.authorPage?.pageId) {
        throw StateError("Unconfirmed edit");
      }
      Navigator.of(context).pop(updated);
    } catch (error) {
      if (!mounted || !_current) return;
      setState(() {
        _saving = false;
        _error = describeError(error);
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    if (!_current) {
      return SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(Space.x16),
          child: Text(l10n.deleteAccountScreenSessionChanged),
        ),
      );
    }
    final colors = context.colors;
    final max = NexoraScope.of(context).config.config.postBodyMaxChars;
    final feeling = _feeling;
    final place = _place;
    return Padding(
      padding: EdgeInsetsDirectional.only(
        start: Space.x16,
        end: Space.x16,
        top: Space.x16,
        bottom: MediaQuery.of(context).viewInsets.bottom + Space.x16,
      ),
      child: SafeArea(
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Semantics(
                header: true,
                child: Text(
                  l10n.postEditTitle,
                  style: Theme.of(context).textTheme.titleLarge,
                ),
              ),
              const SizedBox(height: Space.x8),
              Text(
                l10n.postEditNote,
                style: TextStyle(color: colors.textMuted, fontSize: 13),
              ),
              const SizedBox(height: Space.x12),
              TextField(
                key: const Key('edit-post-body'),
                controller: _body,
                enabled: !_saving,
                autofocus: true,
                minLines: 3,
                maxLines: 10,
                maxLength: max > 0 ? max : null,
                textCapitalization: TextCapitalization.sentences,
              ),
              Wrap(
                spacing: Space.x8,
                runSpacing: Space.x4,
                children: [
                  if (feeling != null)
                    ExtraChip(
                      key: const Key('edit-feeling-chip'),
                      leading: Text(feelingEmoji[feeling] ?? ''),
                      label: l10n.postFeelingLine(feelingLabel(l10n, feeling)),
                      onTap: _saving ? null : _chooseFeeling,
                      onRemove: _saving
                          ? null
                          : () => setState(() => _feeling = null),
                      removeLabel: l10n.composerFeelingRemove,
                    )
                  else
                    ActionChip(
                      key: const Key('edit-feeling'),
                      avatar: const Icon(Icons.mood_outlined, size: 18),
                      label: Text(l10n.composerFeelingAdd),
                      onPressed: _saving ? null : _chooseFeeling,
                      materialTapTargetSize: MaterialTapTargetSize.padded,
                    ),
                  if (place != null)
                    ExtraChip(
                      key: const Key('edit-place-chip'),
                      leading: const Icon(Icons.place_outlined, size: 18),
                      label: place,
                      onTap: _saving ? null : _choosePlace,
                      onRemove: _saving
                          ? null
                          : () => setState(() => _place = null),
                      removeLabel: l10n.composerLocationRemove,
                    )
                  else
                    ActionChip(
                      key: const Key('edit-place'),
                      avatar: const Icon(
                        Icons.add_location_alt_outlined,
                        size: 18,
                      ),
                      label: Text(l10n.composerLocationAdd),
                      onPressed: _saving ? null : _choosePlace,
                      materialTapTargetSize: MaterialTapTargetSize.padded,
                    ),
                ],
              ),
              const SizedBox(height: Space.x8),
              if (_error != null)
                Padding(
                  padding: const EdgeInsetsDirectional.only(bottom: Space.x8),
                  child: Semantics(
                    liveRegion: true,
                    child: Text(
                      _error!,
                      style: TextStyle(color: colors.danger),
                    ),
                  ),
                ),
              FilledButton(
                onPressed: _saving ? null : _save,
                style: FilledButton.styleFrom(
                  minimumSize: const Size.fromHeight(48),
                ),
                child: _saving
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : Text(l10n.actionSave),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// The quoted post inside a quote repost. Not interactive: its own actions belong to its own card, and
/// nesting a full action bar inside a card produces two reaction buttons a tap apart.
class _QuotedPost extends StatelessWidget {
  const _QuotedPost({required this.post});

  final Post post;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final title = post.bylineTitle;

    return GestureDetector(
      onTap: () => context.push('/p/${post.id}'),
      child: Container(
        margin: const EdgeInsetsDirectional.only(end: Space.x8),
        padding: const EdgeInsets.all(Space.x12),
        decoration: BoxDecoration(
          border: Border.all(color: colors.border),
          borderRadius: BorderRadius.circular(Radii.lg),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Avatar(label: title, seed: post.bylineSeed, size: 20),
                const SizedBox(width: Space.x8),
                Flexible(
                  child: Text(
                    title,
                    style: const TextStyle(
                      fontWeight: FontWeight.w600,
                      fontSize: 13,
                    ),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                const SizedBox(width: Space.x6),
                Text(
                  relativeTimeOf(context, post.createdAt),
                  style: TextStyle(color: colors.textSubtle, fontSize: 11),
                ),
              ],
            ),
            if (post.body.isNotEmpty) ...[
              const SizedBox(height: Space.x8),
              Text(
                post.body,
                maxLines: 4,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontSize: 14, height: 1.4),
              ),
            ],
            if (post.hasMedia) ...[
              const SizedBox(height: Space.x8),
              Row(
                children: [
                  Icon(
                    Icons.image_outlined,
                    size: 13,
                    color: colors.textSubtle,
                  ),
                  const SizedBox(width: Space.x4),
                  Text(
                    l10n.postPhotoCount(post.media.length),
                    style: TextStyle(color: colors.textSubtle, fontSize: 12),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }
}
