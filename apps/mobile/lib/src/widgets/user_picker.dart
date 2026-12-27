import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';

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
Future<SearchResult?> showUserPicker(
  BuildContext context, {
  required String title,
  String? excludeUserId,
  bool Function()? scopeCurrent,
  ValueListenable<bool>? scopeRetired,
  Future<List<SearchResult>> Function(String)? exactLoader,
}) {
  return showModalBottomSheet<SearchResult>(
    context: context,
    isScrollControlled: true,
    builder: (context) => _UserPicker(
      title: title,
      excludeUserId: excludeUserId,
      scopeCurrent: scopeCurrent,
      scopeRetired: scopeRetired,
      exactLoader: exactLoader,
    ),
  );
}

class _UserPicker extends StatefulWidget {
  const _UserPicker({
    required this.title,
    this.excludeUserId,
    this.scopeCurrent,
    this.scopeRetired,
    this.exactLoader,
  });

  final String title;
  final String? excludeUserId;
  final bool Function()? scopeCurrent;
  final ValueListenable<bool>? scopeRetired;
  final Future<List<SearchResult>> Function(String)? exactLoader;

  @override
  State<_UserPicker> createState() => _UserPickerState();
}

class _UserPickerState extends State<_UserPicker> {
  final _query = TextEditingController();
  Timer? _debounce;
  List<SearchResult> _results = const [];
  bool _searching = false;
  Object? _error;
  late final Services _services;
  late final String? _owner;
  late final int _session;
  StreamSubscription<void>? _credentialChanges;
  int _sequence = 0;

  bool get _ownsScope =>
      _owner != null &&
      _owner == _services.session.profileCacheOwner &&
      _session == _services.api.sessionGeneration &&
      (widget.scopeCurrent?.call() ?? true) &&
      !(widget.scopeRetired?.value ?? false);

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_retire);
    widget.scopeRetired?.addListener(_retire);
    _credentialChanges = _services.api.credentialEpochChanges.listen(
      (_) => _retire(),
    );
  }

  void _retire() {
    if (!mounted || _ownsScope) return;
    _debounce?.cancel();
    _sequence++;
    _query.clear();
    setState(() {
      _results = const [];
      _searching = false;
      _error = null;
    });
  }

  @override
  void dispose() {
    _services.session.removeListener(_retire);
    widget.scopeRetired?.removeListener(_retire);
    _credentialChanges?.cancel();
    _debounce?.cancel();
    _query.dispose();
    super.dispose();
  }

  void _onChanged(String value) {
    if (!_ownsScope) return;
    _debounce?.cancel();
    final sequence = ++_sequence;
    final trimmed = value.trim();
    if (trimmed.length < 2) {
      setState(() {
        _results = const [];
        _searching = false;
        _error = null;
      });
      return;
    }
    setState(() => _results = const []);
    _debounce = Timer(
      const Duration(milliseconds: 300),
      () => _search(trimmed, sequence),
    );
  }

  Future<void> _search(String query, int sequence) async {
    bool current() =>
        mounted &&
        _ownsScope &&
        sequence == _sequence &&
        _query.text.trim() == query;
    if (!current()) return;
    setState(() {
      _searching = true;
      _error = null;
    });
    try {
      final loader = widget.exactLoader;
      final results = loader != null
          ? await loader(query)
          : await NexoraScope.of(
              context,
            ).discovery.suggestUsers(query, limit: 12);
      if (!current()) return;
      setState(() {
        _results = results
            .where(
              (row) => row.kind == 'USER' && row.id != widget.excludeUserId,
            )
            .toList();
        _searching = false;
      });
    } catch (error) {
      if (!current()) return;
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
      padding: EdgeInsets.only(
        bottom: MediaQuery.of(context).viewInsets.bottom,
      ),
      child: SafeArea(
        child: SizedBox(
          height: MediaQuery.of(context).size.height * 0.6,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.all(Space.x16),
                child: Text(
                  widget.title,
                  style: Theme.of(context).textTheme.titleMedium,
                ),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: Space.x16),
                child: TextField(
                  controller: _query,
                  enabled: _ownsScope,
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
                  child: Text(
                    describeError(_error!),
                    style: TextStyle(color: colors.danger),
                  ),
                ),
              Expanded(
                child: ListView(
                  children: [
                    for (final result in _results)
                      ListTile(
                        minTileHeight: 56,
                        leading: Avatar(label: result.title, seed: result.id),
                        title: Text(result.title),
                        subtitle: result.handle == null
                            ? null
                            : Text('@${result.handle}'),
                        onTap: () {
                          if (_ownsScope) Navigator.of(context).pop(result);
                        },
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
