import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/conversation.dart';
import '../../models/message.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// Most conversations one forward may reach (`MessageService.MAX_FORWARD_TARGETS`).
const int kForwardMaxTargets = 5;

/// Forwards [message] from [conversationId]: pick up to five conversations, then
/// `POST /conversations/{id}/messages/{messageId}/forward`.
///
/// Each target is an ordinary send server-side, so each can be refused on its own — a block, a declined
/// request, a rate limit — and the rest still go. The result says which went and which did not, in words
/// rather than codes. Attachments are referenced rather than copied, so a forward costs no upload.
Future<void> showForwardSheet(BuildContext context, {required String conversationId, required Message message}) =>
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (context) => _ForwardSheet(conversationId: conversationId, message: message),
    );

class _ForwardSheet extends StatefulWidget {
  const _ForwardSheet({required this.conversationId, required this.message});

  final String conversationId;
  final Message message;

  @override
  State<_ForwardSheet> createState() => _ForwardSheetState();
}

class _ForwardSheetState extends State<_ForwardSheet> {
  final _filter = TextEditingController();
  List<Conversation>? _conversations;
  Object? _error;
  final List<String> _chosen = [];
  bool _sending = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _filter.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final inbox = await NexoraScope.of(context).messages.inbox(limit: 50);
      if (!mounted) return;
      setState(() {
        // Not the conversation it came from, and not a pending request: forwarding into a thread the
        // viewer has not accepted would be a way round the request.
        _conversations =
            inbox.where((c) => c.id != widget.conversationId && !c.isRequest).toList(growable: false);
      });
    } catch (error) {
      if (mounted) setState(() => _error = error);
    }
  }

  void _toggle(String id) {
    setState(() {
      if (!_chosen.remove(id) && _chosen.length < kForwardMaxTargets) _chosen.add(id);
    });
  }

  Future<void> _send() async {
    if (_chosen.isEmpty) return;
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    final viewerId = services.session.me?.userId;
    final titles = {
      for (final c in _conversations ?? const <Conversation>[]) c.id: c.displayTitle(viewerId: viewerId),
    };
    setState(() => _sending = true);
    try {
      final outcomes = await services.messages.forward(
        widget.conversationId,
        widget.message.id,
        targetConversationIds: List.of(_chosen),
      );
      if (!mounted) return;
      final refused = outcomes.where((o) => !o.sent).toList();
      final sent = outcomes.length - refused.length;
      Navigator.of(context).pop();
      if (refused.isEmpty) {
        showMessage(context, l10n.forwardSent(sent));
      } else {
        final names = refused
            .map((o) => '${titles[o.conversationId] ?? l10n.navMessages}: ${_reason(l10n, o.errorCode)}')
            .join('\n');
        showMessage(context, l10n.forwardPartial(sent, names), isError: sent == 0);
      }
      // `message_forwarded` is not in the server's registry; a forward is a message sent to each target.
      for (final outcome in outcomes.where((o) => o.sent)) {
        services.analytics.record('message_sent', properties: {
          'conversationId': outcome.conversationId,
          'kind': 'FORWARD',
          'hasAttachment': false,
          'viaWebsocket': false,
          'queuedOffline': false,
        });
      }
    } catch (error) {
      if (!mounted) return;
      setState(() => _sending = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  static String _reason(L10n l10n, String? code) => switch (code) {
        'MESSAGE_NOT_PERMITTED' => l10n.forwardRefusedNotPermitted,
        'RATE_LIMITED' => l10n.forwardRefusedRateLimited,
        'CONVERSATION_NOT_FOUND' => l10n.forwardRefusedGone,
        _ => l10n.forwardRefusedOther,
      };

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final viewerId = NexoraScope.of(context).session.me?.userId;
    final query = _filter.text.trim().toLowerCase();
    final visible = (_conversations ?? const <Conversation>[])
        .where((c) => query.isEmpty || c.displayTitle(viewerId: viewerId).toLowerCase().contains(query))
        .toList(growable: false);

    return Padding(
      padding: EdgeInsetsDirectional.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.85),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x16, Space.x16, Space.x4),
                child: Semantics(
                  header: true,
                  child: Text(l10n.forwardTitle, style: Theme.of(context).textTheme.titleMedium),
                ),
              ),
              Padding(
                padding: const EdgeInsetsDirectional.symmetric(horizontal: Space.x16),
                child: Text(
                  l10n.forwardChosen(_chosen.length, kForwardMaxTargets),
                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                ),
              ),
              Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x8, Space.x16, Space.x8),
                child: TextField(
                  controller: _filter,
                  onChanged: (_) => setState(() {}),
                  decoration: InputDecoration(
                    hintText: l10n.forwardSearch,
                    prefixIcon: const Icon(Icons.search, size: 20),
                    isDense: true,
                  ),
                ),
              ),
              Flexible(
                child: _error != null
                    ? ErrorStateView(error: _error!, onRetry: _load)
                    : _conversations == null
                        ? const LoadingState()
                        : visible.isEmpty
                            ? EmptyStateView(
                                title: l10n.forwardEmptyTitle,
                                message: l10n.forwardEmptyBody,
                                icon: Icons.forum_outlined,
                              )
                            : RefreshIndicator(
                                onRefresh: _load,
                                child: ListView.builder(
                                  shrinkWrap: true,
                                  itemCount: visible.length,
                                  itemBuilder: (context, index) {
                                    final conversation = visible[index];
                                    final title = conversation.displayTitle(viewerId: viewerId);
                                    final chosen = _chosen.contains(conversation.id);
                                    final full = _chosen.length >= kForwardMaxTargets && !chosen;
                                    return CheckboxListTile(
                                      key: Key('forward-${conversation.id}'),
                                      value: chosen,
                                      minTileHeight: 56,
                                      onChanged: _sending || full ? null : (_) => _toggle(conversation.id),
                                      secondary: Avatar(label: title, seed: conversation.id, size: 36),
                                      title: Text(title, overflow: TextOverflow.ellipsis),
                                    );
                                  },
                                ),
                              ),
              ),
              Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x8, Space.x16, Space.x16),
                child: FilledButton.icon(
                  key: const Key('forward-send'),
                  onPressed: _sending || _chosen.isEmpty ? null : _send,
                  style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
                  icon: _sending
                      ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                      : const Icon(Icons.forward),
                  label: Text(l10n.forwardSend),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
