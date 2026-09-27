import 'dart:async';

import 'package:flutter/material.dart';

import '../l10n/generated/app_localizations.dart';
import '../models/search.dart';
import '../services/services.dart';
import '../theme/theme.dart';
import '../theme/tokens.dart';
import 'avatar.dart';
import 'states.dart';

/// A bottom sheet that finds one person through `GET /search/users/suggest` and pops with them.
///
/// Debounced for the same reason the new-conversation picker is: the suggest endpoint is rate limited,
/// and a request per keystroke would spend the budget before a name is finished.
Future<SearchResult?> showUserPicker(BuildContext context, {required String title}) {
  return showModalBottomSheet<SearchResult>(
    context: context,
    isScrollControlled: true,
    builder: (context) => _UserPicker(title: title),
  );
}

class _UserPicker extends StatefulWidget {
  const _UserPicker({required this.title});

  final String title;

  @override
  State<_UserPicker> createState() => _UserPickerState();
}

class _UserPickerState extends State<_UserPicker> {
  final _query = TextEditingController();
  Timer? _debounce;
  List<SearchResult> _results = const [];
  bool _searching = false;
  Object? _error;

  @override
  void dispose() {
    _debounce?.cancel();
    _query.dispose();
    super.dispose();
  }

  void _onChanged(String value) {
    _debounce?.cancel();
    final trimmed = value.trim();
    if (trimmed.length < 2) {
      setState(() => _results = const []);
      return;
    }
    _debounce = Timer(const Duration(milliseconds: 300), () => _search(trimmed));
  }

  Future<void> _search(String query) async {
    setState(() {
      _searching = true;
      _error = null;
    });
    try {
      final results = await NexoraScope.of(context).discovery.suggestUsers(query, limit: 12);
      if (!mounted || _query.text.trim() != query) return;
      setState(() {
        _results = results;
        _searching = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _searching = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: SafeArea(
        child: SizedBox(
          height: MediaQuery.of(context).size.height * 0.6,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.all(Space.x16),
                child: Text(widget.title, style: Theme.of(context).textTheme.titleMedium),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: Space.x16),
                child: TextField(
                  controller: _query,
                  autofocus: true,
                  onChanged: _onChanged,
                  decoration: InputDecoration(
                    prefixIcon: const Icon(Icons.search),
                    hintText: l10n.userPickerHint,
                    suffixIcon: _searching
                        ? const Padding(
                            padding: EdgeInsets.all(Space.x12),
                            child: SizedBox(
                              width: 16,
                              height: 16,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            ),
                          )
                        : null,
                  ),
                ),
              ),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.all(Space.x16),
                  child: Text(describeError(_error!), style: TextStyle(color: colors.danger)),
                ),
              Expanded(
                child: ListView(
                  children: [
                    for (final result in _results)
                      ListTile(
                        minTileHeight: 56,
                        leading: Avatar(label: result.title, seed: result.id),
                        title: Text(result.title),
                        subtitle: result.handle == null ? null : Text('@${result.handle}'),
                        onTap: () => Navigator.of(context).pop(result),
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
