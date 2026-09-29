import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/account_preferences.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/translation_rules.dart';
import '../../widgets/states.dart';
import 'content_languages_editor.dart';

/// Settings → Language and region, mirroring the web's `settings/language`.
///
/// Editable through `PATCH /users/me/preferences`, one save for all of them and only what changed sent: the
/// **account language** (what the server writes emails and notifications in, and how it formats dates for
/// this person), the **time zone** (event reminders, quiet hours), the **languages you read** (V1073 —
/// Discover prefers posts in them and never hides the rest) and the **translation choice**, whose help text follows
/// `capabilities.translation`: it names the provider when the server can translate, and says plainly that nothing is
/// translated when it cannot. The country and privacy region are shown read-only, because the
/// region decides which privacy protections apply by default and must not be switchable from here.
///
/// The app's own display language is a property of this device and lives in Appearance; this screen links
/// there rather than pretending one setting is the other.
class LanguageRegionScreen extends StatefulWidget {
  const LanguageRegionScreen({super.key});

  @override
  State<LanguageRegionScreen> createState() => _LanguageRegionScreenState();
}

class _LanguageRegionScreenState extends State<LanguageRegionScreen> {
  AccountPreferences? _saved;
  String? _locale;
  String? _timezone;
  List<String> _reading = const [];
  bool _translate = false;
  Object? _error;
  bool _loading = true;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final preferences = await NexoraScope.of(context).account.preferences();
      if (!mounted) return;
      setState(() {
        _saved = preferences;
        _locale = preferences.locale;
        _timezone = preferences.timezone;
        _reading = preferences.contentLanguages;
        _translate = preferences.translateAutomatically;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  bool get _readingChanged => !_sameList(_reading, _saved?.contentLanguages ?? const []);

  bool get _dirty {
    final saved = _saved;
    return saved != null &&
        (_locale != saved.locale ||
            _timezone != saved.timezone ||
            _readingChanged ||
            _translate != saved.translateAutomatically);
  }

  Future<void> _save() async {
    final saved = _saved;
    if (saved == null || !_dirty) return;
    final l10n = L10n.of(context);
    setState(() => _saving = true);
    try {
      final next = await NexoraScope.of(context).account.updatePreferences(
            locale: _locale != saved.locale ? _locale : null,
            timezone: _timezone != saved.timezone ? _timezone : null,
            contentLanguages: _readingChanged ? _reading : null,
            translateAutomatically: _translate != saved.translateAutomatically ? _translate : null,
          );
      if (!mounted) return;
      setState(() {
        _saved = next;
        _locale = next.locale;
        _timezone = next.timezone;
        _reading = next.contentLanguages;
        _translate = next.translateAutomatically;
      });
      // "See translation" reads the reader's languages once per session; this is the moment they changed.
      NexoraScope.of(context).translation.invalidateReader();
      showMessage(context, l10n.languageRegionSaved);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  /// Says what the switch does on this server: translated by the named provider, or not set up here.
  String _translationHelp(L10n l10n) {
    final config = NexoraScope.of(context).config.config;
    final provider = config.translationProvider;
    return config.translationAvailable && provider != null
        ? l10n.contentLanguagesTranslateHelpAvailable(translationProviderName(provider))
        : l10n.contentLanguagesTranslateHelp;
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.languageRegionTitle)),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : _form(context, l10n),
    );
  }

  Widget _form(BuildContext context, L10n l10n) {
    final colors = context.colors;
    final saved = _saved!;
    final locale = _locale ?? saved.locale;
    final timezone = _timezone ?? saved.timezone;
    // A stored value this list does not offer (set by another client) stays selectable rather than being
    // silently replaced by the first option.
    final locales = [
      if (!accountLocales.any((option) => option.$1 == locale)) (locale, accountLocaleName(locale)),
      ...accountLocales,
    ];
    final zones = [
      if (!commonTimezones.contains(timezone)) timezone,
      ...commonTimezones,
    ];

    return ListView(
      padding: const EdgeInsets.all(Space.x16),
      children: [
        DropdownButtonFormField<String>(
          key: const Key('language-locale'),
          initialValue: locale,
          isExpanded: true,
          decoration: InputDecoration(labelText: l10n.languageRegionLanguage),
          items: [
            for (final (value, name) in locales)
              DropdownMenuItem(value: value, child: Text(name, overflow: TextOverflow.ellipsis)),
          ],
          onChanged: _saving ? null : (value) => setState(() => _locale = value),
        ),
        const SizedBox(height: Space.x6),
        Text(l10n.languageRegionLanguageHelp, style: TextStyle(color: colors.textMuted, fontSize: 12)),
        Align(
          alignment: AlignmentDirectional.centerStart,
          child: TextButton(
            onPressed: () => context.push('/settings/appearance'),
            style: TextButton.styleFrom(minimumSize: const Size(0, kTapTarget)),
            child: Text(l10n.languageRegionAppLanguageLink),
          ),
        ),
        const SizedBox(height: Space.x16),
        DropdownButtonFormField<String>(
          key: const Key('language-timezone'),
          initialValue: timezone,
          isExpanded: true,
          decoration: InputDecoration(labelText: l10n.languageRegionTimezone),
          items: [
            for (final zone in zones)
              DropdownMenuItem(value: zone, child: Text(timezoneLabel(zone), overflow: TextOverflow.ellipsis)),
          ],
          onChanged: _saving ? null : (value) => setState(() => _timezone = value),
        ),
        const SizedBox(height: Space.x6),
        Text(l10n.languageRegionTimezoneHelp, style: TextStyle(color: colors.textMuted, fontSize: 12)),
        const SizedBox(height: Space.x24),
        ContentLanguagesEditor(
          value: _reading,
          enabled: !_saving,
          onChanged: (next) => setState(() => _reading = next),
        ),
        const SizedBox(height: Space.x8),
        SwitchListTile(
          key: const Key('language-translate'),
          contentPadding: EdgeInsets.zero,
          value: _translate,
          onChanged: _saving ? null : (value) => setState(() => _translate = value),
          title: Text(l10n.contentLanguagesTranslate),
          subtitle: Text(
            _translationHelp(l10n),
            style: TextStyle(color: colors.textMuted, fontSize: 12),
          ),
        ),
        const SizedBox(height: Space.x20),
        FilledButton(
          key: const Key('language-save'),
          onPressed: _saving || !_dirty ? null : _save,
          child: _saving
              ? const SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                )
              : Text(l10n.actionSave),
        ),
        const SizedBox(height: Space.x32),
        Semantics(
          header: true,
          child: Text(l10n.languageRegionRegionTitle, style: Theme.of(context).textTheme.titleMedium),
        ),
        const SizedBox(height: Space.x8),
        ListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(l10n.languageRegionCountry),
          subtitle: Text(saved.countryCode == null
              ? l10n.languageRegionNotProvided
              : _countryLabel(saved.countryCode!)),
        ),
        ListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(l10n.languageRegionPrivacyRegion),
          subtitle: Text(_regionLabel(l10n, saved.region)),
        ),
        Text(l10n.languageRegionRegionHelp, style: TextStyle(color: colors.textMuted, fontSize: 12, height: 1.4)),
      ],
    );
  }
}

bool _sameList(List<String> a, List<String> b) {
  if (a.length != b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] != b[i]) return false;
  }
  return true;
}

/// A country code with its flag, e.g. `🇮🇳 IN`. Dart has no bundled country names to localise, and the
/// code with the flag reads in every language; the flag is excluded from semantics so it is not spelt out.
String _countryLabel(String code) {
  final upper = code.toUpperCase();
  if (!RegExp(r'^[A-Z]{2}$').hasMatch(upper)) return upper;
  final flag = String.fromCharCodes(upper.codeUnits.map((unit) => 0x1F1E6 + unit - 0x41));
  return '$flag $upper';
}

String _regionLabel(L10n l10n, String? region) => switch (region) {
      'EU_UK' => l10n.languageRegionRegionEuUk,
      'IN' => l10n.languageRegionRegionIn,
      'US_STATE' => l10n.languageRegionRegionUs,
      'ROW' => l10n.languageRegionRegionRow,
      _ => l10n.languageRegionNotProvided,
    };
