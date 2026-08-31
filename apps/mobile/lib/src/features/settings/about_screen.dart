import 'package:flutter/material.dart';

import '../../config/environment.dart';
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
    final colors = context.colors;
    final services = NexoraScope.of(context);
    final config = services.config.config;

    return Scaffold(
      appBar: AppBar(title: const Text('About')),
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
            title: 'This build',
            children: [
              _InfoRow(label: 'App version', value: Environment.appVersion),
              _InfoRow(label: 'Platform', value: Environment.platform),
              _InfoRow(label: 'Server', value: Environment.apiBaseUrl),
              _InfoRow(label: 'Product name from server', value: config.productName),
            ],
          ),
          SettingsSection(
            title: 'What this server supports',
            footnote: 'Read from the server at startup. If something is off here, it is a server '
                'capability rather than a missing screen.',
            children: [
              _CapabilityRow(
                label: 'Photo posts',
                available: config.allowedImageTypes.isNotEmpty,
              ),
              _CapabilityRow(
                label: 'Video posts and reels',
                available: config.videoUploadAvailable,
                note: 'Needs a transcoder on the server',
              ),
              _CapabilityRow(
                label: 'Passkeys',
                available: config.capability('webauthn'),
              ),
              _CapabilityRow(
                label: 'Push notifications',
                // No provider and no device-token endpoint exist in this backend, so this is off by
                // construction rather than by configuration. Saying so beats a silent gap.
                available: false,
                note: 'Not built yet — in-app notifications work',
              ),
              _CapabilityRow(
                label: 'End-to-end encrypted messages',
                available: false,
                note: 'Messages use transport encryption; Nexora can read them',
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
          textAlign: TextAlign.right,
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
  final bool available;
  final String? note;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return ListTile(
      dense: true,
      leading: Icon(
        available ? Icons.check_circle_outline : Icons.remove_circle_outline,
        size: 18,
        color: available ? colors.success : colors.textSubtle,
      ),
      title: Text(label, style: const TextStyle(fontSize: 14)),
      subtitle: note == null
          ? null
          : Text(note!, style: TextStyle(color: colors.textSubtle, fontSize: 11)),
    );
  }
}
