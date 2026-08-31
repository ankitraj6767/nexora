import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// Edits the fields the API actually accepts.
///
/// `PATCH /users/me/profile` takes exactly six: bio, pronouns, location, website, workplace, education.
/// **Display name, handle and avatar are not among them**, so they are not offered — a disabled avatar
/// picker or a name field that silently discards its value would be worse than their absence, and brief
/// §69 rules out an affordance that cannot work. The absence is stated on screen rather than left as a
/// puzzle.
class EditProfileScreen extends StatefulWidget {
  const EditProfileScreen({super.key});

  @override
  State<EditProfileScreen> createState() => _EditProfileScreenState();
}

class _EditProfileScreenState extends State<EditProfileScreen> {
  final _formKey = GlobalKey<FormState>();
  late final TextEditingController _bio;
  late final TextEditingController _pronouns;
  late final TextEditingController _location;
  late final TextEditingController _website;
  late final TextEditingController _workplace;
  late final TextEditingController _education;

  bool _saving = false;

  @override
  void initState() {
    super.initState();
    final me = NexoraScope.of(context).session.me;
    _bio = TextEditingController(text: me?.bio ?? '');
    _pronouns = TextEditingController(text: me?.pronouns ?? '');
    _location = TextEditingController(text: me?.locationText ?? '');
    _website = TextEditingController(text: me?.websiteUrl ?? '');
    _workplace = TextEditingController(text: me?.workplace ?? '');
    _education = TextEditingController(text: me?.education ?? '');
  }

  @override
  void dispose() {
    _bio.dispose();
    _pronouns.dispose();
    _location.dispose();
    _website.dispose();
    _workplace.dispose();
    _education.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    setState(() => _saving = true);
    final services = NexoraScope.of(context);
    try {
      await services.profiles.updateOwn(
        bio: _bio.text.trim(),
        pronouns: _pronouns.text.trim(),
        locationText: _location.text.trim(),
        websiteUrl: _website.text.trim(),
        workplace: _workplace.text.trim(),
        education: _education.text.trim(),
      );
      // The session holds the profile every screen renders from, so it has to be refreshed or the
      // profile screen shows the old bio until the next cold start.
      await services.session.refreshProfile();
      if (!mounted) return;
      Navigator.of(context).pop();
      showMessage(context, 'Profile updated');
    } catch (error) {
      if (!mounted) return;
      setState(() => _saving = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final config = NexoraScope.of(context).config.config;

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.profileEdit),
        actions: [
          Padding(
            padding: const EdgeInsets.all(Space.x8),
            child: FilledButton(
              onPressed: _saving ? null : _save,
              style: FilledButton.styleFrom(minimumSize: const Size(64, 36)),
              child: _saving
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                    )
                  : Text(l10n.actionSave),
            ),
          ),
        ],
      ),
      body: Form(
        key: _formKey,
        child: ListView(
          padding: const EdgeInsets.all(Space.x16),
          children: [
            TextFormField(
              controller: _bio,
              maxLines: 4,
              maxLength: config.bioMaxChars,
              enabled: !_saving,
              textCapitalization: TextCapitalization.sentences,
              decoration: const InputDecoration(labelText: 'Bio', alignLabelWithHint: true),
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _pronouns,
              maxLength: 40,
              enabled: !_saving,
              decoration: const InputDecoration(
                labelText: 'Pronouns',
                counterText: '',
                helperText: 'Optional',
              ),
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _location,
              maxLength: 100,
              enabled: !_saving,
              decoration: const InputDecoration(labelText: 'Location', counterText: ''),
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _website,
              maxLength: 200,
              enabled: !_saving,
              keyboardType: TextInputType.url,
              decoration: const InputDecoration(labelText: 'Website', counterText: ''),
              validator: (value) {
                final text = value?.trim() ?? '';
                if (text.isEmpty) return null;
                final uri = Uri.tryParse(text);
                // Scheme required. The server stores what it is given and clients render it as a link, so
                // a bare "example.com" would resolve as a relative path on the web client.
                if (uri == null || !uri.hasScheme || (uri.scheme != 'http' && uri.scheme != 'https')) {
                  return 'Start with http:// or https://';
                }
                return null;
              },
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _workplace,
              maxLength: 100,
              enabled: !_saving,
              decoration: const InputDecoration(labelText: 'Workplace', counterText: ''),
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _education,
              maxLength: 100,
              enabled: !_saving,
              decoration: const InputDecoration(labelText: 'Education', counterText: ''),
            ),
            const SizedBox(height: Space.x24),
            Container(
              padding: const EdgeInsets.all(Space.x12),
              decoration: BoxDecoration(
                color: colors.surfaceSunken,
                borderRadius: BorderRadius.circular(Radii.md),
              ),
              child: Row(
                children: [
                  Icon(Icons.info_outline, size: 16, color: colors.textMuted),
                  const SizedBox(width: Space.x8),
                  Expanded(
                    child: Text(
                      'Your name, username and photo can\u2019t be changed here yet — the API doesn\u2019t '
                      'accept them.',
                      style: TextStyle(color: colors.textMuted, fontSize: 12, height: 1.4),
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: Space.x16),
            Text(
              'Who can see each of these is controlled in Settings \u2192 Privacy.',
              style: TextStyle(color: colors.textSubtle, fontSize: 12),
            ),
          ],
        ),
      ),
    );
  }
}
