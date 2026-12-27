import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';

import '../l10n/generated/app_localizations.dart';
import '../models/gif.dart';
import '../services/services.dart';
import '../theme/theme.dart';
import '../theme/tokens.dart';
import 'states.dart';

/// What the GIF picker returned: a provider GIF to import, or a request to pick a GIF file instead.
sealed class GifPick {
  const GifPick();
}

/// The person chose "Choose a GIF file"; the caller opens the gallery.
class GifPickFile extends GifPick {
  const GifPickFile();
}

/// The person chose a provider GIF; the caller imports it by id.
class GifPickResult extends GifPick {
  const GifPickResult(this.gif);
  final GifResult gif;
}

/// The GIF picker, for a server with a search provider (`capabilities.gifSearch`). Without one the caller goes
/// straight to the gallery instead of opening this — there is no search box that could only come back empty.
///
/// Searches through the API (debounced; every request spends the deployment's provider quota and the caller's
/// hourly budget), shows trending for an empty box, and pages by the provider's cursor. Previews are the
/// provider's own thumbnails; the posted GIF is imported by id and served from our storage.
Future<GifPick?> showGifPicker(
  BuildContext context, {
  String? provider,
  bool Function()? scopeCurrent,
  ValueListenable<bool>? retired,
  bool allowFile = true,
}) {
  return showModalBottomSheet<GifPick>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    showDragHandle: true,
    builder: (context) => _GifPickerSheet(
      provider: provider,
      scopeCurrent: scopeCurrent,
      retired: retired,
      allowFile: allowFile,
    ),
  );
}

class _GifPickerSheet extends StatefulWidget {
  const _GifPickerSheet({
    this.provider,
    this.scopeCurrent,
    this.retired,
    required this.allowFile,
  });

  final String? provider;
  final bool Function()? scopeCurrent;
  final ValueListenable<bool>? retired;
  final bool allowFile;

  @override
  State<_GifPickerSheet> createState() => _GifPickerSheetState();
}

class _GifPickerSheetState extends State<_GifPickerSheet> {
  final _query = TextEditingController();
  Timer? _debounce;
  int _seq = 0;

  List<GifResult> _items = const [];
  String? _cursor;
  bool _loading = true;
  bool _loadingMore = false;
  Object? _error;

  bool get _current =>
      mounted &&
      widget.retired?.value != true &&
      widget.scopeCurrent?.call() != false;

