import 'dart:async';
import 'dart:io' show File;
import 'dart:math';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';
import 'package:intl/intl.dart' show DateFormat;

import '../../config/environment.dart';
import '../../core/api_exception.dart';
import '../../core/realtime_client.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/app_config.dart';
import '../../models/conversation.dart';
import '../../models/gif.dart';
import '../../models/message.dart';
import '../../models/presence.dart';
import '../../services/media_service.dart';
import '../../services/outbox.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';
import '../../util/external_links.dart';
import '../../util/video_pick.dart';
import '../../widgets/avatar.dart';
import '../../widgets/emoji_picker.dart';
import '../../widgets/gif_picker_sheet.dart';
import '../../widgets/post_media.dart';
import '../../widgets/states.dart';
import '../media/media_viewer_screen.dart';
import '../moderation/report_sheet.dart';
import 'forward_sheet.dart';
import 'message_document.dart';
import 'document_send_panel.dart';
import 'outgoing_media.dart';
import 'voice_note.dart';
import '../../theme/brand.dart';

/// One conversation, live.
///
/// The division of labour between HTTP and the socket is the important design here, and it is one path
/// rather than two implementations:
///
///  - **History, membership and receipts are read over HTTP.** That is the source of truth.
///  - **The socket delivers what changed** — a new message, a typing signal, a read receipt.
///  - **Sending uses one authenticated HTTP receipt**, with an immutable owner-bound clientId.
///    The socket still fans out stored messages; an ambiguous send is review-only, not replayed.
///
/// What this screen does **not** claim: end-to-end encryption. Messages are encrypted in transit and the
/// server can read them. That is stated in the conversation's own details rather than implied by a
/// padlock nobody earned.
class ConversationScreen extends StatefulWidget {
  const ConversationScreen({
    super.key,
    required this.conversationId,
    this.pickAttachment,
    this.pickGif,
    this.pickDocument = pickMessageDocument,
  });

  /// Replaces the platform picker. Tests use it to hand in an image without a platform channel.
  final Future<PickedAttachment?> Function(BuildContext context)?
  pickAttachment;

  /// Replaces the GIF picker sheet, for the same reason.
  final Future<GifPick?> Function(BuildContext context)? pickGif;

  final MessageDocumentPicker pickDocument;

  final String conversationId;

  @override
  State<ConversationScreen> createState() => _ConversationScreenState();
}

/// One-off reveals survive navigation, not a change of signed-in account or session.
/// Keep only the current owner’s choices per service container.
typedef _BlockedReveal = ({
  String owner,
  int generation,
  Set<({String conversationId, String messageId})> ids,
});
final _blockedReveals = Expando<_BlockedReveal>();

typedef _MessageHistoryScope = ({
  String actor,
  int epoch,
  String conversationId,
});

class _ConversationScreenState extends State<ConversationScreen> {
  final _composer = TextEditingController();
  final _composerFocus = FocusNode();
  final _scrollController = ScrollController();
  final _random = Random();

  /// The other person in a direct conversation, whose presence the header shows. Null in a group, where a
  /// row of dots would say little and cost a subscription per member.
  String? _watchedUserId;
  Presence? _presence;

  /// Queued messages the outbox has just sent, to replace their optimistic bubbles.
  StreamSubscription<Message>? _outboxSent;

  Conversation? _conversation;
  List<Message> _messages = [];
  final _timeRevision = ValueNotifier<int>(0);
  StreamSubscription<void>? _timeEpoch;
  _MessageHistoryScope? _verifiedTimeScope;
  int _timeObservation = 0;
  final _historyTimes = <String, DateTime>{};
  Object? _error;
  bool _loading = true;
  bool _loadingOlder = false;
  bool _signedHistory = true;
  String? _historyCursor;
  DateTime? _legacyOldest;
  final _consumedCursors = <String>{};
  int _historyGeneration = 0;
  late final String? _conversationOwner;
  late final int _conversationSession;
  bool _scopeRetired = false;

  bool get _ownsConversation =>
      !_scopeRetired &&
      _conversationOwner != null &&
      _conversationOwner == _services.session.profileCacheOwner &&
      _conversationSession == _services.api.sessionGeneration;

  bool get _hasEarlier =>
      _signedHistory ? _historyCursor != null : _legacyOldest != null;
  Message? _replyingTo;
  _MessageHistoryScope? _documentPanelScope;

  /// User ids currently typing, excluding the viewer.
  final Set<String> _typing = <String>{};
  Timer? _typingClear;
  Timer? _typingThrottle;

  StreamSubscription<RealtimeFrame>? _frames;

  /// Photo and video messages still uploading or sending, by clientId. Rendered inside their optimistic
  /// bubbles; removed once the server's copy replaces the bubble or the person cancels.
  final Map<String, OutgoingMedia> _outgoing = {};
  final Set<String> _attemptingText = {};
  final Map<String, OutboxEntry> _reviewedReplays = {};
  final Set<String> _manualReplayBusy = {};

  /// Voice-note recording. [_holding] is true when the note is being recorded by holding the mic, which
  /// sends on release; a tap records hands-free with explicit send and discard controls instead — the mode
  /// a screen-reader or switch user can operate.
  VoiceNoteRecorder? _recorder;
  bool _recording = false;
  bool _holding = false;
  bool _finishing = false;
  Duration _recordElapsed = Duration.zero;
  DateTime? _recordStartedAt;
  Timer? _recordTicker;

  String get _channel =>
      RealtimeClient.conversationChannel(widget.conversationId);

  String? get _viewerId => NexoraScope.of(context).session.me?.userId;

  Set<({String conversationId, String messageId})>? _currentBlockedReveals() {
    final owner = _services.session.profileCacheOwner;
    final generation = _services.api.sessionGeneration;
    if (owner == null) {
      _blockedReveals[_services] = null;
      return null;
    }
    final previous = _blockedReveals[_services];
    if (previous != null &&
        previous.owner == owner &&
        previous.generation == generation) {
      return previous.ids;
    }
    final ids = <({String conversationId, String messageId})>{};
    _blockedReveals[_services] = (
      owner: owner,
      generation: generation,
      ids: ids,
    );
    return ids;
  }

  /// Captured in initState: `dispose` runs after the element is deactivated, when looking the scope up
  /// again is an assertion failure.
  late final Services _services;

  @override
  void initState() {
    super.initState();
    final services = _services = NexoraScope.of(context);
    _conversationOwner = services.session.profileCacheOwner;
    _conversationSession = services.api.sessionGeneration;
    services.realtime.subscribe(_channel);
    _frames = services.realtime.frames.listen(_onFrame);
    _timeEpoch = services.api.credentialEpochChanges.listen(
      (_) => _onConversationScopeChanged(),
    );
    services.session.addListener(_onConversationScopeChanged);
    _outboxSent = services.outbox.sentMessages.listen(_onQueuedSent);
    services.outbox.addListener(_onOutboxChanged);
    services.presence.addListener(_onPresenceChanged);
    _load();
  }

