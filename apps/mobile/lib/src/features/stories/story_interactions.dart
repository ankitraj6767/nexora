import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/story.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/reaction_bar.dart';
import '../../widgets/states.dart';
import '../../widgets/step_up.dart';

/// What the viewer draws over a frame and under it: stickers (mentions, poll) and, for somebody else's
/// story, the reaction button and the reply field.
///
/// Everything here acts through the server and trusts its answer. A mention's handle is the one the server
/// resolved, never client text; a poll's tally is shown only when the server sent it (the author, or somebody
/// who has voted); and a reply is a direct message, so who-can-message, blocks and message requests all apply
/// server-side and a refusal is shown as the server worded it.

/// The stickers on one frame, laid out at their fractional positions.
class StoryStickerLayer extends StatelessWidget {
  const StoryStickerLayer({super.key, required this.story, required this.onChanged, required this.isCurrent});

  final Story story;
  final bool Function() isCurrent;

  /// Called after a vote replaced a poll's tally, so the viewer rebuilds.
  final VoidCallback onChanged;

  @override
  Widget build(BuildContext context) {
    return Stack(
      fit: StackFit.expand,
      children: [
        for (final sticker in story.stickers)
          Align(
            alignment: Alignment(sticker.positionX * 2 - 1, sticker.positionY * 2 - 1),
            child: switch (sticker.kind) {
              'MENTION' => _MentionSticker(sticker: sticker, isCurrent: isCurrent),
              'POLL' => _PollSticker(story: story, sticker: sticker, onChanged: onChanged, isCurrent: isCurrent),
              _ => _LabelSticker(text: sticker.label),
            },
          ),
      ],
    );
  }
}

class _LabelSticker extends StatelessWidget {
  const _LabelSticker({required this.text});

  final String? text;

  @override
  Widget build(BuildContext context) {
    final value = text;
    if (value == null || value.isEmpty) return const SizedBox.shrink();
    return _Chip(child: Text(value, style: _chipText));
  }
}

class _MentionSticker extends StatelessWidget {
  const _MentionSticker({required this.sticker, required this.isCurrent});

  final StorySticker sticker;
  final bool Function() isCurrent;

  @override
  Widget build(BuildContext context) {
    final handle = sticker.handle;
    // No resolved handle means the account is gone or hidden from this viewer: draw nothing rather than a
    // bare "@" that links nowhere.
    if (handle == null || handle.isEmpty) return const SizedBox.shrink();
    return Semantics(
      button: true,
      label: L10n.of(context).storyMentionOpen(handle),
      excludeSemantics: true,
      child: InkWell(
        onTap: () { if (isCurrent()) context.push('/u/${Uri.encodeComponent(handle)}'); },
        borderRadius: BorderRadius.circular(Radii.sm),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: kTapTarget),
          child: Center(
            widthFactor: 1,
            child: _Chip(
              child: Text('@$handle', textDirection: TextDirection.ltr, style: _chipText),
            ),
          ),
        ),
      ),
    );
  }
}

class _PollSticker extends StatefulWidget {
  const _PollSticker({required this.story, required this.sticker, required this.onChanged, required this.isCurrent});

  final Story story;
  final StorySticker sticker;
  final VoidCallback onChanged;
  final bool Function() isCurrent;

  @override
  State<_PollSticker> createState() => _PollStickerState();
}

class _PollStickerState extends State<_PollSticker> {
  bool _voting = false;

