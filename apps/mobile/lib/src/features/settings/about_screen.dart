import 'package:flutter/material.dart';

import '../../config/environment.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../theme/brand.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// About, and an honest capability list.
///
/// The second half of this screen is unusual and deliberate: it names what this build **cannot** do, read
/// from the server's own configuration rather than from a hardcoded list. Brief §69 forbids claiming
/// functionality that is not implemented, and the constructive form of that rule is telling people plainly
/// where the edges are instead of letting them find out by tapping something that fails.
class AboutScreen extends StatelessWidget {
  const AboutScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final services = NexoraScope.of(context);
    final config = services.config.config;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.aboutScreenTitle)),
      body: ListView(
        children: [
          Padding(
            padding: const EdgeInsets.all(Space.x24),
            child: Column(
              children: [
                Text(
                  Brand.name,
                  style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                        fontWeight: FontWeight.w700,
                        color: colors.accent,
                      ),
                ),
                const SizedBox(height: Space.x4),
                Text(
                  Brand.tagline,
                  textAlign: TextAlign.center,
                  style: TextStyle(color: colors.textMuted),
                ),
              ],
            ),
          ),
          SettingsSection(
            title: l10n.aboutScreenThisBuild,
            children: [
              _InfoRow(label: l10n.aboutScreenAppVersion, value: Environment.appVersion),
              _InfoRow(label: l10n.aboutScreenPlatform, value: Environment.platform),
              _InfoRow(label: l10n.aboutScreenServer, value: Environment.apiBaseUrl),
              _InfoRow(label: l10n.aboutScreenProductName, value: config.productName),
            ],
          ),
          SettingsSection(
            title: l10n.aboutScreenSupports,
            footnote: l10n.aboutScreenSupportsFootnote,
            children: [
              _CapabilityRow(
                label: l10n.aboutScreenPhotoPosts,
                available: config.allowedImageTypes.isNotEmpty,
              ),
              _CapabilityRow(
                label: l10n.aboutScreenVideoPosts,
                available: config.videoUploadAvailable,
                note: l10n.aboutScreenVideoNote,
              ),
              _CapabilityRow(
                label: l10n.settingsPasskeys,
                available: config.webauthnAvailable,
              ),
              // Registration is an exact own device receipt, not proof a
              // provider delivered a notification. The meta config has no
              // provider-specific push availability flag.
              StreamBuilder<void>(
                stream: services.api.credentialEpochChanges,
                builder: (context, _) => AnimatedBuilder(
                  animation: services.session,
                  builder: (context, _) {
                    final registered = services.push.registered != null;
                    final configured = Environment.pushConfigured;
                    return _CapabilityRow(
                      label: l10n.aboutScreenPush,
                      available: registered ? true : configured ? null : false,
                      note: registered
                          ? l10n.aboutScreenPushRegisteredNote
                          : configured ? l10n.aboutScreenPushConfiguredNote : l10n.aboutScreenPushNote,
                    );
                  },
                ),
              ),
              _CapabilityRow(
                label: l10n.aboutScreenE2ee,
                available: false,
                note: l10n.aboutScreenE2eeNote(Brand.name),
              ),
            ],
          ),
          const SizedBox(height: Space.x32),
        ],
      ),
    );
  }
}

class _InfoRow extends StatelessWidget {
  const _InfoRow({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return ListTile(
      dense: true,
      title: Text(label, style: const TextStyle(fontSize: 14)),
      trailing: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 200),
        child: Text(
          value,
          textAlign: TextAlign.end,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(color: colors.textMuted, fontSize: 12),
        ),
      ),
    );
  }
}

class _CapabilityRow extends StatelessWidget {
  const _CapabilityRow({required this.label, required this.available, this.note});

  final String label;
  final bool? available;
  final String? note;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return ListTile(
      dense: true,
      leading: Icon(
        available == true ? Icons.check_circle_outline :
            available == false ? Icons.remove_circle_outline : Icons.info_outline,
        size: 18,
        color: available == true ? colors.success : colors.textSubtle,
      ),
      title: Text(label, style: const TextStyle(fontSize: 14)),
      subtitle: note == null
          ? null
          : Text(note!, style: TextStyle(color: colors.textSubtle, fontSize: 11)),
    );
  }
}
