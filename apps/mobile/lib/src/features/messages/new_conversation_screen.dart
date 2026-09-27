import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/search.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// Starts a direct conversation, or creates a group.
///
/// Selecting one person opens a **direct** conversation, which is idempotent from either side — the same
/// two people always land in the same thread rather than accumulating parallel ones. Selecting two or
/// more requires a title and creates a group.
class NewConversationScreen extends StatefulWidget {
  const NewConversationScreen({super.key});

  @override
  State<NewConversationScreen> createState() => _NewConversationScreenState();
}

class _NewConversationScreenState extends State<NewConversationScreen> {
  final _query = TextEditingController();
  final _title = TextEditingController();
  final _selected = <String, SearchResult>{};

  List<SearchResult> _results = const [];
  bool _searching = false;
  bool _creating = false;
  Timer? _debounce;

  @override
  void dispose() {
    _debounce?.cancel();
    _query.dispose();
    _title.dispose();
    super.dispose();
  }

  void _onQueryChanged(String value) {
    _debounce?.cancel();
    if (value.trim().length < 2) {
      setState(() => _results = const []);
      return;
    }
    // Debounced rather than per-keystroke: the suggest endpoint is rate limited, and a request per
    // character would spend the budget before the user finishes a name.
    _debounce = Timer(const Duration(milliseconds: 300), () => _search(value.trim()));
  }

  Future<void> _search(String query) async {
    setState(() => _searching = true);
    try {
      final results = await NexoraScope.of(context).discovery.suggestUsers(query, limit: 20);
      if (!mounted) return;
      setState(() {
        _results = results;
        _searching = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _searching = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _start() async {
    if (_selected.isEmpty || _creating) return;
    setState(() => _creating = true);
    final services = NexoraScope.of(context);
    final l10n = L10n.of(context);

    try {
      if (_selected.length == 1) {
        final conversation = await services.messages.openDirect(_selected.values.first.id);
        if (!mounted) return;
        context.pushReplacement('/messages/${conversation.id}');
        return;
      }

      final title = _title.text.trim();
      if (title.isEmpty) {
        setState(() => _creating = false);
        showMessage(context, l10n.newConversationNameRequired, isError: true);
        return;
      }
      final conversation = await services.messages.createGroup(
        title: title,
        userIds: _selected.keys.toList(growable: false),
      );
      if (!mounted) return;
      context.pushReplacement('/messages/${conversation.id}');
    } catch (error) {
      if (!mounted) return;
      setState(() => _creating = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final isGroup = _selected.length > 1;

    return Scaffold
      (appBar: AppBar(
        title: Text(l10n.messagesNewConversation),
        actions: [
          Padding(
            padding: const EdgeInsets.all(Space.x8),
            child: FilledButton(
              onPressed: _selected.isEmpty || _creating ? null : _start,
              style: FilledButton.styleFrom(minimumSize: const Size(64, 36)),
              child: _creating
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                    )
                  : Text(isGroup ? l10n.communityCreateSubmit : l10n.newConversationStart),
            ),
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.all(Space.x12),
            child: TextField(
              controller: _query,
              autofocus: true,
              onChanged: _onQueryChanged,
              decoration: InputDecoration(
                hintText: l10n.newConversationSearchHint,
                prefixIcon: const Icon(Icons.search),
                isDense: true,
                suffixIcon: _searching
                    ? const Padding(
                        padding: EdgeInsets.all(Space.x12),
                        child: SizedBox(
                            width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
                      )
                    : null,
              ),
            ),
          ),
          if (_selected.isNotEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: Space.x12),
              child: Wrap(
                spacing: Space.x6,
                runSpacing: Space.x6,
                children: [
                  for (final entry in _selected.entries)
                    Chip(
                      label: Text(entry.value.title, style: const TextStyle(fontSize: 12)),
                      onDeleted: () => setState(() => _selected.remove(entry.key)),
                      visualDensity: VisualDensity.compact,
                    ),
                ],
              ),
            ),
          if (isGroup)
            Padding(
              padding: const EdgeInsets.all(Space.x12),
              child: TextField(
                controller: _title,
                maxLength: 80,
                decoration: InputDecoration(
                  labelText: l10n.groupDetailsNameTitle,
                  counterText: '',
                  isDense: true,
                ),
                onChanged: (_) => setState(() {}),
              ),
            ),
          Divider(color: colors.border, height: 1),
          Expanded(
            child: _results.isEmpty
                ? EmptyStateView(
                    title: _query.text.trim().length < 2
                        ? l10n.newConversationPromptTitle
                        : l10n.communityListNoMatchesTitle,
                    message: _query.text.trim().length < 2
                        ? l10n.newConversationPromptBody
                        : l10n.newConversationNoMatchesBody,
                    icon: Icons.person_search_outlined,
                  )
                : ListView.builder(
                    itemCount: _results.length,
                    itemBuilder: (context, index) {
                      final person = _results[index];
                      final selected = _selected.containsKey(person.id);
                      return CheckboxListTile(
                        value: selected,
                        onChanged: (_) => setState(() {
                          if (selected) {
                            _selected.remove(person.id);
                          } else {
                            _selected[person.id] = person;
                          }
                        }),
                        secondary: Avatar(label: person.title, seed: person.id),
                        title: Text(person.title, style: const TextStyle(fontSize: 14)),
                        subtitle: person.handle == null
                            ? null
                            : Text('@${person.handle}',
                                style: TextStyle(color: colors.textMuted, fontSize: 12)),
                        controlAffinity: ListTileControlAffinity.trailing,
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }
}
