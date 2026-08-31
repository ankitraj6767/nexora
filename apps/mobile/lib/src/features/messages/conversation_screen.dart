import 'dart:async';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/realtime_client.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/conversation.dart';
import '../../models/message.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../moderation/report_sheet.dart';

/// One conversation, live.
///
/// The division of labour between HTTP and the socket is the important design here, and it is one path
/// rather than two implementations:
///
///  - **History, membership and receipts are read over HTTP.** That is the source of truth.
///  - **The socket delivers what changed** — a new message, a typing signal, a read receipt.
///  - **Sending prefers the socket** and falls back to HTTP, with the *same* `clientId` either way, so a
///    retry after a timeout cannot post twice and the confirmation can be matched to the optimistic
///    bubble that produced it.
///
/// What this screen does **not** claim: end-to-end encryption. Messages are encrypted in transit and the
/// server can read them. That is stated in the conversation's own details rather than implied by a
/// padlock nobody earned.
class ConversationScreen extends StatefulWidget {
  const ConversationScreen({super.key, required this.conversationId});

  final String conversationId;

  @override
  State<ConversationScreen> createState() => _ConversationScreenState();
}

class _ConversationScreenState extends State<ConversationScreen> {
  final _composer = TextEditingController();
  final _scrollController = ScrollController();
  final _random = Random();

  Conversation? _conversation;
  List<Message> _messages = [];
  Object? _error;
  bool _loading = true;
  bool _loadingOlder = false;
  Message? _replyingTo;

  /// User ids currently typing, excluding the viewer.
  final Set<String> _typing = <String>{};
  Timer? _typingClear;
  Timer? _typingThrottle;

  StreamSubscription<RealtimeFrame>? _frames;

  String get _channel => RealtimeClient.conversationChannel(widget.conversationId);

  String? get _viewerId => NexoraScope.of(context).session.me?.userId;

  @override
  void initState() {
    super.initState();
    final services = NexoraScope.of(context);
    services.realtime.subscribe(_channel);
    _frames = services.realtime.frames.listen(_onFrame);
    _load();
  }

