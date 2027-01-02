import 'dart:async';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/system_share.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/conversation.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/tokens.dart';

final _uuid = RegExp(
  r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
);
bool isPostMessageShareId(String id) => _uuid.hasMatch(id);

/// Send only the canonical web link through the same current-user text
/// message path as the inbox. The recipient's post read applies its own
/// audience gate. No composer draft, caption or attachment is consumed.
class PostMessageShareSheet extends StatefulWidget {
  const PostMessageShareSheet({
    super.key,
    required this.services,
    required this.owner,
    required this.epoch,
    required this.session,
    required this.postId,
    required this.sourceCurrent,
  });

  final Services services;
  final String owner, postId;
  final int epoch, session;
  final bool Function() sourceCurrent;

  @override
  State<PostMessageShareSheet> createState() => _PostMessageShareSheetState();
}

class _PostMessageShareSheetState extends State<PostMessageShareSheet> {
  late final String _link = postWebUri(widget.postId).toString();
  Services get _services => widget.services;
  List<Conversation>? _rows;
  Conversation? _selection;
  Object? _error;
  bool _retired = false, _sending = false, _review = false, _sent = false;
  StreamSubscription<void>? _credentials;

  bool get _current =>
      mounted &&
      !_retired &&
      widget.sourceCurrent() &&
      _services.api.hasSession &&
      _services.session.status == AuthStatus.signedIn &&
      _services.session.isValidated &&
      _services.session.profileCacheOwner == widget.owner &&
      _services.api.credentialEpoch == widget.epoch &&
      _services.api.sessionGeneration == widget.session;

  bool _eligible(Conversation row) {
    if (!_uuid.hasMatch(row.id) ||
        (row.type != 'DIRECT' && row.type != 'GROUP') ||
        !row.readOnlyKnown ||
        row.readOnly ||
        row.isIncomingRequest ||
        (row.ownRole != 'ADMIN' && row.ownRole != 'MEMBER') ||
        !row.participants.any((p) => p.userId == widget.owner && !p.left)) {
      return false;
    }
    if (row.isGroup) return row.title?.trim().isNotEmpty ?? false;
    final others = row.participants
        .where((p) => p.userId != widget.owner && !p.left)
        .toList();
    return others.length == 1 &&
        _uuid.hasMatch(others.single.userId) &&
        (others.single.handle?.trim().isNotEmpty == true ||
            others.single.displayName?.trim().isNotEmpty == true);
  }

  String? _subtitle(Conversation row) {
    if (!row.isGroup) {
      final handle = row.counterpart(viewerId: widget.owner)?.handle;
      return handle == null || handle.isEmpty ? null : '@$handle';
    }
    final names = row.participants
        .where(
          (p) =>
              p.userId != widget.owner &&
              !p.left &&
              ((p.handle?.isNotEmpty ?? false) ||
                  (p.displayName?.isNotEmpty ?? false)),
        )
        .map((p) => p.title)
        .take(3)
        .join(', ');
    return names.isEmpty ? null : names;
  }

  bool _hasReview(String id) => _services.outbox
      .failedMessagesFor(id)
      .any(
        (entry) =>
            entry.body == _link &&
            entry.replyToMessageId == null &&
            entry.mediaAssetId == null,
      );

  @override
  void initState() {
    super.initState();
    _services.session.addListener(_scopeChanged);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
    _load();
  }

