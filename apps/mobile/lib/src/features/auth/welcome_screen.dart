import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../theme/brand.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';

/// The pre-auth welcome screen: where a signed-out person lands.
///
/// It exists because the first screen a stranger sees should answer "what is this?" before it asks for a
/// password, and because the language has to be choosable *before* sign-in — a Hindi speaker should not
/// have to read an English form to find the setting that would have translated it.
///
/// Every claim on this screen is a property the app actually has, not marketing copy: the three points are
/// the audience picker, chronological feeds, and the controls in Settings. Nothing here calls the API, so
/// it renders instantly and offline.
class WelcomeScreen extends StatelessWidget {
  const WelcomeScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final theme = Theme.of(context);

    return Scaffold(
      body: SafeArea(
        child: LayoutBuilder(
          builder: (context, constraints) => SingleChildScrollView(
            padding: const EdgeInsets.all(Space.x24),
            child: ConstrainedBox(
              constraints: BoxConstraints(minHeight: constraints.maxHeight - Space.x48),
              child: IntrinsicHeight(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const Align(alignment: AlignmentDirectional.centerEnd, child: _LanguageButton()),
                    const Spacer(),
                    Semantics(
                      header: true,
                      child: Text(
                        Brand.name,
                        textAlign: TextAlign.center,
                        style: theme.textTheme.displaySmall?.copyWith(
                          fontWeight: FontWeight.w700,
                          color: colors.accent,
                        ),
                      ),
                    ),
                    const SizedBox(height: Space.x8),
                    Text(
                      l10n.appTagline,
                      textAlign: TextAlign.center,
                      style: theme.textTheme.titleMedium?.copyWith(color: colors.textMuted),
                    ),
                    const SizedBox(height: Space.x40),
                    _Point(icon: Icons.lock_outline, text: l10n.welcomePointAudience),
                    _Point(icon: Icons.schedule, text: l10n.welcomePointChronological),
                    _Point(icon: Icons.tune, text: l10n.welcomePointControls),
                    const Spacer(),
                    const SizedBox(height: Space.x24),
                    FilledButton(
                      onPressed: () => context.push('/register'),
                      style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
                      child: Text(l10n.welcomeCreateAccount),
                    ),
                    const SizedBox(height: Space.x12),
                    OutlinedButton(
                      onPressed: () => context.push('/login'),
                      style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(48)),
                      child: Text(l10n.welcomeSignIn),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _Point extends StatelessWidget {
  const _Point({required this.icon, required this.text});

  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Padding(
      padding: const EdgeInsetsDirectional.only(bottom: Space.x16),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          ExcludeSemantics(child: Icon(icon, size: 20, color: colors.accent)),
          const SizedBox(width: Space.x12),
          Expanded(child: Text(text, style: const TextStyle(height: 1.45))),
        ],
      ),
    );
  }
}

/// A language switch reachable before sign-in.
///
/// Offers exactly the locales the app ships ([L10n.supportedLocales]) plus "follow the device", and writes
/// through the same [SettingsController] the Appearance screen uses, so the choice survives signing in.
class _LanguageButton extends StatelessWidget {
  const _LanguageButton();

  static String _endonym(Locale locale) => switch (locale.languageCode) {
        // Each language named in itself, never translated: somebody looking for Hindi is looking for
        // "हिन्दी", and would not recognise it as the word for Hindi in whatever language is showing.
        'hi' => 'हिन्दी',
        'ar' => 'العربية',
        _ => 'English',
      };

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final settings = NexoraScope.of(context).settings;
    return TextButton.icon(
      style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
      icon: const Icon(Icons.translate, size: 18),
      label: Text(settings.locale == null
          ? l10n.settingsLanguageSystem
          : _endonym(settings.locale!)),
      onPressed: () async {
        final chosen = await showModalBottomSheet<Locale?>(
          context: context,
          builder: (context) => SafeArea(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                ListTile(
                  title: Text(l10n.settingsLanguageSystem),
                  trailing: settings.locale == null ? const Icon(Icons.check) : null,
                  // A sentinel rather than null, because null is what a dismissed sheet returns.
                  onTap: () => Navigator.of(context).pop(const Locale('und')),
                ),
                for (final locale in L10n.supportedLocales)
                  ListTile(
                    title: Text(_endonym(locale)),
                    trailing: settings.locale?.languageCode == locale.languageCode
                        ? const Icon(Icons.check)
                        : null,
                    onTap: () => Navigator.of(context).pop(locale),
                  ),
              ],
            ),
          ),
        );
        if (chosen == null) return;
        await settings.setLocale(chosen.languageCode == 'und' ? null : chosen);
      },
    );
  }
}