  Future<void> _vote(int index) async {
    final stickerId = widget.sticker.id;
    if (_voting || stickerId == null || !widget.isCurrent()) return;
    final l10n = L10n.of(context);
    setState(() => _voting = true);
    try {
      final results = await NexoraScope.of(context).stories.votePoll(widget.story.id, stickerId, index);
      if (!mounted || !widget.isCurrent()) return;
      widget.story.stickers = [
        for (final sticker in widget.story.stickers) sticker.id == stickerId ? sticker.withPoll(results) : sticker,
      ];
      widget.onChanged();
    } catch (error) {
      if (!mounted || !widget.isCurrent()) return;
      final closed = error is ApiException && error.code == 'STORY_EXPIRED';
      showMessage(context, closed ? l10n.storyPollClosed : describeError(error), isError: true);
    } finally {
      if (mounted && widget.isCurrent()) setState(() => _voting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final sticker = widget.sticker;
    final poll = sticker.poll;
    final options = poll?.options.isNotEmpty == true ? poll!.options : sticker.options;
    final showsResults = poll?.showsResults ?? false;
    final canVote = (poll?.canVote ?? false) && !showsResults && sticker.id != null;

    return ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 300),
      child: Container(
        padding: const EdgeInsets.all(Space.x12),
        decoration: BoxDecoration(
          color: Colors.black.withValues(alpha: 0.62),
          borderRadius: BorderRadius.circular(Radii.lg),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              sticker.question ?? '',
              textAlign: TextAlign.center,
              style: const TextStyle(color: Colors.white, fontSize: 16, fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: Space.x8),
            for (var i = 0; i < options.length; i++)
              Padding(
                padding: const EdgeInsets.only(top: Space.x6),
                child: showsResults
                    ? _ResultRow(option: options[i], percent: poll!.percentFor(i), mine: poll.viewerVote == i)
                    : Semantics(
                        button: true,
                        enabled: canVote && !_voting,
                        label: l10n.storyPollVoteFor(options[i]),
                        excludeSemantics: true,
                        child: OutlinedButton(
                          onPressed: canVote && !_voting ? () => _vote(i) : null,
                          style: OutlinedButton.styleFrom(
                            foregroundColor: Colors.white,
                            disabledForegroundColor: Colors.white60,
                            side: const BorderSide(color: Colors.white54),
                            minimumSize: const Size.fromHeight(kTapTarget),
                          ),
                          child: Text(options[i], maxLines: 1, overflow: TextOverflow.ellipsis),
                        ),
                      ),
              ),
            if (showsResults && poll?.totalVotes != null)
              Padding(
                padding: const EdgeInsets.only(top: Space.x8),
                child: Text(
                  l10n.storyPollVotes(poll!.totalVotes!),
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: Colors.white70, fontSize: 12),
                ),
              )
            else if (!canVote)
              Padding(
                padding: const EdgeInsets.only(top: Space.x8),
                child: Text(
                  l10n.storyPollClosed,
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: Colors.white70, fontSize: 12),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _ResultRow extends StatelessWidget {
  const _ResultRow({required this.option, required this.percent, required this.mine});

  final String option;
  final int percent;
  final bool mine;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Semantics(
      label: [l10n.storyPollOptionResult(option, percent), if (mine) l10n.storyPollYourVote].join(', '),
      excludeSemantics: true,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(Radii.md),
        child: Stack(
          children: [
            Positioned.fill(
              child: FractionallySizedBox(
                alignment: AlignmentDirectional.centerStart,
                widthFactor: (percent / 100).clamp(0.0, 1.0),
                child: ColoredBox(color: mine ? colors.accent : Colors.white24),
              ),
            ),
            Container(
              constraints: const BoxConstraints(minHeight: kTapTarget),
              padding: const EdgeInsets.symmetric(horizontal: Space.x12),
              decoration: BoxDecoration(
                border: Border.all(color: Colors.white38),
                borderRadius: BorderRadius.circular(Radii.md),
              ),
              child: Row(
                children: [
                  if (mine) ...[
                    const Icon(Icons.check_circle, size: 16, color: Colors.white),
                    const SizedBox(width: Space.x6),
                  ],
                  Expanded(
                    child: Text(
                      option,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600),
                    ),
                  ),
                  Text('$percent%', style: const TextStyle(color: Colors.white)),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Chip extends StatelessWidget {
  const _Chip({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x6),
    decoration: BoxDecoration(color: Colors.black54, borderRadius: BorderRadius.circular(Radii.sm)),
    child: child,
  );
}

const _chipText = TextStyle(color: Colors.white, fontSize: 14, fontWeight: FontWeight.w600);

/// The reaction button and reply field under somebody else's story.
///
/// [onFocusChanged] lets the viewer pause the frame clock while the reader is typing — a story that moved on
/// mid-sentence would take the half-written reply with it.
class StoryReplyBar extends StatefulWidget {
  const StoryReplyBar({super.key, required this.story, required this.onFocusChanged, required this.isCurrent});

  final Story story;
  final ValueChanged<bool> onFocusChanged;
  final bool Function() isCurrent;

  @override
  State<StoryReplyBar> createState() => _StoryReplyBarState();
}

class _StoryReplyBarState extends State<StoryReplyBar> {
  final _text = TextEditingController();
  final _focus = FocusNode();
  bool _sending = false;
  bool _reacting = false;
  bool _loadingReview = true;
  bool _reviewOnly = false;
  int _reviewGeneration = 0;

  @override
  void initState() {
    super.initState();
    _focus.addListener(() { if (widget.isCurrent()) widget.onFocusChanged(_focus.hasFocus || _reviewOnly); });
    _loadReview();
  }

  @override
  void didUpdateWidget(StoryReplyBar oldWidget) {
    super.didUpdateWidget(oldWidget);
    // A different frame is a different reply: never carry a draft across stories.
    if (oldWidget.story.id != widget.story.id) {
      _text.clear();
      _sending = false;
      _reacting = false;
      _reviewOnly = false;
      _loadingReview = true;
      _loadReview();
    }
  }

  @override
  void dispose() {
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  Future<void> _loadReview() async {
    final story = widget.story;
    final generation = ++_reviewGeneration;
    final service = NexoraScope.of(context).stories;
    bool current() => mounted && widget.isCurrent() && identical(widget.story, story) &&
        generation == _reviewGeneration;
    try {
      final review = await service.pendingReply(story.id);
      if (!current()) return;
      final wasReview = _reviewOnly;
      setState(() {
        _loadingReview = false;
        if (review == null && _reviewOnly) _text.clear();
        _reviewOnly = review != null;
        if (review != null) _text.text = review.body;
      });
      if (_reviewOnly || wasReview) widget.onFocusChanged(_reviewOnly || _focus.hasFocus);
    } catch (_) {
      if (!current()) return;
      setState(() { _loadingReview = false; _reviewOnly = true; });
      widget.onFocusChanged(true);
    }
  }

  Future<void> _reviewMessages() async {
    if (!widget.isCurrent()) return;
    widget.onFocusChanged(true);
    await context.push('/messages');
    if (mounted && widget.isCurrent()) await _loadReview();
  }

  Future<void> _react() async {
    if (_reacting || !widget.isCurrent()) return;
    final services = NexoraScope.of(context);
    final scope = SensitiveActionScope(services);
    final story = widget.story;
    final l10n = L10n.of(context);
    bool storyCurrent() => mounted && widget.isCurrent() && identical(widget.story, story);
    bool current() => storyCurrent() && scope.current;
    if (!current()) return;
    widget.onFocusChanged(true);
    setState(() => _reacting = true);
    final previous = story.viewerReaction;
    final previousCount = story.reactionCount;
    var changed = false;
    try {
      final types = await services.reactions.types();
      if (!mounted || !current()) return;
      final picked = await showReactionPicker(context, types: types, current: story.viewerReaction,
        wrap: (child) => ScopedSensitiveContent(
          scope: scope,
          retired: SafeArea(child: Padding(padding: const EdgeInsets.all(Space.x24),
              child: Text(l10n.storyUnavailableBody))),
          child: child,
        ));
      if (!current() || picked == null) return;
      final next = picked.isEmpty ? null : picked;
      if (next == previous) return;
      setState(() {
        changed = true;
        story.viewerReaction = next;
        story.reactionCount = previousCount + (previous == null ? 1 : 0) - (next == null ? 1 : 0);
      });
      if (next == null) {
        await services.stories.unreact(story.id);
      } else {
        await services.stories.react(story.id, next);
        if (current()) services.analytics.record('story_reacted', properties: {'storyId': story.id, 'reactionType': next});
      }
    } catch (error) {
      if (!current()) return;
      if (changed) {
        setState(() {
          story.viewerReaction = previous;
          story.reactionCount = previousCount;
        });
      }
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (storyCurrent()) {
        widget.onFocusChanged(false);
        setState(() => _reacting = false);
      }
    }
  }

  Future<void> _send() async {
    final body = _text.text.trim();
    if (body.isEmpty || _sending || _loadingReview || _reviewOnly || !widget.isCurrent()) return;
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    final scope = SensitiveActionScope(services);
    final story = widget.story;
    bool storyCurrent() => mounted && widget.isCurrent() && identical(widget.story, story);
    bool current() => storyCurrent() && scope.current;
    if (!current()) return;
    setState(() => _sending = true);
    try {
      final reply = await services.stories.reply(story.id, body, owner: scope.actor!);
      if (!mounted || !current()) return;
      _text.clear();
      _focus.unfocus();
      services.analytics.record('story_replied', properties: {'storyId': story.id});
      final messenger = ScaffoldMessenger.of(context);
      messenger.hideCurrentSnackBar();
      messenger.showSnackBar(
        SnackBar(
          content: Text(l10n.storyReplySent),
          action: reply.conversationId.isEmpty
              ? null
              : SnackBarAction(
                  label: l10n.storyReplyViewChat,
                  onPressed: () { if (current()) context.push('/messages/${Uri.encodeComponent(reply.conversationId)}'); },
                ),
        ),
      );
    } catch (error) {
      if (current() && mounted) {
        final ambiguous = error is! ApiException || error.status == 0 || error.status == 409 ||
            error.status >= 500 || (error.status >= 200 && error.status < 300);
        if (ambiguous) {
          setState(() => _reviewOnly = true);
          widget.onFocusChanged(true);
        }
        showMessage(context, ambiguous ? l10n.storyReplyUnconfirmed : describeError(error), isError: true);
      }
    } finally {
      if (storyCurrent()) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final reaction = widget.story.viewerReaction;
    if (_reviewOnly) {
      return Column(mainAxisSize: MainAxisSize.min, children: [
        SelectableText(_text.text, style: const TextStyle(color: Colors.white)),
        Text(l10n.storyReplyUnconfirmed, style: const TextStyle(color: Colors.white70)),
        TextButton(onPressed: _reviewMessages, child: Text(l10n.storyReplyReviewMessages)),
      ]);
    }
    return Row(
      children: [
        Expanded(
          child: TextField(
            controller: _text,
            focusNode: _focus,
            enabled: !_sending && !_loadingReview,
            // StoryReplyService.REPLY_MAX.
            maxLength: 1000,
            minLines: 1,
            maxLines: 3,
            textInputAction: TextInputAction.send,
            onSubmitted: (_) => _send(),
            onChanged: (_) => setState(() {}),
            style: const TextStyle(color: Colors.white),
            decoration: InputDecoration(
              hintText: l10n.storyReplyHint(widget.story.authorTitle),
              hintStyle: const TextStyle(color: Colors.white70),
              counterText: '',
              filled: true,
              fillColor: Colors.white12,
              contentPadding: const EdgeInsets.symmetric(horizontal: Space.x16, vertical: Space.x12),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(Radii.full),
                borderSide: const BorderSide(color: Colors.white38),
              ),
              enabledBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(Radii.full),
                borderSide: const BorderSide(color: Colors.white38),
              ),
              focusedBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(Radii.full),
                borderSide: const BorderSide(color: Colors.white),
              ),
            ),
          ),
        ),
        const SizedBox(width: Space.x4),
        if (_text.text.trim().isNotEmpty)
          IconButton(
            onPressed: _sending || _loadingReview ? null : _send,
            tooltip: l10n.actionSend,
            icon: _sending
                ? const SizedBox(
                    width: 20,
                    height: 20,
                    child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                  )
                : const Icon(Icons.send_rounded, color: Colors.white),
          )
        else
          IconButton(
            onPressed: _reacting ? null : _react,
            tooltip: reaction == null ? l10n.storyReactLabel : ReactionVisuals.label(l10n, reaction),
            icon: Icon(
              reaction == null ? Icons.favorite_border_rounded : ReactionVisuals.icon(reaction),
              color: reaction == null ? Colors.white : ReactionVisuals.colour(context, reaction),
            ),
          ),
      ],
    );
  }
}
