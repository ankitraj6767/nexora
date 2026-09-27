import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/message.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// The message-request queue: first messages from people the viewer has no relationship with.
///
/// Two properties are stated on screen because they are the safety design and a user has to understand
/// them to make a choice:
///
///  - the sender **cannot tell** whether a request was read, declined or ignored;
///  - declining is **permanent**, so it is confirmed rather than one tap.
class MessageRequestsScreen extends StatefulWidget {
  const MessageRequestsScreen({super.key});

  @override
  State<MessageRequestsScreen> createState() => _MessageRequestsScreenState();
}

class _MessageRequestsScreenState extends State<MessageRequestsScreen> {
  List<MessageRequest> _requests = const [];
  Object? _error;
  bool _loading = true;
  final _busy = <String>{};

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final requests = await NexoraScope.of(context).messages.requests();
      if (!mounted) return;
      setState(() {
        _requests = requests;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _accept(MessageRequest request) async {
    setState(() => _busy.add(request.requestId));
    final services = NexoraScope.of(context);
    try {
      await services.messages.acceptRequest(request.requestId);
      if (!mounted) return;
      setState(() => _requests = _requests.where((r) => r.requestId != request.requestId).toList());
      // Accepting releases the held backlog, so going straight to the conversation is what the user
      // wanted when they accepted.
      context.push('/messages/${request.conversationId}');
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy.remove(request.requestId));
    }
  }

  Future<void> _decline(MessageRequest request) async {
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: l10n.messageRequestsDeclineTitle,
      message: l10n.messageRequestsDeclineBody,
      confirmLabel: l10n.requestsDecline,
      cancelLabel: l10n.actionCancel,
    );
    if (!ok || !mounted) return;

    setState(() => _busy.add(request.requestId));
    try {
      await NexoraScope.of(context).messages.declineRequest(request.requestId);
      if (!mounted) return;
      setState(() => _requests = _requests.where((r) => r.requestId != request.requestId).toList());
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy.remove(request.requestId));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.messagesRequests)),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : _requests.isEmpty
                  ? EmptyStateView(
                      title: l10n.communityModerationRequestsEmptyTitle,
                      message: l10n.messageRequestsEmptyBody,
                      icon: Icons.mark_email_read_outlined,
                    )
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(
                        children: [
                          NoticeBanner(
                            message: l10n.messagesRequestExplainer,
                            icon: Icons.lock_outline,
                          ),
                          for (final request in _requests)
                            Container(
                              padding: const EdgeInsets.all(Space.x16),
                              decoration: BoxDecoration(
                                border: Border(bottom: BorderSide(color: colors.border)),
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Row(
                                    children: [
                                      Avatar(label: request.title, seed: request.senderId),
                                      const SizedBox(width: Space.x12),
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Text(
                                              request.title,
                                              style: const TextStyle(
                                                  fontWeight: FontWeight.w600, fontSize: 14),
                                              overflow: TextOverflow.ellipsis,
                                            ),
                                            Text(
                                              [
                                                if (request.senderHandle != null)
                                                  '@${request.senderHandle}',
                                                relativeTime(request.createdAt),
                                                if (request.messageCount > 1)
                                                  l10n.messageRequestsCount(request.messageCount),
                                              ].where((part) => part.isNotEmpty).join(' · '),
                                              style: TextStyle(
                                                  color: colors.textMuted, fontSize: 12),
                                              overflow: TextOverflow.ellipsis,
                                            ),
                                          ],
                                        ),
                                      ),
                                    ],
                                  ),
                                  if (request.preview != null && request.preview!.isNotEmpty) ...[
                                    const SizedBox(height: Space.x12),
                                    Container(
                                      width: double.infinity,
                                      padding: const EdgeInsets.all(Space.x12),
                                      decoration: BoxDecoration(
                                        color: colors.surfaceSunken,
                                        borderRadius: BorderRadius.circular(Radii.md),
                                      ),
                                      child: Text(
                                        request.preview!,
                                        maxLines: 4,
                                        overflow: TextOverflow.ellipsis,
                                        style: const TextStyle(fontSize: 13, height: 1.4),
                                      ),
                                    ),
                                  ],
                                  const SizedBox(height: Space.x12),
                                  if (_busy.contains(request.requestId))
                                    const Center(
                                      child: SizedBox(
                                          width: 18,
                                          height: 18,
                                          child: CircularProgressIndicator(strokeWidth: 2)),
                                    )
                                  else
                                    Row(
                                      children: [
                                        Expanded(
                                          child: FilledButton(
                                            onPressed: () => _accept(request),
                                            child: Text(l10n.requestsAccept),
                                          ),
                                        ),
                                        const SizedBox(width: Space.x8),
                                        Expanded(
                                          child: OutlinedButton(
                                            onPressed: () => _decline(request),
                                            child: Text(l10n.requestsDecline),
                                          ),
                                        ),
                                      ],
                                    ),
                                ],
                              ),
                            ),
                          const SizedBox(height: Space.x24),
                        ],
                      ),
                    ),
    );
  }
}
