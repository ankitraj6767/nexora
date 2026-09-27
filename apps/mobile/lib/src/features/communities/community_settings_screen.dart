import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// Owner and admin settings for a community: description, visibility, approval, rules.
class CommunitySettingsScreen extends StatefulWidget {
  const CommunitySettingsScreen({super.key, required this.communityId});

  final String communityId;

  @override
  State<CommunitySettingsScreen> createState() => _CommunitySettingsScreenState();
}

class _CommunitySettingsScreenState extends State<CommunitySettingsScreen> {
  Community? _community;
  List<CommunityRule> _rules = const [];
  Object? _error;
  bool _loading = true;
  bool _busy = false;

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
    final services = NexoraScope.of(context);
    try {
      final community = await services.communities.byId(widget.communityId);
      final rules =
          await services.communities.rules(widget.communityId).catchError((_) => <CommunityRule>[]);
      if (!mounted) return;
      setState(() {
        _community = community;
        _rules = rules;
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

  Future<void> _patch(Map<String, Object?> changes) async {
    setState(() => _busy = true);
    try {
      await NexoraScope.of(context).communities.update(widget.communityId, changes);
      await _load();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _editDescription() async {
    final l10n = L10n.of(context);
    final controller = TextEditingController(text: _community?.description ?? '');
    final result = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(l10n.communitySettingsDescription),
        content: TextField(
          controller: controller,
          maxLines: 4,
          maxLength: 500,
          autofocus: true,
          textCapitalization: TextCapitalization.sentences,
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: Text(l10n.actionCancel),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(controller.text.trim()),
            child: Text(l10n.actionSave),
          ),
        ],
      ),
    );
    controller.dispose();
    if (result == null || !mounted) return;
    await _patch({'description': result});
  }

  Future<void> _addRule() async {
    final l10n = L10n.of(context);
    final title = TextEditingController();
    final detail = TextEditingController();
    final saved = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(l10n.communitySettingsAddRule),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              controller: title,
              autofocus: true,
              maxLength: 120,
              decoration: InputDecoration(labelText: l10n.communitySettingsRuleLabel, counterText: ''),
            ),
            const SizedBox(height: Space.x12),
            TextField(
              controller: detail,
              maxLines: 3,
              maxLength: 300,
              decoration: InputDecoration(labelText: l10n.communitySettingsRuleDetailLabel),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: Text(l10n.actionCancel),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: Text(l10n.communitySettingsAdd),
          ),
        ],
      ),
    );
    final ruleTitle = title.text.trim();
    final ruleDetail = detail.text.trim();
    title.dispose();
    detail.dispose();
    if (saved != true || ruleTitle.isEmpty || !mounted) return;

    try {
      await NexoraScope.of(context).communities.addRule(
            widget.communityId,
            title: ruleTitle,
            detail: ruleDetail.isEmpty ? null : ruleDetail,
          );
      await _load();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _removeRule(CommunityRule rule) async {
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: l10n.communitySettingsRemoveRuleTitle,
      message: l10n.communitySettingsRemoveRuleBody,
      confirmLabel: l10n.actionRemove,
      cancelLabel: l10n.actionCancel,
    );
    if (!ok || !mounted) return;
    try {
      await NexoraScope.of(context).communities.removeRule(widget.communityId, rule.id);
      await _load();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _postAnnouncement() async {
    final l10n = L10n.of(context);
    final controller = TextEditingController();
    final saved = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(l10n.communitySettingsNewAnnouncement),
        content: TextField(
          controller: controller,
          maxLines: 4,
          maxLength: 500,
          autofocus: true,
          textCapitalization: TextCapitalization.sentences,
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: Text(l10n.actionCancel),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: Text(l10n.actionPost),
          ),
        ],
      ),
    );
    final body = controller.text.trim();
    controller.dispose();
    if (saved != true || body.isEmpty || !mounted) return;

    try {
      await NexoraScope.of(context).communities.postAnnouncement(widget.communityId, body);
      if (mounted) showMessage(context, l10n.communitySettingsAnnouncementPosted);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _delete() async {
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: l10n.communitySettingsDeleteTitle,
      message: l10n.communitySettingsDeleteBody,
      confirmLabel: l10n.actionDelete,
      cancelLabel: l10n.actionCancel,
    );
    if (!ok || !mounted) return;
    try {
      await NexoraScope.of(context).communities.delete(widget.communityId);
      if (!mounted) return;
      context.go('/communities');
      showMessage(context, l10n.communitySettingsDeleted);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final community = _community;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.communitySettingsTitle)),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : community == null
                  ? EmptyStateView(
                      title: l10n.communitySettingsUnavailableTitle,
                      message: l10n.communitySettingsUnavailableBody,
                    )
                  : ListView(
                      children: [
                        SettingsSection(
                          title: l10n.communitySettingsAbout,
                          children: [
                            ListTile(
                              title: Text(l10n.communitySettingsName),
                              subtitle: Text(community.name,
                                  style: TextStyle(color: colors.textMuted, fontSize: 12)),
                            ),
                            ListTile(
                              title: Text(l10n.communitySettingsAddress),
                              subtitle: Text('nexora.app/c/${community.slug}',
                                  style: TextStyle(color: colors.textMuted, fontSize: 12)),
                            ),
                            ListTile(
                              onTap: _busy ? null : _editDescription,
                              title: Text(l10n.communitySettingsDescription),
                              subtitle: Text(
                                community.description?.isNotEmpty == true
                                    ? community.description!
                                    : l10n.communitySettingsNotSet,
                                style: TextStyle(color: colors.textMuted, fontSize: 12),
                              ),
                              trailing: const Icon(Icons.edit_outlined, size: 18),
                            ),
                          ],
                        ),
                        SettingsSection(
                          title: l10n.communitySettingsVisibility,
                          footnote: l10n.communitySettingsVisibilityFootnote,
                          children: [
                            RadioGroup<String>(
                              groupValue: community.visibility,
                              onChanged: (value) {
                                if (_busy || value == null) return;
                                _patch({'visibility': value});
                              },
                              child: Column(
                                children: [
                                  for (final option in const ['PUBLIC', 'RESTRICTED', 'PRIVATE'])
                                    RadioListTile<String>(
                                      value: option,
                                      title: Text(switch (option) {
                                        'PUBLIC' => l10n.communitySettingsVisibilityPublic,
                                        'RESTRICTED' => l10n.communitySettingsVisibilityRestricted,
                                        _ => l10n.communitySettingsVisibilityPrivate,
                                      }),
                                    ),
                                ],
                              ),
                            ),
                          ],
                        ),
                        SettingsSection(
                          title: l10n.communitySettingsJoiningPosting,
                          children: [
                            SwitchListTile(
                              value: community.approvalRequired,
                              onChanged: _busy || community.visibility != 'PUBLIC'
                                  ? null
                                  : (value) => _patch({'approvalRequired': value}),
                              title: Text(l10n.communitySettingsReviewJoins),
                            ),
                            SwitchListTile(
                              value: community.postApprovalRequired,
                              onChanged:
                                  _busy ? null : (value) => _patch({'postApprovalRequired': value}),
                              title: Text(l10n.communitySettingsReviewPosts),
                            ),
                            SwitchListTile(
                              value: community.memberInviteEnabled,
                              onChanged:
                                  _busy ? null : (value) => _patch({'memberInviteEnabled': value}),
                              title: Text(l10n.communitySettingsMemberInvites),
                            ),
                          ],
                        ),
                        SettingsSection(
                          title: l10n.communitiesRules,
                          children: [
                            for (final rule in _rules)
                              ListTile(
                                leading: Text(
                                  '${rule.position}',
                                  style: TextStyle(color: colors.textSubtle),
                                ),
                                title: Text(rule.title, style: const TextStyle(fontSize: 14)),
                                subtitle: rule.detail == null || rule.detail!.isEmpty
                                    ? null
                                    : Text(rule.detail!,
                                        style: TextStyle(color: colors.textMuted, fontSize: 12)),
                                trailing: IconButton(
                                  onPressed: () => _removeRule(rule),
                                  icon: const Icon(Icons.delete_outline),
                                  iconSize: 18,
                                  color: colors.danger,
                                  tooltip: l10n.actionRemove,
                                ),
                              ),
                            ListTile(
                              onTap: _addRule,
                              leading: Icon(Icons.add, color: colors.accent),
                              title: Text(l10n.communitySettingsAddRule, style: TextStyle(color: colors.accent)),
                            ),
                          ],
                        ),
                        SettingsSection(
                          children: [
                            ListTile(
                              onTap: _postAnnouncement,
                              leading: const Icon(Icons.campaign_outlined),
                              title: Text(l10n.communitySettingsPostAnnouncement),
                            ),
                            ListTile(
                              onTap: () => context.push('/c/${widget.communityId}/members'),
                              leading: const Icon(Icons.people_outline),
                              title: Text(l10n.communitySettingsManageMembers),
                              trailing: const Icon(Icons.chevron_right),
                            ),
                          ],
                        ),
                        if (community.isOwner)
                          SettingsSection(
                            children: [
                              ListTile(
                                onTap: _delete,
                                leading: Icon(Icons.delete_forever_outlined, color: colors.danger),
                                title: Text(l10n.communitySettingsDeleteCommunity,
                                    style: TextStyle(color: colors.danger)),
                              ),
                            ],
                          ),
                        const SizedBox(height: Space.x32),
                      ],
                    ),
    );
  }
}
