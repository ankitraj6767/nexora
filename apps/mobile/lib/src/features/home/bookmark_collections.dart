import 'dart:async';

import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/bookmark.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// The longest collection name the server keeps (`BookmarkEntity.COLLECTION_MAX`).
const int kCollectionNameMaxChars = 60;

/// A collection chosen in [pickBookmarkCollection]. [name] null is the default, unlabelled collection.
class CollectionChoice {
  const CollectionChoice(this.name);

  final String? name;
}

/// The collection's name as shown: the default one has none of its own.
String collectionTitle(L10n l10n, BookmarkCollection collection) =>
    collection.isDefault || collection.name == null ? l10n.savedDefaultCollection : collection.name!;

/// Chooses where to file a saved post: an existing collection, the default one, or a new name.
///
/// A new name needs no separate create call — saving into it is what makes it exist.
Future<CollectionChoice?> pickBookmarkCollection(BuildContext context) => showModalBottomSheet<CollectionChoice>(
      context: context,
      isScrollControlled: true,
      builder: (context) => const _CollectionPicker(),
    );

class _CollectionPicker extends StatefulWidget {
  const _CollectionPicker();

  @override
  State<_CollectionPicker> createState() => _CollectionPickerState();
}

class _CollectionPickerState extends State<_CollectionPicker> {
  final _name = TextEditingController();
  List<BookmarkCollection>? _collections;
  Object? _error;
  late final Services _services;
  late final String? _owner;
  late final int _epoch;
  StreamSubscription<void>? _credentials;
  bool _retired=false;
  int _loadGeneration=0;

  bool get _current => mounted && !_retired && _owner!=null &&
      _services.api.hasSession && _services.session.isValidated &&
      _services.session.status==AuthStatus.signedIn &&
      _services.session.profileCacheOwner==_owner && _services.api.credentialEpoch==_epoch;