  void _scopeRetired() {
    if (!mounted || _current) return;
    _debounce?.cancel();
    _seq++;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _current) return;
      final route = ModalRoute.of(context);
      final navigator = Navigator.of(context);
      if (route == null || !route.isActive) return;
      if (route.isCurrent) {
        navigator.pop();
      } else {
        navigator.removeRoute(route);
      }
    });
  }

  @override
  void initState() {
    super.initState();
    widget.retired?.addListener(_scopeRetired);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_current) {
        _load();
      } else {
        _scopeRetired();
      }
    });
  }

  @override
  void dispose() {
    widget.retired?.removeListener(_scopeRetired);
    _debounce?.cancel();
    _query.dispose();
    super.dispose();
  }

  void _onQueryChanged(String _) {
    if (!_current) return;
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), _load);
  }

  Future<void> _load() async {
    if (!_current) return;
    final media = NexoraScope.of(context).media;
    final seq = ++_seq;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final page = await media.gifs(query: _query.text);
      // A slow answer for "ca" must not overwrite the answer for "cat".
      if (!mounted || !_current || seq != _seq) return;
      setState(() {
        _items = page.items;
        _cursor = page.nextCursor;
        _loading = false;
      });
    } catch (error) {
      if (!mounted || !_current || seq != _seq) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _loadMore() async {
    final cursor = _cursor;
    if (!_current || cursor == null || _loadingMore) return;
    final media = NexoraScope.of(context).media;
    final seq = _seq;
    setState(() => _loadingMore = true);
    try {
      final page = await media.gifs(query: _query.text, cursor: cursor);
      if (!mounted || !_current || seq != _seq) return;
      final seen = _items.map((gif) => gif.id).toSet();
      setState(() {
        _items = [
          ..._items,
          ...page.items.where((gif) => !seen.contains(gif.id)),
        ];
        _cursor = page.nextCursor;
        _loadingMore = false;
      });
    } catch (error) {
      if (!mounted || !_current || seq != _seq) return;
      setState(() => _loadingMore = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!_current) return const SizedBox.shrink();
    final l10n = L10n.of(context);
    final colors = context.colors;
    final provider = switch (widget.provider) {
      'giphy' => 'GIPHY',
      'tenor' => 'Tenor',
      final other => other,
    };
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.75,
        minChildSize: 0.4,
        maxChildSize: 0.95,
        builder: (context, scrollController) => Column(
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: Space.x16),
              child: Row(
                children: [
                  Expanded(
                    child: Semantics(
                      header: true,
                      child: Text(
                        l10n.gifPickerTitle,
                        style: Theme.of(context).textTheme.titleMedium,
                      ),
                    ),
                  ),
                  if (widget.allowFile)
                    TextButton.icon(
                      key: const Key('gif-picker-file'),
                      onPressed: () {
                        if (_current) {
                          Navigator.of(context).pop(const GifPickFile());
                        }
                      },
                      icon: const Icon(Icons.photo_library_outlined, size: 18),
                      label: Text(l10n.gifPickerChooseFile),
                      style: TextButton.styleFrom(
                        minimumSize: const Size(0, kTapTarget),
                      ),
                    ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(
                Space.x16,
                Space.x4,
                Space.x16,
                Space.x8,
              ),
              child: TextField(
                key: const Key('gif-picker-search'),
                controller: _query,
                onChanged: _onQueryChanged,
                maxLength: 100,
                textInputAction: TextInputAction.search,
                decoration: InputDecoration(
                  prefixIcon: const Icon(Icons.search),
                  hintText: l10n.gifPickerSearchHint,
                  counterText: '',
                  isDense: true,
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: Space.x16),
              child: Align(
                alignment: AlignmentDirectional.centerStart,
                child: Semantics(
                  liveRegion: true,
                  child: Text(
                    _query.text.trim().isEmpty
                        ? l10n.gifPickerTrending
                        : l10n.gifPickerResults,
                    style: TextStyle(color: colors.textMuted, fontSize: 12),
                  ),
                ),
              ),
            ),
            Expanded(child: _grid(context, scrollController)),
            if (provider != null)
              Padding(
                padding: const EdgeInsets.all(Space.x8),
                child: Text(
                  l10n.gifPickerPoweredBy(provider),
                  style: TextStyle(color: colors.textSubtle, fontSize: 11),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _grid(BuildContext context, ScrollController scrollController) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    if (_loading) {
      return Semantics(
        label: l10n.gifPickerLoading,
        child: const LoadingState(),
      );
    }
    final error = _error;
    if (error != null) {
      return ListView(
        controller: scrollController,
        children: [ErrorStateView(error: error, onRetry: _load)],
      );
    }
    if (_items.isEmpty) {
      return ListView(
        controller: scrollController,
        children: [
          EmptyStateView(
            icon: Icons.gif_box_outlined,
            title: l10n.gifPickerEmptyTitle,
            message: l10n.gifPickerEmptyBody,
          ),
        ],
      );
    }
    return NotificationListener<ScrollNotification>(
      onNotification: (notification) {
        if (notification.metrics.extentAfter < 300) _loadMore();
        return false;
      },
      child: GridView.builder(
        controller: scrollController,
        padding: const EdgeInsets.all(Space.x8),
        gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
          crossAxisCount: 3,
          mainAxisSpacing: Space.x4,
          crossAxisSpacing: Space.x4,
        ),
        itemCount: _items.length,
        itemBuilder: (context, index) {
          final gif = _items[index];
          final title = gif.title?.trim() ?? '';
          return Semantics(
            button: true,
            label: l10n.gifPickerSelect(
              title.isEmpty ? l10n.composerGifBadge : title,
            ),
            excludeSemantics: true,
            child: Material(
              color: colors.surfaceSunken,
              borderRadius: BorderRadius.circular(Radii.md),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                onTap: () {
                  if (_current) Navigator.of(context).pop(GifPickResult(gif));
                },
                child: CachedNetworkImage(
                  imageUrl: gif.previewUrl,
                  fit: BoxFit.cover,
                  errorWidget: (context, url, error) =>
                      Icon(Icons.gif_box_outlined, color: colors.textSubtle),
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}
