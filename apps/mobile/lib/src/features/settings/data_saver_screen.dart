import 'package:flutter/material.dart';

import '../../core/connectivity.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../services/settings_controller.dart';
import '../../widgets/states.dart';

/// Data saver: off, on mobile data (the default), or always.
///
/// A device setting like appearance and accessibility — the API has no account preference for it, and the right
/// answer depends on the connection this phone is on, not on the person. The screen says whether it is on right
/// now and why, so "on mobile data" is not a mystery on a phone that is on wifi.
class DataSaverScreen extends StatelessWidget {
  const DataSaverScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    final settings = services.settings;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.dataSaverTitle)),
      body: ListenableBuilder(
        listenable: Listenable.merge([
          settings,
          services.dataSaver,
          services.network,
        ]),
        builder: (context, _) => ListView(
          children: [
            SettingsSection(
              title: l10n.dataSaverTitle,
              footnote: services.dataSaver.active
                  ? l10n.dataSaverStatusOn
                  : services.network.kind == NetworkKind.unknown
                  ? l10n.dataSaverStatusOffUnknown
                  : l10n.dataSaverStatusOff,
              children: [
                RadioGroup<DataSaverMode>(
                  groupValue: settings.dataSaver,
                  onChanged: (value) =>
                      settings.setDataSaver(value ?? DataSaverMode.cellular),
                  child: Material(
                    type: MaterialType.transparency,
                    child: Column(
                      children: [
                        RadioListTile<DataSaverMode>(
                          value: DataSaverMode.cellular,
                          title: Text(l10n.dataSaverCellular),
                          subtitle: Text(l10n.dataSaverCellularBody),
                        ),
                        RadioListTile<DataSaverMode>(
                          value: DataSaverMode.always,
                          title: Text(l10n.dataSaverAlways),
                          subtitle: Text(l10n.dataSaverAlwaysBody),
                        ),
                        RadioListTile<DataSaverMode>(
                          value: DataSaverMode.off,
                          title: Text(l10n.dataSaverOff),
                          subtitle: Text(l10n.dataSaverOffBody),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
            SettingsSection(
              title: l10n.dataSaverEffectsTitle,
              children: [
                ListTile(
                  leading: const Icon(Icons.play_disabled_outlined),
                  title: Text(l10n.dataSaverEffectVideo),
                ),
                ListTile(
                  leading: const Icon(Icons.image_outlined),
                  title: Text(l10n.dataSaverEffectImages),
                ),
                ListTile(
                  leading: const Icon(Icons.link),
                  title: Text(l10n.dataSaverEffectPreviews),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
