import 'package:flutter/material.dart';

import '../l10n/generated/app_localizations.dart';
import '../models/account_preferences.dart';
import '../services/services.dart';
import '../services/translation_service.dart';
import '../theme/theme.dart';
import '../theme/tokens.dart';
import '../util/translation_rules.dart';
import 'states.dart';

/// "See translation" under a post's or a comment's text (brief §56).
///
/// Offered only when the server has a provider (`capabilities.translation`) and the text's [language] is known and
/// is not one the reader reads — otherwise this is exactly [child], so there is never a control that cannot work.
/// The server re-checks that the reader may see the text before anything is sent to the provider.
///
/// With "Translate posts automatically" on, a surface that opts in ([automatic]) fetches the translation when it
/// is built — lists build lazily, so that is when it scrolls into view — within the session budget
/// ([TranslationService.autoBudget]); past the budget the manual control remains.
class TranslatableText extends StatefulWidget {
  const TranslatableText({
    super.key,
    required this.targetType,
    required this.targetId,
    required this.language,
    required this.child,
    this.automatic = false,
    this.textStyle,
  });

  /// `POST` or `COMMENT`.
  final String targetType;
  final String targetId;

  /// The text's language tag (`Post.language`; a comment uses its post's).
  final String? language;

  /// The original, rendered as it would be without translation.
  final Widget child;

  /// Whether this surface translates on sight when the reader turned that on. Feeds do; threads do not.
  final bool automatic;

  /// For the translated text; defaults to the body style.
  final TextStyle? textStyle;

  @override
  State<TranslatableText> createState() => _TranslatableTextState();
}

class _TranslatableTextState extends State<TranslatableText> {
  TranslationReader _reader = TranslationReader.none;
  Translation? _translation;
  bool _showingTranslation = false;
  bool _loading = false;
  String? _error;
  bool _started = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    final services = NexoraScope.of(context);
    if (!services.config.config.translationAvailable) return;
    _translation = services.translation.cached(widget.targetType, widget.targetId);
    services.translation.reader().then((reader) {
      if (!mounted) return;
      setState(() {
        _reader = reader;
        if (_translation != null && reader.automatic && widget.automatic) _showingTranslation = true;
      });
      if (_offered && reader.automatic && widget.automatic && _translation == null) {
        services.translation.autoBudget.run(() => _load(services));
      }
    });
  }

  bool get _offered => offersTranslation(widget.language, _reader.reading);

  Future<void> _load(Services services) async {
    if (_loading) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final translation =
          await services.translation.translate(targetType: widget.targetType, targetId: widget.targetId);
      if (!mounted) return;
      setState(() {
        _translation = translation;
        _showingTranslation = true;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = describeError(error);
      });
    }
  }

  void _seeTranslation() {
    if (_translation != null) {
      setState(() => _showingTranslation = true);
      return;
    }
    _load(NexoraScope.of(context));
  }

  @override
  Widget build(BuildContext context) {
    final services = NexoraScope.of(context);
    if (!services.config.config.translationAvailable || !_offered) return widget.child;

    final l10n = L10n.of(context);
    final colors = context.colors;
    final translation = _translation;
    final showing = _showingTranslation && translation != null;
    final muted = TextStyle(color: colors.textMuted, fontSize: 12);
    final linkStyle = TextButton.styleFrom(
      minimumSize: const Size(48, 48),
      padding: const EdgeInsets.symmetric(horizontal: Space.x8),
      visualDensity: VisualDensity.compact,
      textStyle: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
    );

    final sourceCode = translation?.sourceLanguage ?? widget.language;
    final source = sourceCode == null ? '' : contentLanguageName(primaryLanguageSubtag(sourceCode));
    final provider = translationProviderName(translation?.provider ?? services.config.config.translationProvider);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (showing)
          Text(
            translation.text,
            key: Key('translation-${widget.targetType}-${widget.targetId}'),
            style: widget.textStyle ?? const TextStyle(fontSize: 15, height: 1.45),
          )
        else
          widget.child,
        Wrap(
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: Space.x4,
          children: [
            if (showing) ...[
              Text(
                source.isEmpty
                    ? l10n.translationBy(provider)
                    : l10n.translationFromBy(source, provider),
                style: muted,
              ),
              TextButton(
                key: Key('translation-original-${widget.targetId}'),
                style: linkStyle,
                onPressed: () => setState(() => _showingTranslation = false),
                child: Text(l10n.translationSeeOriginal),
              ),
            ] else
              TextButton(
                key: Key('translation-see-${widget.targetId}'),
                style: linkStyle,
                onPressed: _loading ? null : _seeTranslation,
                child: Semantics(
                  liveRegion: true,
                  child: Text(_loading ? l10n.translationTranslating : l10n.translationSee),
                ),
              ),
            if (_error != null) ...[
              Semantics(
                liveRegion: true,
                child: Text(_error!, style: TextStyle(color: colors.danger, fontSize: 12)),
              ),
              TextButton(
                style: linkStyle,
                onPressed: _loading ? null : () => _load(services),
                child: Text(l10n.actionRetry),
              ),
            ],
          ],
        ),
      ],
    );
  }
}
