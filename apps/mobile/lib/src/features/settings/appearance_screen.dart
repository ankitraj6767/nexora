import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// Appearance and language.
///
/// Both are device-local, not server state: they describe this screen rather than being enforcement
/// decisions, and routing them through the API would make the app's own theme depend on connectivity.
/// They survive sign-out for the same reason — a person's eyesight is not a property of their session.
class AppearanceScreen extends StatelessWidget {
  const AppearanceScreen({super.key});

  /// Stands in for "follow the device language" in the radio group.
  ///
  /// Needed because `null` is the value that means "follow the device", and a radio group treats a null
  /// group value as "nothing selected" — so following the device would render as no option chosen.
  static const _systemLocaleValue = '__system__';

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    final settings = services.settings;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.settingsAppearance)),
      body: ListenableBuilder(
        listenable: settings,
        builder: (context, _) => ListView(
          children: [
            SettingsSection(
              title: l10n.settingsAppearance,
              children: [
                RadioGroup<ThemeMode>(
                  groupValue: settings.themeMode,
                  onChanged: (value) =>
                      settings.setThemeMode(value ?? ThemeMode.system),
                  child: Material(
                    type: MaterialType.transparency,
                    child: Column(
                      children: [
                        RadioListTile<ThemeMode>(
                          value: ThemeMode.system,
                          title: Text(l10n.settingsAppearanceSystem),
                          subtitle: Text(l10n.appearanceScreenSystemSubtitle),
                        ),
                        RadioListTile<ThemeMode>(
                          value: ThemeMode.light,
                          title: Text(l10n.settingsAppearanceLight),
                        ),
                        RadioListTile<ThemeMode>(
                          value: ThemeMode.dark,
                          title: Text(l10n.settingsAppearanceDark),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
            SettingsSection(
              title: l10n.settingsLanguage,
              // Each bundled display language is offered by its own name.
              footnote: l10n.appearanceScreenMoreLanguages,
              children: [
                RadioGroup<String>(
                  // The sentinel stands in for "follow the device", because a RadioGroup cannot
                  // distinguish a null selection from no selection at all.
                  groupValue:
                      settings.locale?.languageCode ?? _systemLocaleValue,
                  onChanged: (value) => settings.setLocale(
                    value == null || value == _systemLocaleValue
                        ? null
                        : Locale(value),
                  ),
                  child: Material(
                    type: MaterialType.transparency,
                    child: Column(
                      children: [
                        RadioListTile<String>(
                          value: _systemLocaleValue,
                          title: Text(l10n.settingsLanguageSystem),
                        ),
                        const RadioListTile<String>(
                          value: 'en',
                          title: Text('English'),
                        ),
                        const RadioListTile<String>(
                          value: 'hi',
                          // Rendered in the language itself, not in English. A language list a reader
                          // cannot read is not a language list.
                          title: Text('हिन्दी'),
                        ),
                        const RadioListTile<String>(
                          value: 'ar',
                          title: Text('العربية'),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: Space.x32),
          ],
        ),
      ),
    );
  }
}

/// Text size and motion.
class AccessibilityScreenBody extends StatelessWidget {
  const AccessibilityScreenBody({super.key});

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final settings = NexoraScope.of(context).settings;

    return ListenableBuilder(
      listenable: settings,
      builder: (context, _) => ListView(
        children: [
          SettingsSection(
            title: l10n.settingsTextSize,
            footnote: l10n.accessibilityScreenTextSizeFootnote,
            children: [
              Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(
                  Space.x16,
                  Space.x8,
                  Space.x16,
                  0,
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      l10n.accessibilityScreenSample,
                      style: TextStyle(
                        fontSize: 15 * settings.textScale,
                        height: 1.4,
                      ),
                    ),
                    const SizedBox(height: Space.x8),
                    Slider(
                      value: settings.textScale,
                      min: 0.85,
                      max: 1.4,
                      divisions: 11,
                      label: '${(settings.textScale * 100).round()}%',
                      onChanged: settings.setTextScale,
                    ),
                  ],
                ),
              ),
            ],
          ),
          SettingsSection(
            title: l10n.accessibilityScreenMotion,
            children: [
              Material(
                type: MaterialType.transparency,
                child: SwitchListTile(
                  value: settings.reduceMotion,
                  onChanged: settings.setReduceMotion,
                  title: Text(l10n.settingsReduceMotion),
                  subtitle: Text(
                    l10n.settingsReduceMotionBody,
                    style: TextStyle(color: colors.textMuted, fontSize: 12),
                  ),
                ),
              ),
              if (MediaQuery.maybeOf(context)?.disableAnimations == true)
                Padding(
                  padding: const EdgeInsetsDirectional.fromSTEB(
                    Space.x16,
                    0,
                    Space.x16,
                    Space.x12,
                  ),
                  child: Text(
                    // Worth stating: the OS setting already covers this, so the switch above looks
                    // ineffective. The app honours the union of the two.
                    l10n.accessibilityScreenOsReduceMotion,
                    style: TextStyle(
                      color: colors.textSubtle,
                      fontSize: 12,
                      height: 1.4,
                    ),
                  ),
                ),
            ],
          ),
          SettingsSection(
            title: l10n.settingsContrast,
            children: [
              Material(
                type: MaterialType.transparency,
                child: SwitchListTile(
                  key: const Key('accessibility-increased-contrast'),
                  value: settings.increasedContrast,
                  onChanged: settings.savingContrast
                      ? null
                      : (value) async {
                          final saved = await settings.setIncreasedContrast(
                            value,
                          );
                          if (!saved && context.mounted) {
                            showMessage(
                              context,
                              l10n.settingsIncreasedContrastSaveFailed,
                              isError: true,
                            );
                          }
                        },
                  title: Text(l10n.settingsIncreasedContrast),
                  subtitle: Text(l10n.settingsIncreasedContrastBody),
                ),
              ),
              if (MediaQuery.maybeOf(context)?.highContrast == true)
                Padding(
                  padding: const EdgeInsetsDirectional.fromSTEB(
                    Space.x16,
                    0,
                    Space.x16,
                    Space.x12,
                  ),
                  child: Text(
                    l10n.accessibilityScreenOsIncreasedContrast,
                    style: TextStyle(
                      color: context.colors.textSubtle,
                      fontSize: 12,
                      height: 1.4,
                    ),
                  ),
                ),
            ],
          ),
          SettingsSection(
            title: l10n.settingsImageDescriptionsSection,
            children: [
              Material(
                type: MaterialType.transparency,
                child: SwitchListTile(
                  key: const Key('accessibility-image-descriptions'),
                  value: settings.showImageDescriptions,
                  onChanged: settings.savingImageDescriptions
                      ? null
                      : (value) async {
                          final saved = await settings.setShowImageDescriptions(
                            value,
                          );
                          if (!saved && context.mounted) {
                            showMessage(
                              context,
                              l10n.settingsImageDescriptionsSaveFailed,
                              isError: true,
                            );
                          }
                        },
                  title: Text(l10n.settingsImageDescriptions),
                  subtitle: Text(l10n.settingsImageDescriptionsBody),
                ),
              ),
            ],
          ),
          const SizedBox(height: Space.x32),
        ],
      ),
    );
  }
}
