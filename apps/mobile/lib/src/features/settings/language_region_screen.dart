import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/account_preferences.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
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
  String? _locale, _timezone;
  List<String> _reading = const [];
  bool _translate = false;
  Object? _error;
  String? _review;
  bool _loading = true, _saving = false, _retired = false;
  late final Services _services;
  late final String? _owner;
  late final int _session;
  late int _epoch;
  int _revision = 0;
  StreamSubscription<void>? _credentials;

  String? get _actor =>
      _services.api.hasSession &&
          _services.session.isValidated &&
          _services.session.status == AuthStatus.signedIn
      ? _services.session.profileCacheOwner
      : null;
  bool get _owns =>
      mounted &&
      !_retired &&
      _owner != null &&
      _actor == _owner &&
      _session == _services.api.sessionGeneration &&
      _epoch == _services.api.credentialEpoch;
  bool _current(int revision) => _owns && _revision == revision;
  bool get _editable =>
      _owns &&
      !_loading &&
      !_saving &&
      _review == null &&
      _error == null &&
      _saved != null;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _session = _services.api.sessionGeneration;
    _epoch = _services.api.credentialEpoch;
    _services.session.addListener(_sync);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _sync());
    if (_owns) _load();
  }

  void _clear() {
    _revision++;
    _saved = null;
    _locale = _timezone = null;
    _reading = const [];
    _translate = false;
    _error = _review = null;
    _loading = _saving = false;
  }

  void _sync() {
    if (!mounted || _retired) return;
    if (_actor != _owner || _session != _services.api.sessionGeneration) {
      setState(() {
        _retired = true;
        _clear();
      });
      return;
    }
    final epoch = _services.api.credentialEpoch;
    if (epoch != _epoch) {
      _epoch = epoch;
      setState(_clear);
      if (_owns) _load();
    }
  }

  @override
  void dispose() {
    _services.session.removeListener(_sync);
    _credentials?.cancel();
    super.dispose();
  }

  void _adopt(AccountPreferences preferences) {
    _saved = preferences;
    _locale = preferences.locale;
    _timezone = preferences.timezone;
    _reading = preferences.contentLanguages;
    _translate = preferences.translateAutomatically;
  }

  Future<void> _load() async {
    if (!_owns) return;
    setState(() {
      _clear();
      _loading = true;
    });
    final revision = _revision;
    try {
      final preferences = await _services.account.preferencesExact();
      if (!_current(revision)) return;
      setState(() {
        _adopt(preferences);
        _loading = false;
      });
    } catch (error) {
      if (!_current(revision)) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Map<String, Object?> get _changes {
    final saved = _saved;
    if (saved == null) return const {};
    return {
      if (_locale != saved.locale) 'locale': _locale,
      if (_timezone != saved.timezone) 'timezone': _timezone,
      if (!preferenceValueEquals(_reading, saved.contentLanguages))
        'contentLanguages': List<String>.unmodifiable(_reading),
      if (_translate != saved.translateAutomatically)
        'translateAutomatically': _translate,
    };
  }

  bool get _dirty => _changes.isNotEmpty;

  Future<void> _save() async {
    final saved = _saved;
    if (!_editable || saved == null || !_dirty) return;
    final changes = Map<String, Object?>.unmodifiable(_changes),
        revision = ++_revision,
        l = L10n.of(context);
    setState(() => _saving = true);
    var attempted = false;
    try {
      final fresh = await _services.account.preferencesExact();
      if (!_current(revision)) return;
      if (!saved.sameFields(fresh, changes.keys)) {
        setState(() {
          _adopt(fresh);
          _review = l.languageRegionReviewChanged;
        });
        return;
      }
      attempted = true;
      final receipt = await _services.account.updatePreferencesExact(changes);
      if (!_current(revision)) return;
      setState(() => _adopt(receipt));
      // This is an account preference, not this device's display language.
      _services.translation.invalidateReader();
      if (mounted && _current(revision)) {
        showMessage(context, l.languageRegionSaved);
      }
    } catch (_) {
      if (_current(revision)) {
        setState(() {
          _review = attempted
              ? l.languageRegionReviewUnknown
              : l.languageRegionReviewChanged;
        });
      }
    } finally {
      if (_current(revision)) setState(() => _saving = false);
    }
  }

  /// Says what the switch does on this server: translated by the named provider, or not set up here.
  String _translationHelp(L10n l10n) {
    final config = NexoraScope.of(context).config.config;
    final provider = config.translationProvider;
    return config.translationAvailable && provider != null
        ? l10n.contentLanguagesTranslateHelpAvailable(
            translationProviderName(provider),
          )
        : l10n.contentLanguagesTranslateHelp;
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.languageRegionTitle)),
      body: !_owns
          ? EmptyStateView(
              title: l10n.editProfileScopeUnavailable,
              message: l10n.editProfileScopeUnavailableBody,
            )
          : _loading
          ? const LoadingState()
          : _review != null
          ? EmptyStateView(
              title: l10n.stateErrorTitle,
              message: _review!,
              action: OutlinedButton(
                onPressed: _saving ? null : _load,
                child: Text(l10n.languageRegionReviewCurrent),
              ),
            )
          : _error != null
          ? ErrorStateView(error: _error!, onRetry: _load)
          : _saved == null
          ? ErrorStateView(
              error: const FormatException('Language preferences unavailable'),
              onRetry: _load,
            )
          : _form(context, l10n),
    );
  }

  Widget _form(BuildContext context, L10n l10n) {
    final colors = context.colors;
    final saved = _saved!, revision = _revision;
    final locale = _locale ?? saved.locale;
    final timezone = _timezone ?? saved.timezone;
    // A stored value this list does not offer (set by another client) stays selectable rather than being
    // silently replaced by the first option.
    final locales = [
      if (!accountLocales.any((option) => option.$1 == locale))
        (locale, accountLocaleName(locale)),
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
              DropdownMenuItem(
                value: value,
                child: Text(name, overflow: TextOverflow.ellipsis),
              ),
          ],
          onChanged: _editable
              ? (value) {
                  if (_current(revision)) setState(() => _locale = value);
                }
              : null,
        ),
        const SizedBox(height: Space.x6),
        Text(
          l10n.languageRegionLanguageHelp,
          style: TextStyle(color: colors.textMuted, fontSize: 12),
        ),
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
              DropdownMenuItem(
                value: zone,
                child: Text(
                  timezoneLabel(zone),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
          ],
          onChanged: _editable
              ? (value) {
                  if (_current(revision)) setState(() => _timezone = value);
                }
              : null,
        ),
        const SizedBox(height: Space.x6),
        Text(
          l10n.languageRegionTimezoneHelp,
          style: TextStyle(color: colors.textMuted, fontSize: 12),
        ),
        const SizedBox(height: Space.x24),
        ContentLanguagesEditor(
          value: _reading,
          enabled: _editable,
          scopeCurrent: () => _editable && _current(revision),
          onChanged: (next) {
            if (_editable && _current(revision)) {
              setState(() => _reading = next);
            }
          },
        ),
        const SizedBox(height: Space.x8),
        SwitchListTile(
          key: const Key('language-translate'),
          contentPadding: EdgeInsets.zero,
          value: _translate,
          onChanged: _editable
              ? (value) {
                  if (_current(revision)) setState(() => _translate = value);
                }
              : null,
          title: Text(l10n.contentLanguagesTranslate),
          subtitle: Text(
            _translationHelp(l10n),
            style: TextStyle(color: colors.textMuted, fontSize: 12),
          ),
        ),
        const SizedBox(height: Space.x20),
        FilledButton(
          key: const Key('language-save'),
          onPressed: _editable && _dirty ? _save : null,
          child: _saving
              ? const SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(
                    strokeWidth: 2,
                    color: Colors.white,
                  ),
                )
              : Text(l10n.actionSave),
        ),
        const SizedBox(height: Space.x32),
        Semantics(
          header: true,
          child: Text(
            l10n.languageRegionRegionTitle,
            style: Theme.of(context).textTheme.titleMedium,
          ),
        ),
        const SizedBox(height: Space.x8),
        ListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(l10n.languageRegionCountry),
          subtitle: Text(
            saved.countryCode == null
                ? l10n.languageRegionNotProvided
                : _countryLabel(saved.countryCode!),
          ),
        ),
        ListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(l10n.languageRegionPrivacyRegion),
          subtitle: Text(_regionLabel(l10n, saved.region)),
        ),
        Text(
          l10n.languageRegionRegionHelp,
          style: TextStyle(color: colors.textMuted, fontSize: 12, height: 1.4),
        ),
      ],
    );
  }
}

/// A country code with its flag, e.g. `🇮🇳 IN`. Dart has no bundled country names to localise, and the
/// code with the flag reads in every language; the flag is excluded from semantics so it is not spelt out.
String _countryLabel(String code) {
  final upper = code.toUpperCase();
  if (!RegExp(r'^[A-Z]{2}$').hasMatch(upper)) return upper;
  final flag = String.fromCharCodes(
    upper.codeUnits.map((unit) => 0x1F1E6 + unit - 0x41),
  );
  return '$flag $upper';
}

String _regionLabel(L10n l10n, String? region) => switch (region) {
  'EU_UK' => l10n.languageRegionRegionEuUk,
  'IN' => l10n.languageRegionRegionIn,
  'US_STATE' => l10n.languageRegionRegionUs,
  'ROW' => l10n.languageRegionRegionRow,
  _ => l10n.languageRegionNotProvided,
};
