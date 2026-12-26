import 'dart:async';

import 'package:flutter/material.dart';

import '../l10n/generated/app_localizations.dart';
import '../models/comment.dart';
import '../models/media.dart';
import '../services/services.dart';
import '../services/session_controller.dart';
import '../theme/theme.dart';
import '../theme/tokens.dart';

/// Shared by post/reel comments and held review. Never persists signed media
/// in the disk cache; an expired selected rendition is removed rather than
/// refreshed by guessing a different asset endpoint or loading the raw upload.
class CommentGifView extends StatefulWidget {
  const CommentGifView({super.key, required this.gif});
  final CommentGif? gif;

  @override
  State<CommentGifView> createState() => _CommentGifViewState();
}

class _CommentGifViewState extends State<CommentGifView> {
  Timer? _expiry;
  Rendition? _displayed;
  NetworkImage? _provider;
  final _expiredUrls = <String>{};
  late final Services _services;
  late final String? _owner;
  late final int _session;
  late final int _epoch;
  StreamSubscription<void>? _credentials;

  bool get _current =>
      _owner != null &&
      _services.api.hasSession &&
      _services.session.status == AuthStatus.signedIn &&
      _services.session.profileCacheOwner == _owner &&
      _services.api.sessionGeneration == _session &&
      _services.api.credentialEpoch == _epoch;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _epoch = _services.api.credentialEpoch;
    _services.session.addListener(_scopeChanged);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
  }

  void _scopeChanged() {
    if (!mounted || _current) return;
    setState(() => _setRendition(null));
  }

  void _setRendition(Rendition? next) {
    if (identical(next, _displayed)) return;
    _expiry?.cancel();
    _provider?.evict();
    _displayed = next;
    _provider = next == null ? null : NetworkImage(next.url);
    final expiresAt = next?.expiresAt;
    if (expiresAt == null) return;
    final remaining = expiresAt.difference(DateTime.now());
    if (remaining.isNegative || remaining == Duration.zero) return;
    _expiry = Timer(remaining, () {
      if (!mounted) return;
      setState(() {
        if (next != null) _expiredUrls.add(next.url);
        _setRendition(null);
      });
    });
  }

  @override
  void dispose() {
    _expiry?.cancel();
    _provider?.evict();
    _credentials?.cancel();
    _services.session.removeListener(_scopeChanged);
    super.dispose();
  }

  Widget _unavailable(BuildContext context) => Text(
    L10n.of(context).commentGifUnavailable,
    key: const Key('comment-gif-unavailable'),
    style: TextStyle(color: context.colors.textMuted, fontSize: 12),
  );

  @override
  Widget build(BuildContext context) {
    final services = NexoraScope.of(context);
    return ListenableBuilder(
      listenable: Listenable.merge([services.settings, services.dataSaver]),
      builder: (context, _) {
        final gif = widget.gif;
        final animate =
            TickerMode.valuesOf(context).enabled &&
            !services.settings.prefersReducedMotion(context) &&
            !services.dataSaver.active;
        final candidate = _current
            ? gif?.renditionAt(DateTime.now(), animate: animate)
            : null;
        final next = candidate != null && !_expiredUrls.contains(candidate.url)
            ? candidate
            : null;
        _setRendition(next);
        final provider = _provider;
        if (!_current) return const SizedBox.shrink();
        if (gif == null || next == null || provider == null) {
          return _unavailable(context);
        }
        final l10n = L10n.of(context);
        return Padding(
          padding: const EdgeInsetsDirectional.only(top: Space.x6),
          child: Semantics(
            image: true,
            label: gif.altText?.trim().isNotEmpty == true
                ? gif.altText
                : l10n.commentGifAttachment,
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 200),
              child: AspectRatio(
                aspectRatio: gif.aspectRatio,
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(Radii.md),
                  child: Image(
                    key: ValueKey(
                      animate ? 'comment-gif-original' : 'comment-gif-static',
                    ),
                    image: provider,
                    fit: BoxFit.contain,
                    excludeFromSemantics: true,
                    errorBuilder: (context, _, _) => _unavailable(context),
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}