  @override
  void dispose() {
    _frames?.cancel();
    _outboxSent?.cancel();
    _services.outbox.removeListener(_onOutboxChanged);
    _services.presence.removeListener(_onPresenceChanged);
    final watched = _watchedUserId;
    if (watched != null) _services.presence.unwatch(watched);
    _composerFocus.dispose();
    _timeEpoch?.cancel();
    _services.session.removeListener(_onConversationScopeChanged);
    _timeRevision.dispose();
    for (final outgoing in _outgoing.values) {
      outgoing.dispose();
    }
    _typingClear?.cancel();
    _typingThrottle?.cancel();
    _recordTicker?.cancel();
    final recorder = _recorder;
    if (recorder != null) {
      // Leaving mid-recording discards it: an unsent note is not something to upload behind somebody's back.
      if (_recording) recorder.cancel().whenComplete(recorder.dispose).ignore();
      if (!_recording) recorder.dispose().ignore();
    }
    // Unsubscribing on the way out keeps the connection's subscription budget for the conversations the
    // user is actually looking at.
    _services.realtime.unsubscribe(_channel);
    _composer.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  // ------------------------------------------------------------------ loading

  Future<void> _load() async {
    if (!_ownsConversation) return;
    final generation = ++_historyGeneration;
    _reviewedReplays.clear();
    _historyCursor = null;
    _legacyOldest = null;
    _consumedCursors.clear();
    _signedHistory = true;
    setState(() {
      _loading = true;
      _loadingOlder = false;
      _error = null;
    });
    final services = NexoraScope.of(context);
    final observed = _metadataScope();
    final revision = ++_timeObservation;
    _verifiedTimeScope = null;
    _historyTimes.clear();
    _timeRevision.value++;
    try {
      final conversation = await services.messages.byId(widget.conversationId);
      if (!mounted || !_ownsConversation || generation != _historyGeneration) {
        return;
      }
      if (conversation.isIncomingRequest) {
        setState(() {
          _conversation = conversation;
          _messages = const [];
          _loading = false;
        });
        // First-contact previews belong in Requests; don't fetch history or
        // mark it read before its recipient accepts the conversation.
        return;
      }
      List<Message> history;
      String? next;
      var signed = true;
      try {
        final page = await services.messages.historyPage(widget.conversationId);
        history = page.items.reversed.toList();
        next = page.nextCursor;
      } on ApiException catch (error) {
        // Only an absent additive route can use the old server contract.
        if (!error.isNotFound ||
            !mounted ||
            !_ownsConversation ||
            generation != _historyGeneration) {
          rethrow;
        }
        signed = false;
        history = await services.messages.history(widget.conversationId);
      }
      if (!mounted || !_ownsConversation || generation != _historyGeneration) {
        return;
      }
      final confirmedAttachments = <OutgoingMedia, Message>{};
      final local = _queuedBubbles(history);
      // An explicit review refresh must not erase a different local upload
      // which has not reached dispatch/persistence, or an in-flight text.
      for (final previous in _messages.where(
        (m) => m.isOptimistic && m.senderId == _viewerId,
      )) {
        final outgoing = _outgoing[previous.clientId];
        final confirmed = history
            .where((m) => _matchesAttempt(m, previous))
            .firstOrNull;
        if (confirmed != null) {
          if (outgoing != null) confirmedAttachments[outgoing] = confirmed;
          continue;
        }
        if (outgoing != null || _attemptingText.contains(previous.clientId)) {
          local.removeWhere((m) => m.clientId == previous.clientId);
          local.add(previous);
        }
      }
      setState(() {
        _conversation = conversation;
        _signedHistory = signed;
        _historyCursor = next;
        _legacyOldest = !signed && history.isNotEmpty
            ? history.first.sentAt
            : null;
        _messages = [...history, ...local];
        _loading = false;
      });
      if (revision == _timeObservation &&
          observed != null &&
          observed == _metadataScope() &&
          conversation.id == observed.conversationId) {
        _verifiedTimeScope = observed;
        _recordHistoryTimes(history, observed);
      }
      for (final message in history) {
        unawaited(services.outbox.reconcileMessage(message));
        unawaited(services.stories.reconcileOwnStoryReply(message));
      }
      for (final entry in confirmedAttachments.entries) {
        entry.key.confirmFromHistory(entry.value);
      }
      _markRead();
      _watchCounterpart(conversation);
    } catch (error) {
      if (!mounted || !_ownsConversation || generation != _historyGeneration) {
        return;
      }
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  // ------------------------------------------------------------------ outbox

  /// Messages written here while offline — still queued, or refused — that [history] does not contain yet,
  /// as bubbles. This is what keeps a queued message on screen across leaving the conversation and a
  /// process restart, rather than it silently existing only in the outbox.
  List<Message> _queuedBubbles(List<Message> history) {
    final viewerId = _viewerId;
    if (viewerId == null) return const [];
    final outbox = _services.outbox;
    bool landed(OutboxEntry e) => history.any(
      (m) => m.confirmsAttempt(
        viewerId: viewerId,
        conversation: widget.conversationId,
        key: e.key,
        text: e.body,
        replyId: e.replyToMessageId,
        assetId: e.mediaAssetId,
      ),
    );
    Message bubble(OutboxEntry entry, MessageStatus status) =>
        Message.optimistic(
            clientId: entry.key,
            conversationId: widget.conversationId,
            senderId: viewerId,
            body: entry.body,
            replyToMessageId: entry.replyToMessageId,
          )
          ..status = status
          ..failureMessage = entry.lastError;
    return [
      for (final entry in outbox.pendingMessagesFor(widget.conversationId))
        if (!landed(entry)) bubble(entry, MessageStatus.sending),
      for (final entry in outbox.failedMessagesFor(widget.conversationId))
        if (!landed(entry)) bubble(entry, MessageStatus.failed),
    ];
  }

  /// Whether [clientId] is waiting in the outbox for a connection, rather than in flight.
  bool _isQueued(String? clientId) =>
      clientId != null &&
      _services.outbox
          .pendingMessagesFor(widget.conversationId)
          .any((entry) => entry.key == clientId);

  void _onQueuedSent(Message sent) {
    if (!mounted || !_ownsConversation || sent.clientId == null) return;
    final index = _messages.indexWhere((m) => _matchesAttempt(sent, m));
    if (index < 0) return;
    setState(() {
      _messages[index] = sent;
      _messages.removeWhere((m) => !identical(m, sent) && m.id == sent.id);
    });
    _services.analytics.record(
      'message_sent',
      properties: {
        'conversationId': widget.conversationId,
        'kind': sent.kind,
        'bodyLength': sent.body.runes.length,
        'hasAttachment': false,
        'viaWebsocket': false,
        'queuedOffline': true,
      },
    );
  }

  /// An attempted message without confirmation remains review-only.
  void _onOutboxChanged() {
    if (!mounted || !_ownsConversation) return;
    final refused = {
      for (final entry in _services.outbox.failedMessagesFor(
        widget.conversationId,
      ))
        entry.key: entry,
    };
    var changed = false;
    for (final message in _messages) {
      final entry = refused[message.clientId];
      if (entry != null &&
          !(_attemptingText.contains(message.clientId) ||
              _services.outbox.isDraining ||
              _outgoing[message.clientId]?.stage == OutgoingStage.sending) &&
          message.isOptimistic &&
          message.senderId == _viewerId &&
          message.status != MessageStatus.failed) {
        message
          ..status = MessageStatus.failed
          ..failureMessage = entry.lastError;
        changed = true;
      }
    }
    // Rebuilt either way: a queued bubble's "waiting for a connection" line depends on the queue.
    setState(() {});
    if (changed) _scrollToBottom();
  }

  /// Hands a text message to the outbox, keeping its bubble. Used when there is no connection to send on.
  Future<void> _queue(Message message) async {
    if (!_ownsConversation) return;
    final clientId = message.clientId;
    if (clientId == null) return;
    await _services.outbox.enqueueMessage(
      conversationId: widget.conversationId,
      body: message.body,
      clientId: clientId,
      replyToMessageId: message.replyToMessageId,
    );
    if (!mounted || !_ownsConversation) return;
    setState(() {
      message
        ..status = MessageStatus.sending
        ..failureMessage = null;
    });
  }

  // ---------------------------------------------------------------- presence

  void _watchCounterpart(Conversation conversation) {
    if (conversation.isGroup || _watchedUserId != null) return;
    final other = conversation.counterpart(viewerId: _viewerId ?? '');
    if (other == null) return;
    _watchedUserId = other.userId;
    _services.presence.watch(other.userId).then((presence) {
      if (mounted && _ownsConversation) setState(() => _presence = presence);
    });
  }

  void _onPresenceChanged() {
    final watched = _watchedUserId;
    if (watched == null || !mounted || !_ownsConversation) return;
    final next = _services.presence.of(watched);
    if (next != _presence) setState(() => _presence = next);
  }

  /// "Online", "Last seen 5m", or nothing — whatever the other person's settings let the viewer know.
  String? _presenceLine(L10n l10n) {
    final presence = _presence;
    if (presence == null || _typing.isNotEmpty) return null;
    if (presence.online) return l10n.presenceOnline;
    final lastSeen = presence.lastSeen;
    if (lastSeen != null) {
      return l10n.presenceLastSeen(relativeTimeOf(context, lastSeen.toLocal()));
    }
    return null;
  }

  Future<void> _insertEmoji() async {
    final emoji = await showEmojiPicker(context);
    if (emoji == null || !mounted || !_ownsConversation) return;
    insertAtCursor(_composer, emoji);
    _composerFocus.requestFocus();
  }

  Future<void> _loadOlder() async {
    if (!_ownsConversation || _loadingOlder || !_hasEarlier) return;
    final observed = _metadataScope();
    final revision = _timeObservation;
    final generation = _historyGeneration;
    final cursor = _historyCursor;
    final oldest = _legacyOldest;
    setState(() => _loadingOlder = true);
    try {
      List<Message> older;
      String? next;
      if (_signedHistory) {
        final page = await _services.messages.historyPage(
          widget.conversationId,
          cursor: cursor,
        );
        next = page.nextCursor;
        if (next != null &&
            (next == cursor || _consumedCursors.contains(next))) {
          throw const FormatException('Message history did not advance.');
        }
        older = page.items.reversed.toList();
      } else {
        older = await _services.messages.history(
          widget.conversationId,
          before: oldest,
        );
      }
      if (!mounted || !_ownsConversation || generation != _historyGeneration) {
        return;
      }
      setState(() {
        final known = _messages.map((message) => message.id).toSet();
        _messages = [
          ...older.where((message) => known.add(message.id)),
          ..._messages,
        ];
        if (_signedHistory) {
          if (cursor != null) _consumedCursors.add(cursor);
          _historyCursor = next;
        } else {
          _legacyOldest =
              older.isNotEmpty && older.first.sentAt.isBefore(oldest!)
              ? older.first.sentAt
              : null;
        }
        _loadingOlder = false;
      });
      if (revision == _timeObservation &&
          observed != null &&
          observed == _verifiedTimeScope &&
          observed == _metadataScope()) {
        _recordHistoryTimes(older, observed);
      }
    } catch (error) {
      if (!mounted || !_ownsConversation || generation != _historyGeneration) {
        return;
      }
      setState(() => _loadingOlder = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  void _markRead() {
    if (!_ownsConversation || _messages.isEmpty) return;
    final last = _messages.last;
    if (last.isOptimistic) return;
    final services = NexoraScope.of(context);
    // Both paths: the socket tells other participants immediately, and HTTP is what actually clears the
    // badge. Whether anything is announced depends on the viewer's read-receipt setting, which the server
    // owns — so the client never renders "seen" from its own call.
    services.realtime.sendRead(
      conversationId: widget.conversationId,
      messageId: last.id,
    );
    services.messages
        .markRead(widget.conversationId, throughMessageId: last.id)
        .ignore();
  }

  // ---------------------------------------------------------------- realtime

  void _onFrame(RealtimeFrame frame) {
    if (!_ownsConversation ||
        _conversation == null ||
        _conversation!.isIncomingRequest) {
      return;
    }
    if (frame.channel != _channel && frame.type != 'ERROR') return;

    switch (frame.type) {
      case 'MSG':
        final data = frame.data;
        if (data == null) return;
        final Message incoming;
        try {
          incoming = Message.fromJson(data);
        } catch (_) {
          return;
        }
        if (incoming.conversationId != widget.conversationId) return;
        final index = _messages.indexWhere((m) => _matchesAttempt(incoming, m));
        final confirmedAttachment = index < 0
            ? null
            : _outgoing[_messages[index].clientId];
        setState(() {
          if (index >= 0) {
            _messages[index] = incoming;
            _messages.removeWhere(
              (m) => !identical(m, incoming) && m.id == incoming.id,
            );
          } else if (!_messages.any((m) => m.id == incoming.id)) {
            _messages.add(incoming);
          }
        });
        unawaited(_services.outbox.reconcileMessage(incoming));
        unawaited(_services.stories.reconcileOwnStoryReply(incoming));
        confirmedAttachment?.confirmFromHistory(incoming);
        _timeRevision.value++;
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
              recordedSentAt: existing.recordedSentAt,
              mayDiscloseRecordedTime: existing.mayDiscloseRecordedTime,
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
              forwarded: existing.forwarded,
              storyId: existing.storyId,
              fromBlockedAccount: existing.fromBlockedAccount,
            );
          }
        });

      case 'ERROR':
        final message = frame.message;
        if (message != null && mounted) {
          showMessage(context, message, isError: true);
        }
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
    if (!_ownsConversation || value.isEmpty) return;
    // Throttled hard: a typing frame per keystroke would blow the connection's frame budget and get the
    // socket closed with 4429.
    if (_typingThrottle?.isActive ?? false) return;
    _typingThrottle = Timer(const Duration(seconds: 3), () {});
    NexoraScope.of(context).realtime.sendTyping(widget.conversationId);
  }

  Future<void> _send() async {
    if (!_ownsConversation) return;
    final body = _composer.text.trim();
    if (body.isEmpty) return;

    if (!_ownsConversation) return;
    final services = NexoraScope.of(context);
    final viewerId = _viewerId;
    if (viewerId == null) return;

    // One idempotency handle for both transports and for any retry.
    final clientId =
        'm${DateTime.now().microsecondsSinceEpoch}-${_random.nextInt(1 << 32)}';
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

    // No connection: straight to the outbox, which sends it with this same clientId when one returns.
    if (!services.network.isOnline || !services.session.isValidated) {
      await _queue(optimistic);
      return;
    }

    // The HTTP response is authoritative; the shared realtime gateway still
    // publishes the stored message to the conversation. Persist review-only
    // *before* dispatch to survive process termination or a lost response.
    final sendClock = Stopwatch()..start();
    _attemptingText.add(clientId);
    OutboxEntry? attempt;
    try {
      attempt = await services.outbox.rememberMessageForReview(
        conversationId: widget.conversationId,
        body: body,
        clientId: clientId,
        replyToMessageId: optimistic.replyToMessageId,
      );
      if (!mounted || !_ownsConversation) return;
      final sent = await services.messages.send(
        widget.conversationId,
        body: body,
        clientId: clientId,
        replyToMessageId: optimistic.replyToMessageId,
      );
      if (!mounted || !_ownsConversation) return;
      await services.outbox.reconcileMessage(sent);
      if (!mounted || !_ownsConversation) return;
      setState(() {
        final index = _messages.indexWhere((m) => _matchesAttempt(sent, m));
        if (index >= 0) {
          _messages[index] = sent;
          _messages.removeWhere((m) => !identical(m, sent) && m.id == sent.id);
        } else if (!_messages.any((m) => m.id == sent.id)) {
          _messages.add(sent);
        }
      });
      services.analytics.record(
        'message_sent',
        properties: {
          'conversationId': widget.conversationId,
          'kind': sent.kind,
          'bodyLength': body.runes.length,
          'hasAttachment': false,
          'viaWebsocket': false,
          'queuedOffline': false,
          'sendMs': sendClock.elapsedMilliseconds,
        },
      );
    } catch (error) {
      if (!mounted || !_ownsConversation) return;
      if (attempt != null) {
        await services.outbox.recordMessageFailure(attempt, error);
      }
      if (!mounted || !_ownsConversation) return;
      setState(() {
        final index = _messages.indexWhere(
          (m) =>
              m.clientId == clientId &&
              m.isOptimistic &&
              m.senderId == viewerId,
        );
        if (index >= 0) {
          _messages[index]
            ..status = MessageStatus.failed
            ..failureMessage = describeError(error);
        }
      });
    } finally {
      _attemptingText.remove(clientId);
    }
  }

  // ------------------------------------------------------------- attachments

  /// Picks a photo or a video and sends it as its own message, with the composer's text as its caption.
  ///
  /// Always over HTTP: the socket's frame grammar has no media field. The upload goes straight to object
  /// storage as for posts, and the message is sent with the asset id once the bytes have landed.
  Future<void> _attach() async {
    if (!_attachmentsOnline()) return;
    final picker = widget.pickAttachment;
    if (picker != null) {
      final picked = await picker(context);
      if (picked != null && mounted) {
        _sendAttachment(
          bytes: picked.bytes,
          video: picked.video,
          contentType: picked.contentType,
        );
      }
      return;
    }
    final l10n = L10n.of(context);
    final config = NexoraScope.of(context).config.config;
    final choice = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.image_outlined),
              title: Text(l10n.messagesAttachPhoto),
              onTap: () => Navigator.of(context).pop('photo'),
            ),
            ListTile(
              leading: const Icon(Icons.description_outlined),
              title: Text(l10n.messagesDocumentChoose),
              onTap: () => Navigator.of(context).pop('document'),
            ),
            if (config.videoUploadAvailable)
              ListTile(
                leading: const Icon(Icons.videocam_outlined),
                title: Text(l10n.messagesAttachVideo),
                onTap: () => Navigator.of(context).pop('video'),
              ),
          ],
        ),
      ),
    );
    if (choice == null || !mounted || !_ownsConversation) return;
    if (choice == 'document') {
      final scope = _metadataScope();
      if (scope != null &&
          _documentPanelScope == null &&
          _conversation?.id == widget.conversationId &&
          _conversation?.readOnly == false &&
          _conversation?.isIncomingRequest == false) {
        setState(() => _documentPanelScope = scope);
      }
      return;
    }

    Uint8List? bytes;
    PickedVideo? video;
    String contentType;
    try {
      if (choice == 'video') {
        video = await pickVideo(config);
        if (video == null) return;
        contentType = video.contentType;
      } else {
        final file = await ImagePicker().pickImage(
          source: ImageSource.gallery,
          requestFullMetadata: false,
        );
        if (file == null) return;
        bytes = await file.readAsBytes();
        contentType = file.mimeType ?? imageContentTypeFor(file.name);
        if (!config.allowedImageTypes.contains(contentType)) {
          if (mounted) {
            showMessage(context, l10n.composerUnsupportedType, isError: true);
          }
          return;
        }
        if (bytes.length > config.maxImageBytes) {
          if (mounted) {
            showMessage(
              context,
              l10n.composerImageTooLarge(
                (config.maxImageBytes / (1024 * 1024)).round(),
              ),
              isError: true,
            );
          }
          return;
        }
      }
    } on VideoPickRefused catch (refused) {
      if (mounted) showMessage(context, refused.message, isError: true);
      return;
    } catch (_) {
      if (mounted) {
        showMessage(context, l10n.composerCantOpenPhotos, isError: true);
      }
      return;
    }
    if (!mounted || !_ownsConversation) return;
    _sendAttachment(bytes: bytes, video: video, contentType: contentType);
  }

  /// Attachments are never queued offline (see [Outbox]: the bytes would have to outlive the process, and an
  /// asset id from an earlier session may already be reaped), so without a connection they are refused up
  /// front, with the composer's text left where it is, rather than started and failed.
  bool _attachmentsOnline() {
    if (!_ownsConversation) return false;
    if (_services.network.isOnline) return true;
    showMessage(
      context,
      L10n.of(context).messagesAttachmentNeedsConnection,
      isError: true,
    );
    return false;
  }

  /// One GIF, as its own message — the post composer's picker and import, reused.
  ///
  /// A message carries one attachment from this client, which is within every server's per-message limit
  /// (`attachments.maxPerMessage` is at least 1). With a search provider (`capabilities.gifSearch`) the picker
  /// opens first and a chosen GIF is imported server-side by id; "Choose a GIF file", or no provider, falls
  /// through to the gallery, where the file must really be a GIF.
  Future<void> _pickGif() async {
    if (!_attachmentsOnline()) return;
    final l10n = L10n.of(context);
    final config = _services.config.config;
    final override = widget.pickGif;
    if (override != null || config.gifSearchAvailable) {
      final pick = override != null
          ? await override(context)
          : await showGifPicker(context, provider: config.gifProvider);
      if (pick == null || !mounted || !_ownsConversation) return;
      if (pick is GifPickResult) {
        _sendGif(pick.gif);
        return;
      }
    }
    final XFile? file;
    try {
      file = await ImagePicker().pickImage(
        source: ImageSource.gallery,
        requestFullMetadata: false,
      );
    } catch (_) {
      if (mounted) {
        showMessage(context, l10n.composerCantOpenPhotos, isError: true);
      }
      return;
    }
    if (file == null || !mounted || !_ownsConversation) return;
    final bytes = await file.readAsBytes();
    if (!mounted || !_ownsConversation) return;
    final contentType = file.mimeType ?? imageContentTypeFor(file.name);
    final isGif =
        bytes.length >= 6 &&
        bytes[0] == 0x47 &&
        bytes[1] == 0x49 &&
        bytes[2] == 0x46;
    if (contentType != 'image/gif' || !isGif) {
      showMessage(context, l10n.composerNotAGif, isError: true);
      return;
    }
    if (bytes.length > config.maxImageBytes) {
      showMessage(
        context,
        l10n.composerImageTooLarge(
          (config.maxImageBytes / (1024 * 1024)).round(),
        ),
        isError: true,
      );
      return;
    }
    _sendAttachment(bytes: bytes, contentType: 'image/gif');
  }

  void _sendGif(GifResult gif) =>
      _sendAttachment(providerGifId: gif.id, contentType: 'image/gif');

  /// Starts one attachment message: an optimistic bubble, then upload (or GIF import), then send.
  void _sendAttachment({
    Uint8List? bytes,
    PickedVideo? video,
    File? audio,
    Duration? audioDuration,
    String? providerGifId,
    required String contentType,
  }) {
    if (!_ownsConversation) return;
    final services = NexoraScope.of(context);
    final viewerId = _viewerId;
    if (viewerId == null) return;
    // A voice note travels alone, so the composer's text is not attached to it as a caption.
    final caption = audio != null ? '' : _composer.text.trim();
    final replyTo = _replyingTo?.id;
    final clientId =
        'm${DateTime.now().microsecondsSinceEpoch}-${_random.nextInt(1 << 32)}';
    final optimistic = Message.optimistic(
      clientId: clientId,
      conversationId: widget.conversationId,
      senderId: viewerId,
      body: caption,
      replyToMessageId: replyTo,
      kind: audio != null
          ? 'AUDIO'
          : video != null
          ? 'VIDEO'
          : contentType == 'image/gif'
          ? 'GIF'
          : 'IMAGE',
    );
    final outgoing = OutgoingMedia(
      clientId: clientId,
      contentType: contentType,
      bytes: bytes,
      video: video,
      audio: audio,
      audioDuration: audioDuration,
      providerGifId: providerGifId,
      media: services.media,
      send: (assetId) async {
        if (!_ownsConversation) throw StateError('Conversation session ended.');
        final attempt = await services.outbox.rememberMessageForReview(
          conversationId: widget.conversationId,
          body: caption,
          clientId: clientId,
          replyToMessageId: replyTo,
          mediaAssetId: assetId,
        );
        if (!_ownsConversation) throw StateError('Conversation session ended.');
        try {
          final sent = await services.messages.send(
            widget.conversationId,
            body: caption,
            clientId: clientId,
            replyToMessageId: replyTo,
            mediaAssetId: assetId,
          );
          if (!_ownsConversation) {
            throw StateError('Conversation session ended.');
          }
          await services.outbox.reconcileMessage(sent);
          return sent;
        } catch (error) {
          if (_ownsConversation) {
            await services.outbox.recordMessageFailure(attempt, error);
          }
          rethrow;
        }
      },
    );
    outgoing.addListener(() => _onOutgoingChanged(outgoing));
    setState(() {
      _outgoing[clientId] = outgoing;
      _messages.add(optimistic);
      if (audio == null) _composer.clear();
      _replyingTo = null;
    });
    _scrollToBottom();
    outgoing.start();
  }

  // ------------------------------------------------------------- voice notes

  /// The longest note the server accepts, or 15 minutes when it has not said.
  Duration get _maxVoiceLength {
    final seconds = NexoraScope.of(context).config.config.maxAudioSeconds;
    return Duration(seconds: seconds > 0 ? seconds : 900);
  }

  Future<void> _startRecording({required bool hold}) async {
    if (!_ownsConversation || _recording || _finishing) return;
    final l10n = L10n.of(context);
    final recorder = _recorder ??= VoiceNoteRecorder();
    try {
      if (!await recorder.hasPermission()) {
        if (mounted) {
          showMessage(context, l10n.voiceMicDenied(Brand.name), isError: true);
        }
        return;
      }
      if (!mounted || !_ownsConversation) return;
      await recorder.start();
    } catch (_) {
      if (mounted) {
        showMessage(context, l10n.voiceCouldNotRecord, isError: true);
      }
      return;
    }
    if (!mounted || !_ownsConversation) {
      await recorder.cancel();
      return;
    }
    final max = _maxVoiceLength;
    setState(() {
      _recording = true;
      _holding = hold;
      _recordStartedAt = DateTime.now();
      _recordElapsed = Duration.zero;
    });
    _recordTicker?.cancel();
    _recordTicker = Timer.periodic(const Duration(milliseconds: 250), (_) {
      final started = _recordStartedAt;
      if (!mounted || !_ownsConversation || started == null) return;
      final elapsed = DateTime.now().difference(started);
      setState(() => _recordElapsed = elapsed);
      // Stopped at the server's limit rather than recorded past it and refused after the upload.
      if (elapsed >= max) _finishRecording(send: true);
    });
  }

  Future<void> _finishRecording({required bool send}) async {
    final recorder = _recorder;
    if (!_ownsConversation || !_recording || recorder == null || _finishing) {
      return;
    }
    final l10n = L10n.of(context);
    final config = NexoraScope.of(context).config.config;
    _recordTicker?.cancel();
    final elapsed = _recordStartedAt == null
        ? _recordElapsed
        : DateTime.now().difference(_recordStartedAt!);
    setState(() => _finishing = true);
    File? file;
    try {
      if (send && elapsed >= const Duration(seconds: 1)) {
        file = await recorder.stop();
      } else {
        await recorder.cancel();
      }
    } catch (_) {
      file = null;
    }
    if (!mounted || !_ownsConversation) {
      if (file != null) file.delete().ignore();
      return;
    }
    setState(() {
      _recording = false;
      _holding = false;
      _finishing = false;
      _recordStartedAt = null;
    });
    if (!send) return;
    if (elapsed < const Duration(seconds: 1)) {
      showMessage(context, l10n.voiceTooShort);
      return;
    }
    if (file == null) {
      showMessage(context, l10n.voiceCouldNotRecord, isError: true);
      return;
    }
    final size = await file.length();
    if (!mounted || !_ownsConversation) return;
    if (config.maxAudioBytes > 0 && size > config.maxAudioBytes) {
      showMessage(context, l10n.voiceTooLarge, isError: true);
      file.delete().ignore();
      return;
    }
    _sendAttachment(
      audio: file,
      audioDuration: elapsed,
      contentType: AppConfig.voiceNoteContentType,
    );
  }

  void _onOutgoingChanged(OutgoingMedia outgoing) {
    if (!mounted || !_ownsConversation) return;
    final sent = outgoing.sent;
    if (outgoing.stage == OutgoingStage.sent && sent != null) {
      setState(() {
        final index = _messages.indexWhere(
          (m) =>
              m.clientId == outgoing.clientId &&
              m.isOptimistic &&
              m.senderId == _viewerId,
        );
        // The socket's echo may already have replaced the bubble; only swap if it is still local.
        if (index >= 0 && _messages[index].isOptimistic) {
          _messages[index] = sent;
        }
        _outgoing.remove(outgoing.clientId);
      });
      // Not synchronously: this runs inside the notifier's own notifyListeners.
      scheduleMicrotask(outgoing.dispose);
      NexoraScope.of(context).analytics.record(
        'message_sent',
        properties: {
          'conversationId': widget.conversationId,
          'kind': sent.kind,
          'bodyLength': sent.body.runes.length,
          'hasAttachment': true,
          'viaWebsocket': false,
          'queuedOffline': false,
        },
      );
      return;
    }
    setState(() {
      final index = _messages.indexWhere(
        (m) =>
            m.clientId == outgoing.clientId &&
            m.isOptimistic &&
            m.senderId == _viewerId,
      );
      if (index >= 0) {
        _messages[index]
          ..status = outgoing.failed
              ? MessageStatus.failed
              : MessageStatus.sending
          ..failureMessage = outgoing.error;
      }
    });
  }

  void _cancelAttachment(OutgoingMedia outgoing) {
    if (!_ownsConversation) return;
    final assetId = outgoing.cancel();
    setState(() {
      _outgoing.remove(outgoing.clientId);
      _messages.removeWhere(
        (m) =>
            m.clientId == outgoing.clientId &&
            m.isOptimistic &&
            m.senderId == _viewerId,
      );
    });
    scheduleMicrotask(outgoing.dispose);
    // Best effort: an orphaned asset is reaped server-side anyway.
    if (assetId != null) NexoraScope.of(context).media.delete(assetId).ignore();
  }

  VoidCallback? _documentAction(Message message) {
    final scope = _metadataScope();
    if (scope == null || scope != _verifiedTimeScope) return null;
    return () => _openDocument(message, scope);
  }

  Future<void> _openDocument(
    Message selected,
    _MessageHistoryScope scope,
  ) async {
    if (!mounted ||
        ModalRoute.of(context)?.isCurrent == false ||
        !_ownsConversation ||
        _loading ||
        _error != null ||
        scope != _metadataScope() ||
        scope != _verifiedTimeScope ||
        _conversation?.id != widget.conversationId ||
        _conversation?.isIncomingRequest != false ||
        selected.conversationId != widget.conversationId ||
        !_messages.any((row) => identical(row, selected)) ||
        (selected.collapsesAsBlocked(viewerId: _viewerId ?? '') &&
            !(_currentBlockedReveals()?.contains((
                  conversationId: widget.conversationId,
                  messageId: selected.id,
                )) ??
                false))) {
      return;
    }
    final uri = documentOpenUri(
      selected,
      now: DateTime.now(),
      apiBaseUrl: Environment.apiBaseUrl,
    );
    var opened = false;
    if (uri != null) {
      try {
        // Already validated against the signed document's exact current
        // projection. Explicit external handoff only; do not copy the URL.
        opened = await ExternalLinks.openMessageDocument(
          uri,
          apiBaseUrl: Environment.apiBaseUrl,
        );
      } catch (_) {
        // Refused or unavailable on the platform.
      }
    }
    if (!opened && mounted && _ownsConversation && scope == _metadataScope()) {
      showMessage(
        context,
        L10n.of(context).messagesDocumentUnavailable,
        isError: true,
      );
    }
  }

  void _openMedia(Message message, int index) {
    if (!_ownsConversation) return;
    context.push(
      '/media-viewer',
      extra: MediaViewerArgs(
        media: message.media,
        initialIndex: index,
        heroTagPrefix: 'msg-${message.id}',
      ),
    );
  }

  bool _matchesAttempt(Message receipt, Message local) {
    final viewer = _viewerId;
    final key = local.clientId;
    if (viewer == null ||
        key == null ||
        !local.isOptimistic ||
        local.senderId != viewer) {
      return false;
    }
    final outgoing = _outgoing[key];
    if (outgoing != null && outgoing.assetId == null) return false;
    final review = _services.outbox
        .failedMessagesFor(widget.conversationId)
        .where((e) => e.key == key)
        .firstOrNull;
    return receipt.confirmsAttempt(
      viewerId: viewer,
      conversation: widget.conversationId,
      key: key,
      text: local.body,
      replyId: local.replyToMessageId,
      assetId: outgoing?.assetId ?? review?.mediaAssetId,
    );
  }

  Future<void> _retry(Message message) async {
    if (!_ownsConversation || _manualReplayBusy.contains(message.clientId)) {
      return;
    }
    final outgoing = _outgoing[message.clientId];
    if (outgoing != null && outgoing.stage == OutgoingStage.uploadFailed) {
      outgoing.retry();
      return;
    }
    final generation = _historyGeneration + 1;
    // Mandatory read-only review first. Only a new-format still unresolved
    // original attempt can offer a separate explicit replay action.
    await _load();
    final key = message.clientId;
    bool current() =>
        mounted &&
        _ownsConversation &&
        generation == _historyGeneration &&
        !_loading &&
        _error == null &&
        _conversation?.readOnly != true;
    if (key == null || !current()) return;
    final entry = _services.outbox
        .failedMessagesFor(widget.conversationId)
        .where((e) => e.key == key && e.messageOwner == _viewerId)
        .firstOrNull;
    if (entry == null || !_services.outbox.canConsiderManualReplay(entry)) {
      return;
    }
    final supported = await _services.messages.keyedReplayAvailable();
    if (!supported ||
        !current() ||
        !_services.outbox.canConsiderManualReplay(entry)) {
      return;
    }
    setState(() => _reviewedReplays[key] = entry);
  }

  VoidCallback? _manualReplayAction(Message message) {
    final key = message.clientId;
    final entry = _reviewedReplays[key];
    if (key == null ||
        entry == null ||
        !message.isOptimistic ||
        message.senderId != _viewerId ||
        message.body != entry.body ||
        message.replyToMessageId != entry.replyToMessageId ||
        (_outgoing[key] != null &&
            _outgoing[key]?.assetId != entry.mediaAssetId) ||
        _manualReplayBusy.contains(key) ||
        !_services.outbox.canConsiderManualReplay(entry)) {
      return null;
    }
    return () => _replayReviewed(entry);
  }

  Future<void> _replayReviewed(OutboxEntry entry) async {
    if (!_ownsConversation ||
        !identical(_reviewedReplays[entry.key], entry) ||
        _manualReplayBusy.contains(entry.key)) {
      return;
    }
    final l10n = L10n.of(context);
    setState(() {
      _manualReplayBusy.add(entry.key);
      _reviewedReplays.remove(entry.key);
    });
    try {
      // Independently verifies a fresh live capability and the exact
      // current durable entry. Never creates a new key or uploads bytes.
      final sent = await _services.outbox.manuallyReplayReviewed(entry);
      if (!mounted || !_ownsConversation) return;
      if (sent == null) {
        showMessage(context, l10n.messagesReplayUnavailable, isError: true);
        return;
      }
      final outgoing = _outgoing[entry.key];
      final index = _messages.indexWhere(
        (m) =>
            m.isOptimistic &&
            m.senderId == _viewerId &&
            m.clientId == entry.key &&
            m.body == entry.body &&
            m.replyToMessageId == entry.replyToMessageId,
      );
      setState(() {
        if (index >= 0) {
          _messages[index] = sent;
          _messages.removeWhere((m) => !identical(m, sent) && m.id == sent.id);
        } else if (!_messages.any((m) => m.id == sent.id)) {
          _messages.add(sent);
        }
      });
      if (outgoing != null) {
        outgoing.confirmFromHistory(sent);
      } else if (index >= 0) {
        _services.analytics.record(
          'message_sent',
          properties: {
            'conversationId': widget.conversationId,
            'kind': sent.kind,
            'bodyLength': sent.body.runes.length,
            'hasAttachment': entry.mediaAssetId != null,
            'viaWebsocket': false,
            'queuedOffline': false,
          },
        );
      }
    } catch (error) {
      if (!mounted || !_ownsConversation) return;
      // Any opposing/terminal or ambiguous result returns to review-only UI.
      // A subsequent retry requires a new read-only review and live proof.
      await _load();
      if (mounted && _ownsConversation) {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      _manualReplayBusy.remove(entry.key);
      if (mounted && _ownsConversation) setState(() {});
    }
  }

  // ------------------------------------------------------------ message menu

  _MessageHistoryScope? _metadataScope() {
    final session = _services.session;
    final actor = session.profileCacheOwner;
    if (!_ownsConversation ||
        actor == null ||
        session.status != AuthStatus.signedIn ||
        !session.isValidated ||
        !_services.api.hasSession) {
      return null;
    }
    return (
      actor: actor,
      epoch: _services.api.credentialEpoch,
      conversationId: widget.conversationId,
    );
  }

  void _onConversationScopeChanged() {
    _retireHistoryTimeScope();
    if (_ownsConversation || _scopeRetired || !mounted) return;
    _scopeRetired = true;
    ++_historyGeneration;
    _historyTimes.clear();
    _timeRevision.value++;
    _typingClear?.cancel();
    _typingThrottle?.cancel();
    _recordTicker?.cancel();
    final watched = _watchedUserId;
    if (watched != null) {
      _services.presence.unwatch(watched);
      _watchedUserId = null;
    }
    final recorder = _recorder;
    if (_recording && !_finishing && recorder != null) {
      recorder.cancel().ignore();
    }
    for (final outgoing in _outgoing.values) {
      outgoing.cancel();
      outgoing.dispose();
    }
    _outgoing.clear();
    setState(() {
      _conversation = null;
      _messages = [];
      _replyingTo = null;
      _composer.clear();
      _typing.clear();
      _presence = null;
      _historyCursor = null;
      _legacyOldest = null;
      _loading = false;
      _loadingOlder = false;
      _recording = false;
      _holding = false;
    });
  }

  void _retireHistoryTimeScope() {
    final verified = _verifiedTimeScope;
    if (verified == null || verified == _metadataScope()) return;
    _verifiedTimeScope = null;
    _historyTimes.clear();
    _timeRevision.value++;
  }

  static final _nativeId = RegExp(
    r'^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$',
  );

  bool _mayDisplayTime(Message message) =>
      message.mayDiscloseRecordedTime &&
      !message.isOptimistic &&
      !message.deletedForEveryone &&
      !message.fromBlockedAccount &&
      !message.pendingReview &&
      !message.forwarded &&
      message.storyId == null &&
      message.media.isEmpty &&
      message.kind == 'TEXT';

  void _recordHistoryTimes(
    Iterable<Message> rows,
    _MessageHistoryScope observed,
  ) {
    // Only ordinary HTTP history can add to this screen-only observation. A
    // later socket receipt or a local bubble cannot promote unknown provenance.
    for (final row in rows) {
      final time = row.recordedSentAt;
      if (row.conversationId == observed.conversationId &&
          _nativeId.hasMatch(row.id) &&
          _mayDisplayTime(row) &&
          time != null) {
        _historyTimes[row.id] = time;
      }
    }
    _timeRevision.value++;
  }

  DateTime? _currentHistoryTime(Message opened) {
    final scope = _metadataScope();
    if (scope == null ||
        scope != _verifiedTimeScope ||
        _conversation?.id != scope.conversationId ||
        _conversation?.readOnlyKnown != true ||
        _conversation?.readOnly != false ||
        opened.conversationId != scope.conversationId ||
        !_nativeId.hasMatch(scope.conversationId) ||
        !_mayDisplayTime(opened)) {
      return null;
    }
    final time = _historyTimes[opened.id];
    if (time == null || time != opened.recordedSentAt) return null;
    final matches = _messages.where((row) => row.id == opened.id);
    final current = matches.singleOrNull;
    if (current == null ||
        !_mayDisplayTime(current) ||
        current.conversationId != scope.conversationId ||
        current.recordedSentAt != time) {
      return null;
    }
    return time;
  }

  Future<void> _openMessageMenu(Message message) async {
    if (!_ownsConversation || message.isOptimistic) return;
    final services = NexoraScope.of(context);
    final l10n = L10n.of(context);
    final isOwn = message.senderId == _viewerId;

    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListenableBuilder(
              listenable: _timeRevision,
              builder: (context, _) {
                if (!mounted) return const SizedBox.shrink();
                final time = _currentHistoryTime(message);
                if (time == null) return const SizedBox.shrink();
                final locale = Localizations.localeOf(context).toLanguageTag();
                final stamp = DateFormat.yMMMd(
                  locale,
                ).add_Hms().format(time.toUtc());
                return Padding(
                  padding: const EdgeInsets.fromLTRB(
                    Space.x16,
                    Space.x12,
                    Space.x16,
                    0,
                  ),
                  child: Text(
                    '$stamp UTC',
                    key: const Key('message-recorded-utc-time'),
                    style: TextStyle(color: context.colors.textSubtle),
                  ),
                );
              },
            ),
            ListTile(
              leading: const Icon(Icons.reply),
              title: Text(l10n.actionReply),
              onTap: () => Navigator.of(context).pop('reply'),
            ),
            if (!message.deletedForEveryone && message.kind != 'SYSTEM')
              ListTile(
                leading: const Icon(Icons.forward),
                title: Text(l10n.forwardAction),
                onTap: () => Navigator.of(context).pop('forward'),
              ),
            if (isOwn)
              ListTile(
                leading: const Icon(Icons.undo),
                title: Text(l10n.messagesUnsend),
                subtitle: Text(l10n.messagesUnsendBody),
                onTap: () => Navigator.of(context).pop('unsend'),
              ),
            ListTile(
              leading: const Icon(Icons.visibility_off_outlined),
              title: Text(l10n.messagesDeleteForMe),
              subtitle: Text(l10n.messagesDeleteForMeBody),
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
    if (action == null || !mounted || !_ownsConversation) return;

    try {
      switch (action) {
        case 'reply':
          setState(() => _replyingTo = message);
        case 'forward':
          await showForwardSheet(
            context,
            conversationId: widget.conversationId,
            message: message,
          );
        case 'unsend':
          final ok = await confirmDestructive(
            context,
            title: l10n.messagesUnsendTitle,
            message: l10n.messagesUnsendConfirmBody,
            confirmLabel: l10n.messagesUnsend,
          );
          if (!ok || !_ownsConversation) return;
          await services.messages.unsend(widget.conversationId, message.id);
          await _load();
        case 'hide':
          await services.messages.deleteForMe(
            widget.conversationId,
            message.id,
          );
          if (mounted && _ownsConversation) {
            setState(() => _messages.removeWhere((m) => m.id == message.id));
          }
        case 'report':
          await showReportSheet(
            context,
            targetType: 'MESSAGE',
            targetId: message.id,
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
    final title =
        conversation?.displayTitle(viewerId: viewerId) ?? l10n.navMessages;

    return Scaffold(
      appBar: AppBar(
        title: GestureDetector(
          onTap: conversation == null
              ? null
              : () {
                  if (conversation.isGroup) {
                    context.push('/messages/${widget.conversationId}/details');
                  } else {
                    final other = conversation.counterpart(
                      viewerId: viewerId ?? '',
                    );
                    if (other != null) {
                      context.push('/u/${other.handle ?? other.userId}');
                    }
                  }
                },
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                title,
                style: const TextStyle(
                  fontSize: 16,
                  fontWeight: FontWeight.w600,
                ),
              ),
              if (_typing.isNotEmpty)
                Text(
                  l10n.messagesTyping,
                  style: TextStyle(fontSize: 11, color: context.colors.accent),
                )
              else if (_presenceLine(l10n) case final line?)
                Semantics(
                  liveRegion: true,
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (_presence?.online == true) ...[
                        ExcludeSemantics(
                          child: Container(
                            width: 7,
                            height: 7,
                            decoration: BoxDecoration(
                              color: context.colors.success,
                              shape: BoxShape.circle,
                            ),
                          ),
                        ),
                        const SizedBox(width: Space.x4),
                      ],
                      Text(
                        line,
                        key: const Key('conversation-presence'),
                        style: TextStyle(
                          fontSize: 11,
                          color: context.colors.textMuted,
                        ),
                      ),
                    ],
                  ),
                ),
            ],
          ),
        ),
        actions: [
          if (conversation != null && !conversation.isIncomingRequest)
            IconButton(
              onPressed: () =>
                  context.push('/messages/${widget.conversationId}/details'),
              icon: const Icon(Icons.info_outline),
              tooltip: l10n.messagesGroupDetails,
            ),
        ],
      ),
      body: !_ownsConversation
          ? Center(
              child: FilledButton(
                onPressed: () => context.go('/messages'),
                child: Text(l10n.navMessages),
              ),
            )
          : _loading
          ? const LoadingState()
          : _error != null
          ? ErrorStateView(error: _error!, onRetry: _load)
          : conversation?.isIncomingRequest == true
          ? EmptyStateView(
              title: l10n.messagesRequests,
              message: l10n.messagesRequestExplainer,
              icon: Icons.mark_email_unread_outlined,
              action: FilledButton(
                onPressed: () => context.push('/messages/requests'),
                child: Text(l10n.messagesRequests),
              ),
            )
          : Column(
              children: [
                Expanded(
                  child: _messages.isEmpty && !_hasEarlier
                      ? EmptyStateView(
                          title: l10n.messagesEmptyTitle,
                          message: l10n.messagesEmptyBody,
                          icon: Icons.chat_bubble_outline,
                        )
                      : ListView.builder(
                          controller: _scrollController,
                          padding: const EdgeInsets.symmetric(
                            vertical: Space.x12,
                          ),
                          itemCount: _messages.length + 1,
                          itemBuilder: (context, index) {
                            if (index == 0) {
                              if (!_hasEarlier) return const SizedBox.shrink();
                              // History is bounded below by the viewer's own join time, so "load
                              // older" genuinely runs out — it is not an infinite scroll upward.
                              return Center(
                                child: Padding(
                                  padding: const EdgeInsetsDirectional.only(
                                    bottom: Space.x8,
                                  ),
                                  child: _loadingOlder
                                      ? const SizedBox(
                                          width: 16,
                                          height: 16,
                                          child: CircularProgressIndicator(
                                            strokeWidth: 2,
                                          ),
                                        )
                                      : TextButton(
                                          onPressed: _loadOlder,
                                          child: Text(l10n.messagesLoadEarlier),
                                        ),
                                ),
                              );
                            }
                            final message = _messages[index - 1];
                            // Collapsed: a label and Show, and nothing else — no menu, so nobody replies
                            // to, forwards or reports a message they have not read.
                            final revealed = _currentBlockedReveals();
                            final revealKey = (
                              conversationId: widget.conversationId,
                              messageId: message.id,
                            );
                            if (message.collapsesAsBlocked(
                                  viewerId: viewerId ?? '',
                                ) &&
                                !(revealed?.contains(revealKey) ?? false)) {
                              return _BlockedMessageRow(
                                key: ValueKey('blocked-${message.id}'),
                                onShow: () {
                                  if (revealed == null ||
                                      !identical(
                                        revealed,
                                        _currentBlockedReveals(),
                                      )) {
                                    return;
                                  }
                                  setState(() => revealed.add(revealKey));
                                },
                              );
                            }
                            return _MessageBubble(
                              message: message,
                              viewerId: viewerId ?? '',
                              isGroup: conversation?.isGroup ?? false,
                              onLongPress: () => _openMessageMenu(message),
                              onRetry: () => _retry(message),
                              onManualReplay: _manualReplayAction(message),
                              previousAttachment:
                                  message.isOptimistic &&
                                  _outgoing[message.clientId] == null &&
                                  _services.outbox
                                      .failedMessagesFor(widget.conversationId)
                                      .any(
                                        (e) =>
                                            e.key == message.clientId &&
                                            e.messageOwner == viewerId &&
                                            e.mediaAssetId != null,
                                      ),

                              queued:
                                  message.status == MessageStatus.sending &&
                                  _isQueued(message.clientId),
                              outgoing: _outgoing[message.clientId],
                              onCancelUpload:
                                  _outgoing[message.clientId] == null
                                  ? null
                                  : () => _cancelAttachment(
                                      _outgoing[message.clientId]!,
                                    ),
                              onOpenMedia: (index) =>
                                  _openMedia(message, index),
                              onOpenDocument: _documentAction(message),
                            );
                          },
                        ),
                ),
                if (_documentPanelScope case final scope?)
                  _documentPanel(scope),
                if (conversation?.readOnly == true)
                  SafeArea(
                    top: false,
                    child: Semantics(
                      liveRegion: true,
                      child: NoticeBanner(
                        message: l10n.messagesReadOnlyBody,
                        icon: Icons.block,
                      ),
                    ),
                  )
                else
                  _composerBar(context, l10n),
              ],
            ),
    );
  }

  bool _documentCurrent(_MessageHistoryScope scope) =>
      mounted &&
      _ownsConversation &&
      _documentPanelScope == scope &&
      _metadataScope() == scope &&
      _conversation?.id == scope.conversationId &&
      _conversation?.isIncomingRequest == false &&
      _conversation?.readOnly == false &&
      !_loading &&
      _error == null &&
      ModalRoute.of(context)?.isCurrent != false;

  Widget _documentPanel(_MessageHistoryScope scope) => DocumentSendPanel(
    key: ValueKey(scope),
    services: _services,
    owner: scope.actor,
    conversation: scope.conversationId,
    current: () => _documentCurrent(scope),
    pick: widget.pickDocument,
    onClose: () {
      if (mounted && _documentPanelScope == scope) {
        setState(() => _documentPanelScope = null);
      }
    },
    onSent: (message) {
      if (!_documentCurrent(scope)) return;
      if (!_messages.any((row) => row.id == message.id)) {
        setState(() => _messages.add(message));
        _scrollToBottom();
      }
    },
  );

  /// Replaces the composer while a voice note records: discard, the running time, and send.
  Widget _recordingBar(BuildContext context, L10n l10n) {
    final colors = context.colors;
    return Row(
      children: [
        IconButton(
          key: const Key('voice-discard'),
          onPressed: _finishing ? null : () => _finishRecording(send: false),
          icon: Icon(Icons.delete_outline, color: colors.danger),
          tooltip: l10n.voiceDiscard,
        ),
        Expanded(
          child: Semantics(
            liveRegion: true,
            label: l10n.voiceRecordingLabel(
              formatVoiceDuration(_recordElapsed),
            ),
            excludeSemantics: true,
            child: Row(
              children: [
                Icon(Icons.fiber_manual_record, size: 14, color: colors.danger),
                const SizedBox(width: Space.x6),
                Text(
                  formatVoiceDuration(_recordElapsed),
                  style: const TextStyle(
                    fontFeatures: [FontFeature.tabularFigures()],
                  ),
                ),
                const SizedBox(width: Space.x8),
                Flexible(
                  child: Text(
                    _holding ? l10n.voiceReleaseToSend : l10n.voiceRecording,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: colors.textMuted, fontSize: 12),
                  ),
                ),
              ],
            ),
          ),
        ),
        if (!_holding)
          IconButton(
            key: const Key('voice-send'),
            onPressed: _finishing ? null : () => _finishRecording(send: true),
            icon: const Icon(Icons.send),
            color: colors.accent,
            tooltip: l10n.voiceSend,
          ),
      ],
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
        padding: const EdgeInsetsDirectional.fromSTEB(
          Space.x4,
          Space.x8,
          Space.x8,
          Space.x8,
        ),
        child: Column(
          children: [
            if (_replyingTo != null)
              Padding(
                padding: const EdgeInsetsDirectional.only(
                  start: Space.x8,
                  bottom: Space.x8,
                ),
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
                              fontSize: 11,
                              fontWeight: FontWeight.w600,
                              color: colors.accent,
                            ),
                          ),
                          Text(
                            _replyingTo!.body,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 12,
                              color: colors.textMuted,
                            ),
                          ),
                        ],
                      ),
                    ),
                    IconButton(
                      onPressed: () => setState(() => _replyingTo = null),
                      icon: const Icon(Icons.close),
                      iconSize: 16,
                      visualDensity: VisualDensity.compact,
                      tooltip: l10n.commentCancelReply,
                    ),
                  ],
                ),
              ),
            if (_recording)
              _recordingBar(context, l10n)
            else
              Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  IconButton(
                    onPressed: _attach,
                    icon: const Icon(Icons.add_photo_alternate_outlined),
                    tooltip: l10n.messagesAttach,
                  ),
                  // Offered where the post composer offers it: when the server accepts `image/gif`.
                  if (config.allowedImageTypes.contains('image/gif'))
                    IconButton(
                      key: const Key('message-gif'),
                      onPressed: _pickGif,
                      icon: const Icon(Icons.gif_box_outlined),
                      tooltip: l10n.composerAddGif,
                    ),
                  IconButton(
                    key: const Key('message-emoji'),
                    onPressed: _insertEmoji,
                    icon: const Icon(Icons.emoji_emotions_outlined),
                    tooltip: l10n.emojiPickerOpen,
                  ),
                  Expanded(
                    child: TextField(
                      controller: _composer,
                      focusNode: _composerFocus,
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
                  if (config.voiceNotesAvailable)
                    // Tap to record hands-free; or hold, and release to send.
                    GestureDetector(
                      onLongPressStart: (_) => _startRecording(hold: true),
                      onLongPressEnd: (_) {
                        if (_holding) _finishRecording(send: true);
                      },
                      child: IconButton(
                        key: const Key('voice-record'),
                        onPressed: _finishing
                            ? null
                            : () => _startRecording(hold: false),
                        icon: const Icon(Icons.mic_none),
                        tooltip: l10n.voiceRecord,
                      ),
                    ),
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

/// A group message from an account the viewer blocked, collapsed until they ask to see it.
class _BlockedMessageRow extends StatelessWidget {
  const _BlockedMessageRow({super.key, required this.onShow});

  final VoidCallback onShow;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(
        horizontal: Space.x12,
        vertical: Space.x2,
      ),
      child: Align(
        alignment: AlignmentDirectional.centerStart,
        child: Container(
          padding: const EdgeInsetsDirectional.only(start: Space.x12),
          decoration: BoxDecoration(
            border: Border.all(color: colors.border),
            borderRadius: BorderRadius.circular(Radii.lg),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.block, size: 14, color: colors.textSubtle),
              const SizedBox(width: Space.x6),
              Flexible(
                child: Text(
                  l10n.messagesFromBlockedAccount,
                  style: TextStyle(fontSize: 12, color: colors.textSubtle),
                ),
              ),
              // Its own node with the full sentence ("Show this message from…"), and the tap action kept.
              Semantics(
                container: true,
                button: true,
                label: l10n.messagesFromBlockedShowLabel,
                onTap: onShow,
                excludeSemantics: true,
                child: TextButton(
                  key: const Key('blocked-message-show'),
                  onPressed: onShow,
                  style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                  child: Text(l10n.messagesFromBlockedShow),
                ),
              ),
            ],
          ),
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
    this.onManualReplay,
    this.previousAttachment = false,
    this.queued = false,
    this.outgoing,
    this.onCancelUpload,
    this.onOpenMedia,
    this.onOpenDocument,
  });

  final Message message;
  final String viewerId;
  final bool isGroup;
  final VoidCallback onLongPress;
  final VoidCallback onRetry;
  final VoidCallback? onManualReplay;
  final bool previousAttachment;

  /// Waiting in the outbox for a connection, as opposed to in flight.
  final bool queued;

  /// Set while this bubble's photo or video is still on its way out.
  final OutgoingMedia? outgoing;
  final VoidCallback? onCancelUpload;
  final void Function(int index)? onOpenMedia;
  final VoidCallback? onOpenDocument;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    final pending = outgoing;
    final isOwn = message.senderId == viewerId;
    final status = message.resolvedStatus(viewerId: viewerId);
    final failed = status == MessageStatus.failed;

    if (message.deletedForEveryone) {
      return Padding(
        padding: const EdgeInsets.symmetric(
          horizontal: Space.x16,
          vertical: Space.x4,
        ),
        child: Align(
          alignment: isOwn
              ? AlignmentDirectional.centerEnd
              : AlignmentDirectional.centerStart,
          child: Text(
            l10n.messagesRemoved,
            style: TextStyle(
              color: colors.textSubtle,
              fontSize: 12,
              fontStyle: FontStyle.italic,
            ),
          ),
        ),
      );
    }

    return Padding(
      padding: const EdgeInsets.symmetric(
        horizontal: Space.x12,
        vertical: Space.x2,
      ),
      child: Row(
        mainAxisAlignment: isOwn
            ? MainAxisAlignment.end
            : MainAxisAlignment.start,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          if (!isOwn && isGroup) ...[
            Avatar(
              label: message.senderTitle,
              seed: message.senderId,
              size: 26,
            ),
            const SizedBox(width: Space.x6),
          ],
          Flexible(
            child: GestureDetector(
              onLongPress: onLongPress,
              child: Container(
                constraints: BoxConstraints(
                  maxWidth: MediaQuery.of(context).size.width * 0.75,
                ),
                padding: const EdgeInsets.symmetric(
                  horizontal: Space.x12,
                  vertical: Space.x8,
                ),
                decoration: BoxDecoration(
                  color: failed
                      ? colors.dangerSubtle
                      : isOwn
                      ? colors.accentSubtle
                      : colors.surfaceSunken,
                  // Directional, so the "tail" corner follows the sender's side in a right-to-left layout.
                  borderRadius: BorderRadiusDirectional.only(
                    topStart: const Radius.circular(Radii.lg),
                    topEnd: const Radius.circular(Radii.lg),
                    bottomStart: Radius.circular(isOwn ? Radii.lg : Radii.sm),
                    bottomEnd: Radius.circular(isOwn ? Radii.sm : Radii.lg),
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
                        margin: const EdgeInsetsDirectional.only(
                          bottom: Space.x6,
                        ),
                        padding: const EdgeInsets.all(Space.x6),
                        decoration: BoxDecoration(
                          color: colors.surface,
                          borderRadius: BorderRadius.circular(Radii.sm),
                        ),
                        child: Text(
                          message.replyPreview!,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 11,
                            color: colors.textMuted,
                          ),
                        ),
                      ),
                    if (message.isStoryReply)
                      _StoryReplyTag(message: message, isOwn: isOwn),
                    if (message.forwarded)
                      Padding(
                        padding: const EdgeInsetsDirectional.only(
                          bottom: Space.x4,
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(
                              Icons.forward,
                              size: 12,
                              color: colors.textSubtle,
                            ),
                            const SizedBox(width: Space.x4),
                            Text(
                              l10n.forwardedLabel,
                              style: TextStyle(
                                fontSize: 11,
                                color: colors.textSubtle,
                                fontStyle: FontStyle.italic,
                              ),
                            ),
                          ],
                        ),
                      ),
                    if (pending != null)
                      Padding(
                        padding: const EdgeInsetsDirectional.only(
                          bottom: Space.x6,
                        ),
                        child: _OutgoingAttachment(
                          outgoing: pending,
                          onCancel: onCancelUpload,
                          onReview: onRetry,
                          onManualReplay: onManualReplay,
                        ),
                      )
                    else if (message.kind == 'DOCUMENT' ||
                        message.media.any((asset) => asset.kind == 'DOCUMENT'))
                      MessageDocumentCard(
                        message: message,
                        apiBaseUrl: Environment.apiBaseUrl,
                        onOpen: onOpenDocument,
                      )
                    else if (message.isVoiceNote && message.media.isNotEmpty)
                      Padding(
                        padding: const EdgeInsetsDirectional.only(
                          bottom: Space.x4,
                        ),
                        child: VoiceNotePlayer(asset: message.media.first),
                      )
                    else if (message.media.isNotEmpty)
                      Padding(
                        padding: const EdgeInsetsDirectional.only(
                          bottom: Space.x6,
                        ),
                        child: SizedBox(
                          width: 220,
                          child: PostMediaGrid(
                            media: message.media,
                            heroTagPrefix: 'msg-${message.id}',
                            onTap: onOpenMedia,
                          ),
                        ),
                      ),
                    if (message.body.isNotEmpty)
                      Text(
                        message.body,
                        style: const TextStyle(fontSize: 14, height: 1.35),
                      ),
                    const SizedBox(height: 2),
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        if (!message.fromBlockedAccount &&
                            (message.isOptimistic ||
                                message.recordedSentAt != null))
                          Text(
                            relativeTimeOf(
                              context,
                              message.isOptimistic
                                  ? message.sentAt
                                  : message.recordedSentAt,
                            ),
                            style: TextStyle(
                              fontSize: 10,
                              color: colors.textSubtle,
                            ),
                          ),
                        if (message.editedFlag) ...[
                          const SizedBox(width: Space.x4),
                          Text(
                            l10n.postEditedSuffix,
                            style: TextStyle(
                              fontSize: 10,
                              color: colors.textSubtle,
                            ),
                          ),
                        ],
                        if (isOwn) ...[
                          const SizedBox(width: Space.x4),
                          _statusIcon(context, status),
                        ],
                      ],
                    ),
                    if (queued && isOwn)
                      Padding(
                        padding: const EdgeInsetsDirectional.only(
                          top: Space.x4,
                        ),
                        child: Semantics(
                          liveRegion: true,
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(
                                Icons.schedule,
                                size: 11,
                                color: colors.textSubtle,
                              ),
                              const SizedBox(width: Space.x4),
                              Flexible(
                                child: Text(
                                  l10n.messagesQueuedOffline,
                                  key: const Key('message-queued'),
                                  style: TextStyle(
                                    fontSize: 11,
                                    color: colors.textSubtle,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    // An attachment's failure and retry are shown inside its own progress row.
                    if (previousAttachment)
                      Text(
                        l10n.messagesPreviousAttachment,
                        style: TextStyle(
                          fontSize: 11,
                          color: colors.textSubtle,
                        ),
                      ),
                    if (failed && pending == null)
                      Padding(
                        padding: const EdgeInsetsDirectional.only(
                          top: Space.x4,
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              l10n.messagesSendUnconfirmed,
                              style: TextStyle(
                                fontSize: 11,
                                color: colors.danger,
                              ),
                            ),
                            const SizedBox(width: Space.x8),
                            TextButton(
                              onPressed: onRetry,
                              style: TextButton.styleFrom(
                                visualDensity: VisualDensity.compact,
                                minimumSize: const Size(0, 28),
                                padding: const EdgeInsets.symmetric(
                                  horizontal: Space.x8,
                                ),
                              ),
                              child: Text(
                                l10n.messagesReviewConversation,
                                style: const TextStyle(fontSize: 11),
                              ),
                            ),
                          ],
                        ),
                      ),
                    if (failed && pending == null && onManualReplay != null)
                      TextButton(
                        onPressed: onManualReplay,
                        child: Text(l10n.messagesRetrySameMessage),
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
      MessageStatus.sending => SizedBox(
        width: 9,
        height: 9,
        child: CircularProgressIndicator(
          strokeWidth: 1.2,
          color: colors.textSubtle,
        ),
      ),
      MessageStatus.sent => Icon(
        Icons.check,
        size: 11,
        color: colors.textSubtle,
      ),
      MessageStatus.delivered => Icon(
        Icons.done_all,
        size: 11,
        color: colors.textSubtle,
      ),
      MessageStatus.read => Icon(
        Icons.done_all,
        size: 11,
        color: colors.accent,
      ),
      MessageStatus.failed => Icon(
        Icons.error_outline,
        size: 11,
        color: colors.danger,
      ),
    };
  }
}

/// The local preview and progress of a photo or video message still on its way out.
class _OutgoingAttachment extends StatelessWidget {
  const _OutgoingAttachment({
    required this.outgoing,
    this.onCancel,
    required this.onReview,
    this.onManualReplay,
  });

  final OutgoingMedia outgoing;
  final VoidCallback? onCancel;
  final VoidCallback onReview;
  final VoidCallback? onManualReplay;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final bytes = outgoing.bytes;
    final label = switch (outgoing.stage) {
      OutgoingStage.uploading =>
        outgoing.phase == UploadPhase.finalising
            ? l10n.composerProcessing
            : l10n.composerUploading,
      OutgoingStage.sending => l10n.messagesSendingAttachment,
      OutgoingStage.uploadFailed => l10n.composerUploadFailed,
      OutgoingStage.sendFailed => l10n.messagesSendUnconfirmed,
      OutgoingStage.sent => l10n.messagesDelivered,
      OutgoingStage.cancelled => l10n.composerUploadCancelled,
    };
    return SizedBox(
      width: 220,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          ClipRRect(
            borderRadius: BorderRadius.circular(Radii.md),
            child: outgoing.isAudio
                ? Container(
                    height: 48,
                    width: 220,
                    color: colors.surface,
                    padding: const EdgeInsetsDirectional.symmetric(
                      horizontal: Space.x12,
                    ),
                    child: Row(
                      children: [
                        Icon(
                          Icons.mic,
                          color: colors.accent,
                          semanticLabel: l10n.voiceNote,
                        ),
                        const SizedBox(width: Space.x8),
                        Text(
                          outgoing.audioDuration == null
                              ? l10n.voiceNote
                              : formatVoiceDuration(outgoing.audioDuration!),
                          style: TextStyle(
                            color: colors.textMuted,
                            fontSize: 12,
                          ),
                        ),
                      ],
                    ),
                  )
                : bytes != null
                ? Image.memory(
                    bytes,
                    height: 160,
                    width: 220,
                    fit: BoxFit.cover,
                    gaplessPlayback: true,
                  )
                : outgoing.isGif
                // A provider GIF has no local bytes; the server's copy replaces this once it is sent.
                ? Container(
                    key: const Key('outgoing-gif'),
                    height: 120,
                    width: 220,
                    color: colors.surface,
                    child: Icon(
                      Icons.gif_box_outlined,
                      color: colors.textMuted,
                      semanticLabel: l10n.composerGifBadge,
                    ),
                  )
                : Container(
                    height: 120,
                    width: 220,
                    color: colors.surface,
                    child: Icon(
                      Icons.movie_outlined,
                      color: colors.textMuted,
                      semanticLabel: l10n.composerVideoLabel,
                    ),
                  ),
          ),
          const SizedBox(height: Space.x6),
          UploadProgressRow(
            label: label,
            // Sending is a single request with no byte progress; a full bar reads as "almost there".
            fraction: outgoing.stage == OutgoingStage.sending
                ? 1
                : outgoing.fraction,
            error: outgoing.failed
                ? (outgoing.error?.isNotEmpty == true ? outgoing.error : label)
                : null,
            onRetry: outgoing.stage == OutgoingStage.uploadFailed
                ? outgoing.retry
                : null,
            onCancel:
                outgoing.stage == OutgoingStage.sending ||
                    outgoing.stage == OutgoingStage.sendFailed
                ? null
                : onCancel,
          ),
          if (outgoing.stage == OutgoingStage.sendFailed)
            TextButton(
              onPressed: onReview,
              child: Text(l10n.messagesReviewConversation),
            ),
          if (outgoing.stage == OutgoingStage.sendFailed &&
              onManualReplay != null)
            TextButton(
              onPressed: onManualReplay,
              child: Text(l10n.messagesRetrySameMessage),
            ),
        ],
      ),
    );
  }
}

/// A content type from a file name, for pickers that do not report one.
String imageContentTypeFor(String name) {
  final lower = name.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.heic')) return 'image/heic';
  return 'image/jpeg';
}

/// A photo (bytes) or a video (file) chosen to send.
class PickedAttachment {
  const PickedAttachment({this.bytes, this.video, required this.contentType});

  final Uint8List? bytes;
  final PickedVideo? video;
  final String contentType;
}

/// The "Replied to your story" line on a `STORY_REPLY` bubble.
///
/// Tappable when the message still names a story: it opens that one frame, and the story gate decides whether
/// the reader may still watch it (expired, deleted or no longer shared answers "unavailable" there). No
/// preview of the frame is fetched here — the id is all the message carries, by design.
class _StoryReplyTag extends StatelessWidget {
  const _StoryReplyTag({required this.message, required this.isOwn});

  final Message message;
  final bool isOwn;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    final label = isOwn
        ? l10n.messagesYouRepliedToStory
        : l10n.messagesRepliedToYourStory;
    final storyId = message.storyId;
    final row = Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(Icons.auto_stories_outlined, size: 12, color: colors.textSubtle),
        const SizedBox(width: Space.x4),
        Flexible(
          child: Text(
            label,
            style: TextStyle(
              fontSize: 11,
              color: colors.textSubtle,
              fontStyle: FontStyle.italic,
            ),
          ),
        ),
      ],
    );
    return Padding(
      padding: const EdgeInsetsDirectional.only(bottom: Space.x4),
      child: storyId == null
          ? row
          : Semantics(
              button: true,
              label: l10n.messagesOpenRepliedStory,
              excludeSemantics: true,
              child: InkWell(
                onTap: () => context.push(
                  '/stories/view/${Uri.encodeComponent(storyId)}',
                ),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: 32),
                  child: Align(
                    alignment: AlignmentDirectional.centerStart,
                    widthFactor: 1,
                    child: row,
                  ),
                ),
              ),
            ),
    );
  }
}
