import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/cursor_page.dart';
import '../../models/message.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// Searches the text of the viewer's own messages (`GET /messages/search`).
///
/// Distinct from the inbox filter, which only narrows loaded conversations by name. What is findable is the
/// server's decision entirely — see `MessageService.search` — so this screen renders what comes back and pages by
/// the opaque cursor. A new query discards the old cursor: it is bound to the query it was issued for.
class MessageSearchScreen extends StatefulWidget {
  const MessageSearchScreen({super.key, this.initialQuery});

  final String? initialQuery;

  @override
  State<MessageSearchScreen> createState() => _MessageSearchScreenState();
}

class _MessageSearchScreenState extends State<MessageSearchScreen> {
  static const _maxQuery = 200;

  late final TextEditingController _input = TextEditingController(text: widget.initialQuery ?? '');
  String _query = '';
  CursorPage<Message>? _page;
  Object? _error;
  bool _loading = false;
  bool _loadingMore = false;

  /// Increments per search so a slow earlier response cannot overwrite a newer one.
  int _generation = 0;

  @override
  void initState() {
    super.initState();
    final initial = widget.initialQuery?.trim() ?? '';
    if (initial.isNotEmpty) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _search(initial));
    }
  }

  @override
  void dispose() {
    _input.dispose();
    super.dispose();
  }

  Future<void> _search(String raw) async {
    final query = raw.trim();
    if (query.isEmpty) return;
    final generation = ++_generation;
    setState(() {
      _query = query.length > _maxQuery ? query.substring(0, _maxQuery) : query;
      _loading = true;
      _error = null;
      _page = null;
    });
    try {
      final page = await NexoraScope.of(context).messages.search(_query);
      if (!mounted || generation != _generation) return;
      setState(() {
        _page = page;
        _loading = false;
      });
    } catch (error) {
      if (!mounted || generation != _generation) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _loadMore() async {
    final page = _page;
    if (page == null || !page.hasMore || _loadingMore) return;
    final generation = _generation;
    setState(() => _loadingMore = true);
    try {
      final next = await NexoraScope.of(context).messages.search(_query, cursor: page.nextCursor);
      if (!mounted || generation != _generation) return;
      setState(() {
        _page = page.merge(next);
        _loadingMore = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _loadingMore = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final page = _page;

    Widget body;
    if (_query.isEmpty) {
      body = EmptyStateView(
        title: l10n.messageSearchTitle,
        message: l10n.messageSearchHint,
        icon: Icons.manage_search,
      );
    } else if (_loading) {
      body = const LoadingState();
    } else if (_error != null) {
      body = ErrorStateView(error: _error!, onRetry: () => _search(_query));
    } else if (page == null || page.isEmpty) {
      body = EmptyStateView(
        title: l10n.emptySearchNoResults(_query),
        message: l10n.messageSearchNoMatches,
        icon: Icons.search_off,
      );
    } else {
      body = NotificationListener<ScrollNotification>(
        onNotification: (notification) {
          if (notification.metrics.extentAfter < 400) _loadMore();
          return false;
        },
        child: ListView.separated(
          itemCount: page.items.length + (page.hasMore ? 1 : 0),
          separatorBuilder: (_, _) => Divider(height: 1, color: colors.border),
          itemBuilder: (context, index) {
            if (index >= page.items.length) {
              return const Padding(
                padding: EdgeInsets.all(Space.x16),
                child: Center(
                  child: SizedBox(
                      width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)),
                ),
              );
            }
            final message = page.items[index];
            return ListTile(
              onTap: () => context.push('/messages/${message.conversationId}'),
              leading: Avatar(label: message.senderTitle, seed: message.senderId),
              title: Row(
                children: [
                  Expanded(
                    child: Text(message.senderTitle,
                        maxLines: 1, overflow: TextOverflow.ellipsis),
                  ),
                  const SizedBox(width: Space.x8),
                  Text(
                    relativeTimeOf(context, message.sentAt),
                    style: TextStyle(fontSize: 12, color: colors.textMuted),
                  ),
                ],
              ),
              subtitle: Text(
                message.body.isNotEmpty ? message.body : l10n.messageSearchMediaOnly,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
              ),
            );
          },
        ),
      );
    }

    return Scaffold(
      appBar: AppBar(
        title: TextField(
          key: const Key('message-search-input'),
          controller: _input,
          autofocus: widget.initialQuery == null,
          maxLength: _maxQuery,
          textInputAction: TextInputAction.search,
          onSubmitted: _search,
          decoration: InputDecoration(
            hintText: l10n.messageSearchPlaceholder,
            counterText: '',
            border: InputBorder.none,
          ),
        ),
        actions: [
          IconButton(
            onPressed: () => _search(_input.text),
            icon: const Icon(Icons.search),
            tooltip: l10n.messageSearchTitle,
          ),
        ],
      ),
      body: body,
    );
  }
}