  @override
  void dispose() {
    _frames?.cancel();
    _typingClear?.cancel();
    _typingThrottle?.cancel();
    // Unsubscribing on the way out keeps the connection's subscription budget for the conversations the
    // user is actually looking at.
    NexoraScope.of(context).realtime.unsubscribe(_channel);
    _composer.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  // ------------------------------------------------------------------ loading

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    final services = NexoraScope.of(context);
    try {
      final conversation = await services.messages.byId(widget.conversationId);
      final history = await services.messages.history(widget.conversationId);
      if (!mounted) return;
      setState(() {
        _conversation = conversation;
        _messages = history;
        _loading = false;
      });
      _markRead();
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _loadOlder() async {
    if (_loadingOlder || _messages.isEmpty) return;
    setState(() => _loadingOlder = true);
    try {
      final older = await NexoraScope.of(context)
          .messages
          .history(widget.conversationId, before: _messages.first.sentAt);
      if (!mounted) return;
      setState(() {
        _messages = [...older, ..._messages];
        _loadingOlder = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _loadingOlder = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  void _markRead() {
    if (_messages.isEmpty) return;
    final last = _messages.last;
    if (last.isOptimistic) return;
    final services = NexoraScope.of(context);
    // Both paths: the socket tells other participants immediately, and HTTP is what actually clears the
    // badge. Whether anything is announced depends on the viewer's read-receipt setting, which the server
    // owns — so the client never renders "seen" from its own call.
    services.realtime.sendRead(conversationId: widget.conversationId, messageId: last.id);
    services.messages.markRead(widget.conversationId, throughMessageId: last.id).ignore();
  }

  // ---------------------------------------------------------------- realtime

  void _onFrame(RealtimeFrame frame) {
    if (frame.channel != _channel && frame.type != 'ERROR') return;

    switch (frame.type) {
      case 'MSG':
        final data = frame.data;
        if (data == null) return;
        final incoming = Message.fromJson(data);
        setState(() {
          // Match by clientId first: this may be the confirmation of a bubble already on screen, and
          // appending it would render the message twice.
          final index = incoming.clientId == null
              ? -1
              : _messages.indexWhere((m) => m.clientId == incoming.clientId);
          if (index >= 0) {
            _messages[index] = incoming;
          } else if (!_messages.any((m) => m.id == incoming.id)) {
            _messages.add(incoming);
          }
        });
        _scrollToBottom();
        if (incoming.senderId != _viewerId) _markRead();

      case 'TYPING':
        final userId = frame.data?['userId'] as String?;
        if (userId == null || userId == _viewerId) return;
        setState(() => _typing.add(userId));
        // Typing has no "stopped" frame, so it expires locally. Without this the indicator sticks for
        // ever once somebody starts typing and closes the app.
        _typingClear?.cancel();
        _typingClear = Timer(const Duration(seconds: 5), () {
          if (mounted) setState(() => _typing.clear());
        });

      case 'RECEIPT':
        final messageId = frame.data?['messageId'] as String?;
        final userId = frame.data?['userId'] as String?;
        if (messageId == null || userId == null) return;
        setState(() {
          final index = _messages.indexWhere((m) => m.id == messageId);
          if (index >= 0 && !_messages[index].readBy.contains(userId)) {
            final existing = _messages[index];
            _messages[index] = Message(
              id: existing.id,
              conversationId: existing.conversationId,
              senderId: existing.senderId,
              senderHandle: existing.senderHandle,
              senderDisplayName: existing.senderDisplayName,
              body: existing.body,
              sentAt: existing.sentAt,
              kind: existing.kind,
              clientId: existing.clientId,
              replyToMessageId: existing.replyToMessageId,
              replyPreview: existing.replyPreview,
              media: existing.media,
              readBy: [...existing.readBy, userId],
              reactionCount: existing.reactionCount,
              ownReaction: existing.ownReaction,
              deletedForEveryone: existing.deletedForEveryone,
              editedFlag: existing.editedFlag,
              pendingReview: existing.pendingReview,
            );
          }
        });

      case 'ERROR':
        final message = frame.message;
        if (message != null && mounted) showMessage(context, message, isError: true);
    }
  }

  void _scrollToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scrollController.hasClients) return;
      _scrollController.animateTo(
        _scrollController.position.maxScrollExtent,
        duration: const Duration(milliseconds: 200),
        curve: Curves.easeOut,
      );
    });
  }

  // ----------------------------------------------------------------- sending

  void _onComposerChanged(String value) {
    if (value.isEmpty) return;
    // Throttled hard: a typing frame per keystroke would blow the connection's frame budget and get the
    // socket closed with 4429.
    if (_typingThrottle?.isActive ?? false) return;
    _typingThrottle = Timer(const Duration(seconds: 3), () {});
    NexoraScope.of(context).realtime.sendTyping(widget.conversationId);
  }

  Future<void> _send() async {
    final body = _composer.text.trim();
    if (body.isEmpty) return;

    final services = NexoraScope.of(context);
    final viewerId = _viewerId;
    if (viewerId == null) return;

    // One idempotency handle for both transports and for any retry.
    final clientId = 'm${DateTime.now().microsecondsSinceEpoch}-${_random.nextInt(1 << 32)}';
    final optimistic = Message.optimistic(
      clientId: clientId,
      conversationId: widget.conversationId,
      senderId: viewerId,
      body: body,
      replyToMessageId: _replyingTo?.id,
    );

    setState(() {
      _messages.add(optimistic);
      _composer.clear();
      _replyingTo = null;
    });
    _scrollToBottom();

    if (services.realtime.isReady && optimistic.replyToMessageId == null) {
      // The frame grammar carries no reply or media field, so anything with either goes over HTTP. That
      // is a protocol limit, documented server-side, not an oversight here.
      services.realtime.sendMessage(
        conversationId: widget.conversationId,
        body: body,
        clientId: clientId,
      );
      // The gateway echoes a MSG frame back, which replaces the optimistic bubble in `_onFrame`.
      return;
    }

    try {
      final sent = await services.messages.send(
        widget.conversationId,
        body: body,
        clientId: clientId,
        replyToMessageId: optimistic.replyToMessageId,
      );
      if (!mounted) return;
      setState(() {
        final index = _messages.indexWhere((m) => m.clientId == clientId);
        if (index >= 0) _messages[index] = sent;
      });
      services.analytics.record('message_sent', properties: {'conversationId': widget.conversationId});
    } catch (error) {
      if (!mounted) return;
      setState(() {
        final index = _messages.indexWhere((m) => m.clientId == clientId);
        if (index >= 0) {
          _messages[index]
            ..status = MessageStatus.failed
            ..failureMessage = describeError(error);
        }
      });
    }
  }

  Future<void> _retry(Message message) async {
    setState(() {
      message
        ..status = MessageStatus.sending
        ..failureMessage = null;
    });
    final services = NexoraScope.of(context);
    try {
      final sent = await services.messages.send(
        widget.conversationId,
        body: message.body,
        // The same clientId, which is what makes the retry safe: if the first attempt actually landed,
        // the server returns that message rather than creating a second one.
        clientId: message.clientId!,
        replyToMessageId: message.replyToMessageId,
      );
      if (!mounted) return;
      setState(() {
        final index = _messages.indexWhere((m) => m.clientId == message.clientId);
        if (index >= 0) _messages[index] = sent;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        message
          ..status = MessageStatus.failed
          ..failureMessage = describeError(error);
      });
    }
  }

  // ------------------------------------------------------------ message menu

  Future<void> _openMessageMenu(Message message) async {
    if (message.isOptimistic) return;
    final services = NexoraScope.of(context);
    final l10n = L10n.of(context);
    final isOwn = message.senderId == _viewerId;

    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.reply),
              title: Text(l10n.actionReply),
              onTap: () => Navigator.of(context).pop('reply'),
            ),
            if (isOwn)
              ListTile(
                leading: const Icon(Icons.undo),
                title: Text(l10n.messagesUnsend),
                subtitle: const Text('Removes it for everyone.'),
                onTap: () => Navigator.of(context).pop('unsend'),
              ),
            ListTile(
              leading: const Icon(Icons.visibility_off_outlined),
              title: Text(l10n.messagesDeleteForMe),
              subtitle: const Text('They keep their copy.'),
              onTap: () => Navigator.of(context).pop('hide'),
            ),
            if (!isOwn)
              ListTile(
                leading: const Icon(Icons.flag_outlined),
                title: Text(l10n.actionReport),
                onTap: () => Navigator.of(context).pop('report'),
              ),
          ],
        ),
      ),
    );
    if (action == null || !mounted) return;

    try {
      switch (action) {
        case 'reply':
          setState(() => _replyingTo = message);
        case 'unsend':
          final ok = await confirmDestructive(
            context,
            title: 'Unsend this message?',
            message: 'It will be removed for everyone in this conversation.',
            confirmLabel: l10n.messagesUnsend,
          );
          if (!ok) return;
          await services.messages.unsend(widget.conversationId, message.id);
          await _load();
        case 'hide':
          await services.messages.deleteForMe(widget.conversationId, message.id);
          if (mounted) setState(() => _messages.removeWhere((m) => m.id == message.id));
        case 'report':
          await showReportSheet(
            context,
            targetType: 'MESSAGE',
            targetId: message.id,
            subjectName: message.senderTitle,
            sourceSurface: 'CONVERSATION',
          );
      }
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final conversation = _conversation;
    final viewerId = _viewerId;
    final title = conversation?.displayTitle(viewerId: viewerId) ?? l10n.navMessages;

    return Scaffold(
      appBar: AppBar(
        title: GestureDetector(
          onTap: conversation == null
              ? null
              : () {
                  if (conversation.isGroup) {
                    context.push('/messages/${widget.conversationId}/details');
                  } else {
                    final other = conversation.counterpart(viewerId: viewerId ?? '');
                    if (other != null) context.push('/u/${other.handle ?? other.userId}');
                  }
                },
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(title, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
              if (_typing.isNotEmpty)
                Text(
                  l10n.messagesTyping,
                  style: TextStyle(fontSize: 11, color: context.colors.accent),
                ),
            ],
          ),
        ),
        actions: [
          if (conversation != null)
            IconButton(
              onPressed: () => context.push('/messages/${widget.conversationId}/details'),
              icon: const Icon(Icons.info_outline),
              tooltip: l10n.messagesGroupDetails,
            ),
        ],
      ),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : Column(
                  children: [
                    if (conversation?.isRequest == true)
                      NoticeBanner(
                        message: l10n.messagesRequestExplainer,
                        icon: Icons.mark_email_unread_outlined,
                        tone: NoticeTone.warning,
                      ),
                    Expanded(
                      child: _messages.isEmpty
                          ? EmptyStateView(
                              title: 'No messages yet',
                              message: 'Say hello.',
                              icon: Icons.chat_bubble_outline,
                            )
                          : ListView.builder(
                              controller: _scrollController,
                              padding: const EdgeInsets.symmetric(vertical: Space.x12),
                              itemCount: _messages.length + 1,
                              itemBuilder: (context, index) {
                                if (index == 0) {
                                  // History is bounded below by the viewer's own join time, so "load
                                  // older" genuinely runs out — it is not an infinite scroll upward.
                                  return Center(
                                    child: Padding(
                                      padding: const EdgeInsets.only(bottom: Space.x8),
                                      child: _loadingOlder
                                          ? const SizedBox(
                                              width: 16,
                                              height: 16,
                                              child: CircularProgressIndicator(strokeWidth: 2),
                                            )
                                          : TextButton(
                                              onPressed: _loadOlder,
                                              child: const Text('Load earlier messages'),
                                            ),
                                    ),
                                  );
                                }
                                final message = _messages[index - 1];
                                return _MessageBubble(
                                  message: message,
                                  viewerId: viewerId ?? '',
                                  isGroup: conversation?.isGroup ?? false,
                                  onLongPress: () => _openMessageMenu(message),
                                  onRetry: () => _retry(message),
                                );
                              },
                            ),
                    ),
                    _composerBar(context, l10n),
                  ],
                ),
    );
  }

  Widget _composerBar(BuildContext context, L10n l10n) {
    final colors = context.colors;
    final config = NexoraScope.of(context).config.config;

    return SafeArea(
      child: Container(
        decoration: BoxDecoration(
          color: colors.surface,
          border: Border(top: BorderSide(color: colors.border)),
        ),
        padding: const EdgeInsets.fromLTRB(Space.x12, Space.x8, Space.x8, Space.x8),
        child: Column(
          children: [
            if (_replyingTo != null)
              Padding(
                padding: const EdgeInsets.only(bottom: Space.x8),
                child: Row(
                  children: [
                    Container(width: 2, height: 28, color: colors.accent),
                    const SizedBox(width: Space.x8),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            _replyingTo!.senderTitle,
                            style: TextStyle(
                                fontSize: 11, fontWeight: FontWeight.w600, color: colors.accent),
                          ),
                          Text(
                            _replyingTo!.body,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 12, color: colors.textMuted),
                          ),
                        ],
                      ),
                    ),
                    IconButton(
                      onPressed: () => setState(() => _replyingTo = null),
                      icon: const Icon(Icons.close),
                      iconSize: 16,
                      visualDensity: VisualDensity.compact,
                      tooltip: 'Cancel reply',
                    ),
                  ],
                ),
              ),
            Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Expanded(
                  child: TextField(
                    controller: _composer,
                    minLines: 1,
                    maxLines: 5,
                    maxLength: config.messageBodyMaxChars,
                    textCapitalization: TextCapitalization.sentences,
                    onChanged: _onComposerChanged,
                    decoration: InputDecoration(
                      hintText: l10n.messagesTypeSomething,
                      counterText: '',
                      isDense: true,
                    ),
                  ),
                ),
                const SizedBox(width: Space.x8),
                IconButton(
                  onPressed: _send,
                  icon: const Icon(Icons.send),
                  color: colors.accent,
                  tooltip: l10n.actionSend,
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _MessageBubble extends StatelessWidget {
  const _MessageBubble({
    required this.message,
    required this.viewerId,
    required this.isGroup,
    required this.onLongPress,
    required this.onRetry,
  });

  final Message message;
  final String viewerId;
  final bool isGroup;
  final VoidCallback onLongPress;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final isOwn = message.senderId == viewerId;
    final status = message.resolvedStatus(viewerId: viewerId);
    final failed = status == MessageStatus.failed;

    if (message.deletedForEveryone) {
      return Padding(
        padding: const EdgeInsets.symmetric(horizontal: Space.x16, vertical: Space.x4),
        child: Align(
          alignment: isOwn ? Alignment.centerRight : Alignment.centerLeft,
          child: Text(
            'Message removed',
            style: TextStyle(color: colors.textSubtle, fontSize: 12, fontStyle: FontStyle.italic),
          ),
        ),
      );
    }

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x2),
      child: Row(
        mainAxisAlignment: isOwn ? MainAxisAlignment.end : MainAxisAlignment.start,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          if (!isOwn && isGroup) ...[
            Avatar(label: message.senderTitle, seed: message.senderId, size: 26),
            const SizedBox(width: Space.x6),
          ],
          Flexible(
            child: GestureDetector(
              onLongPress: onLongPress,
              child: Container(
                constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.75),
                padding: const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x8),
                decoration: BoxDecoration(
                  color: failed
                      ? colors.dangerSubtle
                      : isOwn
                          ? colors.accentSubtle
                          : colors.surfaceSunken,
                  borderRadius: BorderRadius.only(
                    topLeft: const Radius.circular(Radii.lg),
                    topRight: const Radius.circular(Radii.lg),
                    bottomLeft: Radius.circular(isOwn ? Radii.lg : Radii.sm),
                    bottomRight: Radius.circular(isOwn ? Radii.sm : Radii.lg),
                  ),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if (!isOwn && isGroup)
                      Text(
                        message.senderTitle,
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                          color: colors.accentText,
                        ),
                      ),
                    if (message.replyPreview != null)
                      Container(
                        margin: const EdgeInsets.only(bottom: Space.x6),
                        padding: const EdgeInsets.all(Space.x6),
                        decoration: BoxDecoration(
                          color: colors.surface,
                          borderRadius: BorderRadius.circular(Radii.sm),
                        ),
                        child: Text(
                          message.replyPreview!,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 11, color: colors.textMuted),
                        ),
                      ),
                    Text(message.body, style: const TextStyle(fontSize: 14, height: 1.35)),
                    const SizedBox(height: 2),
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          relativeTime(message.sentAt),
                          style: TextStyle(fontSize: 10, color: colors.textSubtle),
                        ),
                        if (message.editedFlag) ...[
                          const SizedBox(width: Space.x4),
                          Text(
                            'edited',
                            style: TextStyle(fontSize: 10, color: colors.textSubtle),
                          ),
                        ],
                        if (isOwn) ...[
                          const SizedBox(width: Space.x4),
                          _statusIcon(context, status),
                        ],
                      ],
                    ),
                    if (failed)
                      Padding(
                        padding: const EdgeInsets.only(top: Space.x4),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              L10n.of(context).messagesFailed,
                              style: TextStyle(fontSize: 11, color: colors.danger),
                            ),
                            const SizedBox(width: Space.x8),
                            TextButton(
                              onPressed: onRetry,
                              style: TextButton.styleFrom(
                                visualDensity: VisualDensity.compact,
                                minimumSize: const Size(0, 28),
                                padding: const EdgeInsets.symmetric(horizontal: Space.x8),
                              ),
                              child: const Text('Retry', style: TextStyle(fontSize: 11)),
                            ),
                          ],
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _statusIcon(BuildContext context, MessageStatus status) {
    final colors = context.colors;
    return switch (status) {
      MessageStatus.sending =>
        SizedBox(width: 9, height: 9, child: CircularProgressIndicator(strokeWidth: 1.2, color: colors.textSubtle)),
      MessageStatus.sent => Icon(Icons.check, size: 11, color: colors.textSubtle),
      MessageStatus.delivered => Icon(Icons.done_all, size: 11, color: colors.textSubtle),
      MessageStatus.read => Icon(Icons.done_all, size: 11, color: colors.accent),
      MessageStatus.failed => Icon(Icons.error_outline, size: 11, color: colors.danger),
    };
  }
}