  @override
  void initState() {
    super.initState();
    _services=NexoraScope.of(context);
    _owner=_services.session.profileCacheOwner;
    _epoch=_services.api.credentialEpoch;
    _services.session.addListener(_retireIfChanged);
    _credentials=_services.api.credentialEpochChanges.listen((_)=>_retireIfChanged());
    _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_retireIfChanged);
    _credentials?.cancel();
    _name.dispose();
    super.dispose();
  }

  void _retireIfChanged() {
    if (!mounted || _retired || _current) return;
    _retired=true;
    _loadGeneration++;
    _name.clear();
    setState(() {_collections=null;_error=null;});
  }

  Future<void> _load() async {
    if (!_current) {
      _retireIfChanged();
      return;
    }
    final generation=++_loadGeneration;
    setState(()=>_error=null);
    try {
      final collections=await _services.bookmarks.checkCurrentCollections();
      if (!_current || generation!=_loadGeneration) return;
      if (collections==null) throw StateError('Collection read unconfirmed');
      setState(()=>_collections=collections);
    } catch(error) {
      if (_current && generation==_loadGeneration) setState(()=>_error=error);
    }
  }

  void _choose(String? name) {
    if (!_current) return;
    Navigator.of(context).pop(CollectionChoice(name));
  }

  void _create() {
    final name=_name.text.trim();
    if (!_current || name.isEmpty || name.length>kCollectionNameMaxChars) return;
    _choose(name);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    if (!_current) {
      return SafeArea(child:Padding(padding:const EdgeInsets.all(Space.x16),
        child:Column(mainAxisSize:MainAxisSize.min,children:[
          Text(l10n.deleteAccountScreenSessionChanged),
          TextButton(onPressed:()=>Navigator.of(context).pop(),child:Text(l10n.actionClose)),
        ])));
    }
    final collections = _collections;
    final named = collections?.where((c) => !c.isDefault && c.name != null).toList() ?? const [];

    return Padding(
      padding: EdgeInsetsDirectional.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.8),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x16, Space.x16, Space.x8),
                child: Semantics(
                  header: true,
                  child: Text(l10n.savedSaveToCollection, style: Theme.of(context).textTheme.titleMedium),
                ),
              ),
              Flexible(
                child: _error != null
                    ? ErrorStateView(error: _error!, onRetry: _load)
                    : collections == null
                        ? const LoadingState()
                        : ListView(
                            shrinkWrap: true,
                            children: [
                              ListTile(
                                minTileHeight: 48,
                                leading: const Icon(Icons.bookmark_border),
                                title: Text(l10n.savedDefaultCollection),
                                onTap: () => _choose(null),
                              ),
                              for (final collection in named)
                                ListTile(
                                  minTileHeight: 48,
                                  leading: const Icon(Icons.folder_outlined),
                                  title: Text(collection.name!),
                                  subtitle: Text(
                                    l10n.savedCollectionCount(collection.count),
                                    style: TextStyle(color: colors.textMuted, fontSize: 12),
                                  ),
                                  onTap: () => _choose(collection.name),
                                ),
                            ],
                          ),
              ),
              Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x8, Space.x16, Space.x16),
                child: Row(
                  children: [
                    Expanded(
                      child: TextField(
                        key: const Key('new-collection-name'),
                        controller: _name,
                        maxLength: kCollectionNameMaxChars,
                        textInputAction: TextInputAction.done,
                        onSubmitted: (_) => _create(),
                        decoration: InputDecoration(
                          labelText: l10n.savedNewCollection,
                          counterText: '',
                        ),
                      ),
                    ),
                    const SizedBox(width: Space.x8),
                    FilledButton(
                      onPressed: _create,
                      style: FilledButton.styleFrom(minimumSize: const Size(64, 48)),
                      child: Text(l10n.savedCreateCollection),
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

/// Asks for a collection's new name. Null when cancelled.
Future<String?> askCollectionName(
  BuildContext context, {
  required String current,
}) async {
  final result = await showDialog<String>(
    context: context,
    builder: (context) => _RenameCollectionDialog(current: current),
  );
  if (result == null || result.isEmpty || result == current) return null;
  return result;
}

class _RenameCollectionDialog extends StatefulWidget {
  const _RenameCollectionDialog({required this.current});

  final String current;

  @override
  State<_RenameCollectionDialog> createState() =>
      _RenameCollectionDialogState();
}

class _RenameCollectionDialogState extends State<_RenameCollectionDialog> {
  late final _controller = TextEditingController(text:widget.current);
  late final Services _services;
  late final String? _owner;
  late final int _epoch;
  bool _retired=false;
  StreamSubscription<void>? _credentials;

  bool get _current=>mounted && !_retired && _owner!=null &&
      _services.api.hasSession && _services.session.isValidated &&
      _services.session.status==AuthStatus.signedIn &&
      _services.session.profileCacheOwner==_owner && _services.api.credentialEpoch==_epoch;

  @override
  void initState() {
    super.initState();
    _services=NexoraScope.of(context);
    _owner=_services.session.profileCacheOwner;
    _epoch=_services.api.credentialEpoch;
    _services.session.addListener(_scopeChanged);
    _credentials=_services.api.credentialEpochChanges.listen((_)=>_scopeChanged());
  }

  void _scopeChanged() {
    if (!mounted || _retired || _current) return;
    _retired=true;
    _controller.clear();
    setState((){});
  }

  @override
  void dispose() {
    _services.session.removeListener(_scopeChanged);
    _credentials?.cancel();
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n=L10n.of(context);
    if (!_current) {
      return AlertDialog(content:Text(l10n.deleteAccountScreenSessionChanged),actions:[
        TextButton(onPressed:()=>Navigator.of(context).pop(),child:Text(l10n.actionClose)),
      ]);
    }
    return AlertDialog(
      title:Text(l10n.savedRenameCollection),
      content:TextField(controller:_controller,autofocus:true,maxLength:kCollectionNameMaxChars,
        decoration:InputDecoration(labelText:l10n.savedCollectionName,helperText:l10n.savedRenameMergeHint,helperMaxLines:3)),
      actions:[
        TextButton(onPressed:()=>Navigator.of(context).pop(),child:Text(l10n.actionCancel)),
        TextButton(onPressed:(){
          if (!_current) return;
          final value=_controller.text.trim();
          if (value.length>kCollectionNameMaxChars) return;
          Navigator.of(context).pop(value);
        },child:Text(l10n.actionSave)),
      ],
    );
  }
}
