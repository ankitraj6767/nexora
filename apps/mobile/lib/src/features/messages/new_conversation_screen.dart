import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/search.dart';
import '../../models/conversation.dart';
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
  const NewConversationScreen({super.key, this.addToConversationId});
  final String? addToConversationId;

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
  late final Services _services;
  late final String? _owner;
  late final int _session;
  StreamSubscription<void>? _scopeChanges;
  bool _retired = false;
  int _searchGeneration = 0;
  bool _groupLoading = false;
  Object? _groupError;
  Conversation? _group;

  bool get _addMode => widget.addToConversationId != null;
  bool get _ownsScope => !_retired && _owner != null &&
      _owner == _services.session.profileCacheOwner &&
      _session == _services.api.sessionGeneration;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_retireScope);
    _scopeChanges = _services.api.credentialEpochChanges.listen((_) => _retireScope());
    if (_addMode) _loadGroup();
  }

  void _retireScope() {
    if (!mounted || _retired || _ownsScope) return;
    _retired = true;
    _debounce?.cancel();
    _searchGeneration++;
    setState(() {
      _query.clear();
      _title.clear();
      _selected.clear();
      _results = const [];
      _searching = false;
      _creating = false;
      _group = null;
    });
  }

  bool _canAdd(Conversation group) => group.id == widget.addToConversationId &&
      group.isGroup && group.isOwnAdmin && !group.isIncomingRequest;

  Future<void> _loadGroup() async {
    if (!_ownsScope || !_addMode) return;
    setState(() {
      _groupLoading = true;
      _groupError = null;
    });
    try {
      final group = await _services.messages.ownedDetails(widget.addToConversationId!);
      if (!mounted || !_ownsScope) return;
      if (!_canAdd(group)) throw StateError('Group membership is unavailable.');
      setState(() {
        _group = group;
        _groupLoading = false;
      });
    } catch (error) {
      if (!mounted || !_ownsScope) return;
      setState(() {
        _groupError = error;
        _groupLoading = false;
      });
    }
  }

  static final _nativeId = RegExp(r'^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$');
  bool _eligible(SearchResult person) => person.kind == 'USER' && _nativeId.hasMatch(person.id) && person.id != _owner &&
      !(_group?.participants.any((member) => member.userId == person.id && !member.left) ?? false);


  @override
  void dispose() {
    _debounce?.cancel();
    _scopeChanges?.cancel();
    _services.session.removeListener(_retireScope);
    _query.dispose();
    _title.dispose();
    super.dispose();
  }

  void _onQueryChanged(String value) {
    if (!_ownsScope || _creating || (_addMode && _group == null)) return;
    _debounce?.cancel();
    final generation = ++_searchGeneration;
    final query = value.trim();
    setState(() {
      _results = const [];
      _searching = query.length >= 2;
    });
    if (query.length < 2) return;
    _debounce = Timer(const Duration(milliseconds: 300), () => _search(query, generation));
  }

  Future<void> _search(String query, int generation) async {
    bool current() => mounted && _ownsScope && generation == _searchGeneration &&
        _query.text.trim() == query;
    if (!current()) return;
    try {
      final results = await _services.discovery.suggestUsers(query, limit: 20);
      if (!current()) return;
      setState(() {
        _results = results.where(_eligible).toList(growable: false);
        _searching = false;
      });
    } catch (error) {
      if (!mounted || !current()) return;
      setState(() => _searching = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _start() async {
    if (!_ownsScope || _selected.isEmpty || _creating || (_addMode && _group == null)) return;
    final memberIds = _selected.keys.toList(growable: false);
    final title = _title.text.trim();
    final l10n = L10n.of(context);
    if (!_addMode && memberIds.length > 1 && title.isEmpty) {
      showMessage(context, l10n.newConversationNameRequired, isError: true);
      return;
    }
    _debounce?.cancel();
    ++_searchGeneration;
    setState(() {
      _creating = true;
      _searching = false;
    });
    try {
      if (_addMode) {
        // Refresh the permission/membership snapshot before sending a group change.
        final group = await _services.messages.ownedDetails(widget.addToConversationId!);
        if (!mounted || !_ownsScope) return;
        if (!_canAdd(group)) throw StateError('Group membership is unavailable.');
        final existing = group.participants.where((p) => !p.left).map((p) => p.userId).toSet();
        final pending = memberIds.where((id) => !existing.contains(id) && id != _owner).toList();
        if (pending.isEmpty) {
          setState(() {
            _group = group;
            _selected.clear();
            _results = _results.where(_eligible).toList(growable: false);
            _creating = false;
          });
          return;
        }
        final receipt = await _services.messages.addMembers(group.id, pending);
        if (!mounted || !_ownsScope) return;
        context.pop(receipt);
        return;
      }
      if (memberIds.length == 1) {
        final conversation = await _services.messages.openDirect(memberIds.single);
        if (!mounted || !_ownsScope) return;
        context.pushReplacement(conversation.isIncomingRequest
            ? '/messages/requests' : '/messages/${conversation.id}');
        return;
      }
      final receipt = await _services.messages.createGroup(title: title, userIds: memberIds);
      if (!mounted || !_ownsScope) return;
      if (receipt.omittedMembers > 0) {
        showMessage(context, l10n.groupMembersOmitted(receipt.omittedMembers));
      }
      context.pushReplacement('/messages/${receipt.conversation.id}');
    } catch (error) {
      if (!mounted || !_ownsScope) return;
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
        title: Text(_addMode ? l10n.messagesAddPeople : l10n.messagesNewConversation),
        actions: [
          Padding(
            padding: const EdgeInsets.all(Space.x8),
            child: FilledButton(
              onPressed: !_ownsScope || _selected.isEmpty || _creating || (_addMode && _group == null) ? null : _start,
              style: FilledButton.styleFrom(minimumSize: const Size(64, 36)),
              child: _creating
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                    )
                  : Text(_addMode ? l10n.messagesAddPeople : isGroup ? l10n.communityCreateSubmit : l10n.newConversationStart),
            ),
          ),
        ],
      ),
      body: !_ownsScope
          ? Center(child: FilledButton(onPressed: () => context.go('/messages'), child: Text(l10n.navMessages)))
          : _groupLoading
              ? const LoadingState()
              : _groupError != null
                  ? ErrorStateView(error: _groupError!, onRetry: _loadGroup)
                  : Column(
        children: [
          Padding(
            padding: const EdgeInsets.all(Space.x12),
            child: TextField(
              controller: _query,
              enabled: !_creating,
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
                      onDeleted: _creating ? null : () { if (_ownsScope) setState(() => _selected.remove(entry.key)); },
                      visualDensity: VisualDensity.compact,
                    ),
                ],
              ),
            ),
          if (isGroup && !_addMode)
            Padding(
              padding: const EdgeInsets.all(Space.x12),
              child: TextField(
                controller: _title,
                enabled: !_creating,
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
                        onChanged: _creating ? null : (_) {
                          if (!_ownsScope || !_results.contains(person) || !_eligible(person)) return;
                          setState(() {
                          if (selected) {
                            _selected.remove(person.id);
                          } else {
                            _selected[person.id] = person;
                          }
                          });
                        },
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
