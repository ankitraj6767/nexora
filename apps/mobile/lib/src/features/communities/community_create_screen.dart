import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// Creates a community.
///
/// The visibility picker explains what each value *does* rather than naming it, because the three are not
/// degrees of the same thing: `RESTRICTED` publishes the community and hides its content, while `PRIVATE`
/// hides the community's existence entirely. Somebody creating a support group needs to know which of those
/// they are choosing.
class CommunityCreateScreen extends StatefulWidget {
  const CommunityCreateScreen({super.key});

  @override
  State<CommunityCreateScreen> createState() => _CommunityCreateScreenState();
}

class _CommunityCreateScreenState extends State<CommunityCreateScreen> {
  final _formKey = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _slug = TextEditingController();
  final _description = TextEditingController();

  String _visibility = 'PUBLIC';
  bool _approvalRequired = false;
  bool _postApprovalRequired = false;
  bool _memberInviteEnabled = true;
  bool _saving = false;
  bool _slugEdited = false;

  @override
  void initState() {
    super.initState();
    // The slug follows the name until the user touches it, then stops — a slug that keeps rewriting itself
    // after being deliberately set is the more annoying failure of the two.
    _name.addListener(() {
      if (_slugEdited) return;
      _slug.text = _slugify(_name.text);
    });
  }

  @override
  void dispose() {
    _name.dispose();
    _slug.dispose();
    _description.dispose();
    super.dispose();
  }

  static String _slugify(String value) => value
      .toLowerCase()
      .replaceAll(RegExp(r'[^a-z0-9\s-]'), '')
      .trim()
      .replaceAll(RegExp(r'[\s_]+'), '-')
      .replaceAll(RegExp('-+'), '-');

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    final l10n = L10n.of(context);
    setState(() => _saving = true);
    try {
      final community = await NexoraScope.of(context).communities.create(
            name: _name.text.trim(),
            slug: _slug.text.trim(),
            description: _description.text.trim().isEmpty ? null : _description.text.trim(),
            visibility: _visibility,
            approvalRequired: _approvalRequired,
            postApprovalRequired: _postApprovalRequired,
            memberInviteEnabled: _memberInviteEnabled,
          );
      if (!mounted) return;
      context.pushReplacement('/c/${community.id}');
      showMessage(context, l10n.communityCreateCreated);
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

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.communitiesCreate),
        actions: [
          Padding(
            padding: const EdgeInsets.all(Space.x8),
            child: FilledButton(
              onPressed: _saving ? null : _submit,
              style: FilledButton.styleFrom(minimumSize: const Size(64, 36)),
              child: _saving
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                    )
                  : Text(l10n.communityCreateSubmit),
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
              controller: _name,
              maxLength: 80,
              enabled: !_saving,
              textCapitalization: TextCapitalization.words,
              decoration: InputDecoration(labelText: l10n.communitySettingsName, counterText: ''),
              validator: (value) =>
                  (value?.trim().isEmpty ?? true) ? l10n.communityCreateNameRequired : null,
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _slug,
              maxLength: 60,
              enabled: !_saving,
              onChanged: (_) => _slugEdited = true,
              decoration: InputDecoration(
                labelText: l10n.communitySettingsAddress,
                prefixText: 'nexora.app/c/',
                counterText: '',
              ),
              validator: (value) {
                final text = value?.trim() ?? '';
                if (text.isEmpty) return l10n.communityCreateAddressRequired;
                if (!RegExp(r'^[a-z0-9][a-z0-9-]{1,58}[a-z0-9]$').hasMatch(text)) {
                  return l10n.communityCreateAddressInvalid;
                }
                return null;
              },
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _description,
              maxLines: 3,
              maxLength: 500,
              enabled: !_saving,
              textCapitalization: TextCapitalization.sentences,
              decoration: InputDecoration(
                labelText: l10n.communityCreateDescriptionLabel,
                alignLabelWithHint: true,
              ),
            ),
            const SizedBox(height: Space.x20),
            Text(
              l10n.communitySettingsVisibility,
              style: TextStyle(
                color: colors.textSubtle,
                fontSize: 11,
                fontWeight: FontWeight.w600,
                letterSpacing: 0.6,
              ),
            ),
            RadioGroup<String>(
              groupValue: _visibility,
              // Guarded inside rather than passing null: RadioGroup's onChanged is non-nullable, so the
              // "disabled while saving" state has to be expressed here.
              onChanged: (value) {
                if (_saving) return;
                setState(() {
                  _visibility = value ?? _visibility;
                  // A non-public community that anyone could join is a contradiction, so approval is
                  // switched on with it rather than left as a trap.
                  if (_visibility != 'PUBLIC') _approvalRequired = true;
                });
              },
              child: Column(
                children: [
                  for (final option in [
                    (
                      'PUBLIC',
                      l10n.communitySettingsVisibilityPublic,
                      l10n.communityCreatePublicBody,
                    ),
                    (
                      'RESTRICTED',
                      l10n.communitySettingsVisibilityRestricted,
                      l10n.communityCreateRestrictedBody,
                    ),
                    (
                      'PRIVATE',
                      l10n.communitySettingsVisibilityPrivate,
                      l10n.communityCreatePrivateBody,
                    ),
                  ])
                    RadioListTile<String>(
                      value: option.$1,
                      title: Text(option.$2),
                      subtitle: Text(option.$3),
                      contentPadding: EdgeInsets.zero,
                    ),
                ],
              ),
            ),
            const Divider(height: Space.x32),
            SwitchListTile(
              value: _approvalRequired,
              onChanged: _saving || _visibility != 'PUBLIC'
                  ? null
                  : (value) => setState(() => _approvalRequired = value),
              title: Text(l10n.communitySettingsReviewJoins),
              subtitle: Text(
                _visibility == 'PUBLIC'
                    ? l10n.communityCreateReviewJoinsBody
                    : l10n.communityCreateReviewJoinsForced,
                style: TextStyle(color: colors.textMuted, fontSize: 12),
              ),
              contentPadding: EdgeInsets.zero,
            ),
            SwitchListTile(
              value: _postApprovalRequired,
              onChanged: _saving ? null : (value) => setState(() => _postApprovalRequired = value),
              title: Text(l10n.communitySettingsReviewPosts),
              subtitle: Text(
                l10n.communityCreateReviewPostsBody,
                style: TextStyle(color: colors.textMuted, fontSize: 12),
              ),
              contentPadding: EdgeInsets.zero,
            ),
            SwitchListTile(
              value: _memberInviteEnabled,
              onChanged: _saving ? null : (value) => setState(() => _memberInviteEnabled = value),
              title: Text(l10n.communitySettingsMemberInvites),
              contentPadding: EdgeInsets.zero,
            ),
            const SizedBox(height: Space.x24),
            Text(
              l10n.communityCreateOwnerNote,
              style: TextStyle(color: colors.textSubtle, fontSize: 12, height: 1.4),
            ),
          ],
        ),
      ),
    );
  }
}
