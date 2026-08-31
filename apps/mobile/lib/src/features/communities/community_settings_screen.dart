import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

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
    final controller = TextEditingController(text: _community?.description ?? '');
    final result = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Description'),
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
            child: const Text('Cancel'),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(controller.text.trim()),
            child: const Text('Save'),
          ),
        ],
      ),
    );
    controller.dispose();
    if (result == null || !mounted) return;
    await _patch({'description': result});
  }

  Future<void> _addRule() async {
    final title = TextEditingController();
    final detail = TextEditingController();
    final saved = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Add a rule'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              controller: title,
              autofocus: true,
              maxLength: 120,
              decoration: const InputDecoration(labelText: 'Rule', counterText: ''),
            ),
            const SizedBox(height: Space.x12),
            TextField(
              controller: detail,
              maxLines: 3,
              maxLength: 300,
              decoration: const InputDecoration(labelText: 'Detail (optional)'),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: const Text('Cancel'),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('Add'),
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
    final ok = await confirmDestructive(
      context,
      title: 'Remove this rule?',
      message: 'The other rules keep their numbers, because past moderation decisions refer to them by '
          'position.',
      confirmLabel: 'Remove',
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
    final controller = TextEditingController();
    final saved = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('New announcement'),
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
            child: const Text('Cancel'),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('Post'),
          ),
        ],
      ),
    );
    final body = controller.text.trim();
    controller.dispose();
    if (saved != true || body.isEmpty || !mounted) return;

    try {
      await NexoraScope.of(context).communities.postAnnouncement(widget.communityId, body);
      if (mounted) showMessage(context, 'Announcement posted');
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _delete() async {
    final ok = await confirmDestructive(
      context,
      title: 'Delete this community?',
      message: 'Its posts, members and rules all go. This cannot be undone.',
      confirmLabel: 'Delete',
    );
    if (!ok || !mounted) return;
    try {
      await NexoraScope.of(context).communities.delete(widget.communityId);
      if (!mounted) return;
      context.go('/communities');
      showMessage(context, 'Community deleted');
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final community = _community;

    return Scaffold(
      appBar: AppBar(title: const Text('Community settings')),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : community == null
                  ? const EmptyStateView(title: 'Unavailable', message: 'Could not load this community.')
                  : ListView(
                      children: [
                        SettingsSection(
                          title: 'About',
                          children: [
                            ListTile(
                              title: const Text('Name'),
                              subtitle: Text(community.name,
                                  style: TextStyle(color: colors.textMuted, fontSize: 12)),
                            ),
                            ListTile(
                              title: const Text('Address'),
                              subtitle: Text('nexora.app/c/${community.slug}',
                                  style: TextStyle(color: colors.textMuted, fontSize: 12)),
                            ),
                            ListTile(
                              onTap: _busy ? null : _editDescription,
                              title: const Text('Description'),
                              subtitle: Text(
                                community.description?.isNotEmpty == true
                                    ? community.description!
                                    : 'Not set',
                                style: TextStyle(color: colors.textMuted, fontSize: 12),
                              ),
                              trailing: const Icon(Icons.edit_outlined, size: 18),
                            ),
                          ],
                        ),
                        SettingsSection(
                          title: 'Who can see it',
                          footnote: 'Private communities are hidden entirely — people who are not members '
                              'cannot tell they exist.',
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
                                        'PUBLIC' => 'Public',
                                        'RESTRICTED' => 'Restricted',
                                        _ => 'Private',
                                      }),
                                    ),
                                ],
                              ),
                            ),
                          ],
                        ),
                        SettingsSection(
                          title: 'Joining and posting',
                          children: [
                            SwitchListTile(
                              value: community.approvalRequired,
                              onChanged: _busy || community.visibility != 'PUBLIC'
                                  ? null
                                  : (value) => _patch({'approvalRequired': value}),
                              title: const Text('Review join requests'),
                            ),
                            SwitchListTile(
                              value: community.postApprovalRequired,
                              onChanged:
                                  _busy ? null : (value) => _patch({'postApprovalRequired': value}),
                              title: const Text('Review posts before they appear'),
                            ),
                            SwitchListTile(
                              value: community.memberInviteEnabled,
                              onChanged:
                                  _busy ? null : (value) => _patch({'memberInviteEnabled': value}),
                              title: const Text('Members can invite people'),
                            ),
                          ],
                        ),
                        SettingsSection(
                          title: 'Rules',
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
                                  tooltip: 'Remove',
                                ),
                              ),
                            ListTile(
                              onTap: _addRule,
                              leading: Icon(Icons.add, color: colors.accent),
                              title: Text('Add a rule', style: TextStyle(color: colors.accent)),
                            ),
                          ],
                        ),
                        SettingsSection(
                          children: [
                            ListTile(
                              onTap: _postAnnouncement,
                              leading: const Icon(Icons.campaign_outlined),
                              title: const Text('Post an announcement'),
                            ),
                            ListTile(
                              onTap: () => context.push('/c/${widget.communityId}/members'),
                              leading: const Icon(Icons.people_outline),
                              title: const Text('Manage members'),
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
                                title: Text('Delete community',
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