  void _scopeChanged() {
    if (!mounted || _current || _retired) return;
    // Retire immediately; redraw after the current frame if this listener
    // runs while the parent replaces the route.
    _retired = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) setState(() {});
    });
    WidgetsBinding.instance.ensureVisualUpdate();
  }

  @override
  void dispose() {
    _services.session.removeListener(_scopeChanged);
    _credentials?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    if (!_current) return;
    setState(() {
      _rows = null;
      _selection = null;
      _error = null;
    });
    try {
      final rows = await _services.messages.recentShareTargetsExact();
      if (!_current) return;
      setState(() => _rows = rows.where(_eligible).toList());
    } catch (error) {
      if (_current) setState(() => _error = error);
    }
  }

  Future<void> _send() async {
    final selected = _selection;
    if (!_current ||
        _sending ||
        _sent ||
        _review ||
        selected == null ||
        !(_rows?.any((r) => identical(r, selected)) ?? false)) {
      return;
    }
    if (_hasReview(selected.id)) {
      setState(() => _review = true);
      return;
    }
    setState(() {
      _sending = true;
      _error = null;
    });
    var attempted = false;
    try {
      final now = await _services.messages.ownedDetails(
        selected.id,
        fresh: true,
      );
      if (!_current) return;
      if (!_eligible(now) ||
          now.id != selected.id ||
          now.type != selected.type ||
          (!now.isGroup &&
              now.counterpart(viewerId: widget.owner)?.userId !=
                  selected.counterpart(viewerId: widget.owner)?.userId) ||
          now.displayTitle(viewerId: widget.owner) !=
              selected.displayTitle(viewerId: widget.owner)) {
        throw StateError('Conversation changed');
      }
      // Recheck after the asynchronous current conversation receipt.
      if (_hasReview(now.id)) {
        setState(() => _review = true);
        return;
      }
      final clientId =
          'share-${DateTime.now().microsecondsSinceEpoch}-${Random.secure().nextInt(1 << 32)}';
      attempted = true;
      // Persist the normal immutable owner-scoped review marker before
      // dispatch. Leave it review-only even on an ambiguous failure; this
      // entry never opts in to automatic or explicit replay here.
      await _services.outbox.rememberMessageForReview(
        conversationId: now.id,
        body: _link,
        clientId: clientId,
      );
      if (!_current) return;
      final receipt = await _services.messages.send(
        now.id,
        body: _link,
        clientId: clientId,
        requireTextReceipt: true,
      );
      if (!_current) return;
      await _services.outbox.reconcileMessage(receipt);
      if (_current) setState(() => _sent = true);
    } catch (error) {
      if (_current) {
        setState(() {
          _review = attempted;
          if (!attempted) _error = error;
        });
      }
    } finally {
      if (_current) setState(() => _sending = false);
    }
  }

  void _openConversation() {
    if (!_current || _selection == null || !_review) return;
    final router = GoRouter.maybeOf(context);
    if (router == null) return;
    final path = '/messages/${Uri.encodeComponent(_selection!.id)}';
    Navigator.of(context).pop();
    router.push(path);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * .8,
        ),
        child: ListView(
          shrinkWrap: true,
          padding: const EdgeInsets.all(Space.x16),
          children: [
            Text(
              l10n.postMessageShareTitle,
              style: Theme.of(context).textTheme.titleLarge,
            ),
            if (!_current)
              Text(l10n.deleteAccountScreenSessionChanged)
            else if (_sent)
              Text(l10n.postMessageShareSent)
            else if (_review) ...[
              Text(l10n.messagesDocumentSendReview),
              TextButton(
                onPressed: _openConversation,
                child: Text(l10n.messagesReviewConversation),
              ),
            ] else ...[
              Text(l10n.postMessageShareBody),
              const SizedBox(height: Space.x8),
              if (_error != null) ...[
                Text(l10n.postMessageShareUnavailable),
                TextButton(
                  onPressed: _sending ? null : _load,
                  child: Text(l10n.actionRetry),
                ),
              ] else if (_rows == null)
                const Center(child: CircularProgressIndicator())
              else ...[
                Text(l10n.postMessageShareRecent),
                if (_rows!.isEmpty) Text(l10n.postMessageShareEmpty),
                for (final row in _rows!)
                  ListTile(
                    key: Key('post-message-share-${row.id}'),
                    title: Text(row.displayTitle(viewerId: widget.owner)),
                    subtitle: _subtitle(row) == null
                        ? null
                        : Text(_subtitle(row)!),
                    selected: identical(_selection, row),
                    trailing: identical(_selection, row)
                        ? const Icon(Icons.check_circle)
                        : null,
                    onTap: _sending
                        ? null
                        : () {
                            if (_current) setState(() => _selection = row);
                          },
                  ),
              ],
              if (_sending)
                const Center(child: CircularProgressIndicator())
              else
                FilledButton(
                  key: const Key('post-message-share-send'),
                  onPressed: _selection == null || _error != null
                      ? null
                      : _send,
                  child: Text(l10n.actionSend),
                ),
            ],
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: Text(l10n.actionClose),
            ),
          ],
        ),
      ),
    );
  }
}
