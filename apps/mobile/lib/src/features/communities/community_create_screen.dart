import 'dart:async';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../services/community_service.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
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
  final _scroll = ScrollController();
  final _name = TextEditingController();
  final _slug = TextEditingController();
  final _description = TextEditingController();

  String _visibility = 'PUBLIC';
  bool _approvalRequired = false;
  bool _postApprovalRequired = false;
  bool _memberInviteEnabled = true;
  bool _saving = false;
  bool _slugEdited = false;
  bool _loadingReview = true,
      _reviewOnly = false,
      _retired = false,
      _reviewUnavailable = false,
      _checking = false;
  String? _attemptId;
  late final Services _services;
  late final int _epoch, _session;
  String? _owner;
  StreamSubscription<void>? _credentials;
  String? get _actor =>
      _services.api.hasSession &&
          _services.session.isValidated &&
          _services.session.status == AuthStatus.signedIn
      ? _services.session.profileCacheOwner
      : null;
  bool get _current =>
      mounted &&
      !_retired &&
      _owner != null &&
      _actor == _owner &&
      _services.api.credentialEpoch == _epoch &&
      _services.api.sessionGeneration == _session;
  bool get _disabled =>
      _saving ||
      _loadingReview ||
      _reviewOnly ||
      _retired ||
      _reviewUnavailable ||
      _checking;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _epoch = _services.api.credentialEpoch;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_checkScope);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _checkScope(),
    );
    // The slug follows the name until the user touches it, then stops — a slug that keeps rewriting itself
    // after being deliberately set is the more annoying failure of the two.
    _name.addListener(() {
      if (_slugEdited) return;
      _slug.text = _slugify(_name.text);
    });
    _loadReview();
  }

  void _checkScope() {
    if (_current || !mounted || _retired) return;
    setState(() {
      _retired = true;
      _saving = false;
      _checking = false;
      _attemptId = null;
      _slugEdited = true;
      _name.clear();
      _slug.clear();
      _description.clear();
      _visibility = 'PUBLIC';
      _approvalRequired = false;
      _postApprovalRequired = false;
      _memberInviteEnabled = true;
    });
  }

  void _showReviewAtTop() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_current && _scroll.hasClients) _scroll.jumpTo(0);
    });
  }

  Future<void> _loadReview() async {
    if (!_current) {
      _checkScope();
      return;
    }
    setState(() {
      _loadingReview = true;
      _reviewUnavailable = false;
    });
    try {
      final record = await _services.store.readCommunityCreateReview(_owner!);
      if (!_current) return;
      if (record != null) {
        final payload = record['payload'] as Map<String, dynamic>;
        if (!CommunityService.validCommunityCreateDraft(payload)) {
          throw const FormatException('Unconfirmed draft');
        }
        _slugEdited = true;
        _name.text = payload['name'] as String;
        _slug.text = payload['slug'] as String;
        _description.text = payload['description'] as String? ?? '';
        _visibility = payload['visibility'] as String;
        _approvalRequired = payload['approvalRequired'] as bool;
        _postApprovalRequired = payload['postApprovalRequired'] as bool;
        _memberInviteEnabled = payload['memberInviteEnabled'] as bool;
        _attemptId = record['attemptId'] as String;
      }
      setState(() {
        _reviewOnly = record != null;
        _loadingReview = false;
      });
      if (record != null) _showReviewAtTop();
    } catch (_) {
      if (_current) {
        setState(() {
          _reviewUnavailable = true;
          _loadingReview = false;
        });
        _showReviewAtTop();
      }
    }
  }

  @override
  void dispose() {
    _services.session.removeListener(_checkScope);
    _credentials?.cancel();
    _scroll.dispose();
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
    if (!_current ||
        _disabled ||
        !(_formKey.currentState?.validate() ?? false)) {
      return;
    }
    final l = L10n.of(context),
        owner = _owner!,
        storageGeneration = _services.store.privatePageGeneration;
    final payload = Map<String, Object?>.unmodifiable({
      'name': _name.text.trim(),
      'slug': _slug.text.trim().toLowerCase(),
      if (_description.text.trim().isNotEmpty)
        'description': _description.text.trim(),
      'visibility': _visibility,
      'approvalRequired': _approvalRequired,
      'postApprovalRequired': _postApprovalRequired,
      'memberInviteEnabled': _memberInviteEnabled,
    });
    if (!CommunityService.validCommunityCreateDraft(payload)) {
      showMessage(context, l.communityCreateDraftInvalid, isError: true);
      return;
    }
    final attempt =
        'community-${DateTime.now().microsecondsSinceEpoch.toRadixString(36)}-${Random.secure().nextInt(1 << 32).toRadixString(36)}-${Random.secure().nextInt(1 << 32).toRadixString(36)}';
    setState(() => _saving = true);
    bool reserved;
    try {
      reserved = await _services.store.reserveCommunityCreateReview(
        attempt,
        payload,
        viewerId: owner,
        generation: storageGeneration,
      );
    } catch (_) {
      if (mounted && _current) {
        setState(() => _saving = false);
        showMessage(context, l.communityCreateDraftUnavailable, isError: true);
      }
      return;
    }
    if (!_current) {
      if (reserved) {
        await _services.store
            .clearCommunityCreateReview(
              attempt,
              viewerId: owner,
              generation: storageGeneration,
            )
            .catchError((_) => false);
      }
      return;
    }
    if (!reserved) {
      setState(() => _saving = false);
      await _loadReview();
      if (mounted && _current && !_reviewOnly && !_reviewUnavailable) {
        showMessage(context, l.communityCreateDraftUnavailable, isError: true);
      }
      return;
    }
    _attemptId = attempt;
    try {
      final community = await _services.communities.createExact(owner, payload);
      if (!mounted || !_current) return;
      unawaited(
        _services.store
            .clearCommunityCreateReview(
              attempt,
              viewerId: owner,
              generation: storageGeneration,
            )
            .then<void>((_) {})
            .catchError((_) {}),
      );
      showMessage(context, l.communityCreateCreated);
      context.pushReplacement('/c/${community.id}');
    } catch (_) {
      if (_current) {
        setState(() {
          _saving = false;
          _reviewOnly = true;
        });
        _showReviewAtTop();
      }
    }
  }

  Future<void> _reviewCurrent() async {
    if (!_current || !_reviewOnly || _checking || _saving) return;
    final l = L10n.of(context), slug = _slug.text.trim().toLowerCase();
    setState(() => _checking = true);
    try {
      final community = await _services.communities.reviewCreatedSlug(
        _owner!,
        slug,
      );
      if (!mounted || !_current) return;
      showMessage(context, l.communityCreateCurrentFound);
      // This is a current owned community, not proof the attempted create committed.
      context.push('/c/${community.id}');
    } catch (_) {
      if (mounted && _current) {
        showMessage(context, l.communityCreateCurrentUnknown, isError: true);
      }
    } finally {
      if (_current) setState(() => _checking = false);
    }
  }

  Future<void> _discardReview() async {
    if (!_current ||
        !_reviewOnly ||
        _checking ||
        _saving ||
        _attemptId == null) {
      return;
    }
    final l = L10n.of(context),
        attempt = _attemptId!,
        owner = _owner!,
        generation = _services.store.privatePageGeneration;
    final ok = await confirmDestructive(
      context,
      title: l.communityCreateDiscardReview,
      message: l.communityCreateDiscardReviewBody,
      confirmLabel: l.communityCreateDiscardReview,
    );
    if (!ok || !_current) return;
    setState(() => _checking = true);
    var cleared = false;
    try {
      cleared = await _services.store.clearCommunityCreateReview(
        attempt,
        viewerId: owner,
        generation: generation,
      );
    } catch (_) {}
    if (!mounted || !_current) return;
    setState(() => _checking = false);
    if (!cleared) {
      showMessage(context, l.communityCreateDraftUnavailable, isError: true);
      return;
    }
    // Preserve the current draft for deliberate revision, not automatic replay.
    setState(() {
      _attemptId = null;
      _reviewOnly = false;
    });
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    if (_retired) {
      return Scaffold(
        appBar: AppBar(title: Text(l10n.communitiesCreate)),
        body: EmptyStateView(
          title: l10n.communitySettingsUnavailableTitle,
          message: l10n.communitySettingsUnavailableBody,
        ),
      );
    }
    if (_loadingReview) {
      return Scaffold(
        appBar: AppBar(title: Text(l10n.communitiesCreate)),
        body: const LoadingState(),
      );
    }
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.communitiesCreate),
        actions: [
          Padding(
            padding: const EdgeInsets.all(Space.x8),
            child: FilledButton(
              onPressed: _disabled ? null : _submit,
              style: FilledButton.styleFrom(minimumSize: const Size(64, 36)),
              child: _saving
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : Text(l10n.communityCreateSubmit),
            ),
          ),
        ],
      ),
      body: Form(
        key: _formKey,
        child: ListView(
          controller: _scroll,
          padding: const EdgeInsets.all(Space.x16),
          children: [
            if (_reviewUnavailable) ...[
              Text(l10n.communityCreateDraftUnavailable),
              TextButton(onPressed: _loadReview, child: Text(l10n.actionRetry)),
            ],
            if (_reviewOnly) ...[
              Text(l10n.communityCreateReviewRequired),
              Wrap(
                children: [
                  TextButton(
                    onPressed: _checking ? null : _reviewCurrent,
                    child: Text(l10n.communityCreateReviewServer),
                  ),
                  TextButton(
                    onPressed: _checking ? null : _discardReview,
                    child: Text(l10n.communityCreateDiscardReview),
                  ),
                ],
              ),
              const SizedBox(height: Space.x12),
            ],
            TextFormField(
              controller: _name,
              maxLength: 120,
              enabled: !_disabled,
              textCapitalization: TextCapitalization.words,
              decoration: InputDecoration(
                labelText: l10n.communitySettingsName,
                counterText: '',
              ),
              validator: (value) => (value?.trim().isEmpty ?? true)
                  ? l10n.communityCreateNameRequired
                  : null,
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _slug,
              maxLength: 60,
              enabled: !_disabled,
              onChanged: (_) => _slugEdited = true,
              decoration: InputDecoration(
                labelText: l10n.communitySettingsAddress,
                prefixText: 'nexora.app/c/',
                counterText: '',
              ),
              validator: (value) {
                final text = value?.trim() ?? '';
                if (text.isEmpty) return l10n.communityCreateAddressRequired;
                if (!RegExp(
                  r'^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$',
                ).hasMatch(text.toLowerCase())) {
                  return l10n.communityCreateAddressInvalid;
                }
                return null;
              },
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _description,
              maxLines: 3,
              maxLength: 2000,
              enabled: !_disabled,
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
                if (_disabled) return;
                setState(() {
                  _visibility = value ?? _visibility;
                  // PRIVATE always requires approval; RESTRICTED keeps posts members-only
                  // but may allow immediate joining.
                  if (_visibility == 'PRIVATE') _approvalRequired = true;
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
              onChanged: _disabled || _visibility == 'PRIVATE'
                  ? null
                  : (value) => setState(() => _approvalRequired = value),
              title: Text(l10n.communitySettingsReviewJoins),
              subtitle: Text(
                _visibility != 'PRIVATE'
                    ? l10n.communityCreateReviewJoinsBody
                    : l10n.communityCreateReviewJoinsForced,
                style: TextStyle(color: colors.textMuted, fontSize: 12),
              ),
              contentPadding: EdgeInsets.zero,
            ),
            SwitchListTile(
              value: _postApprovalRequired,
              onChanged: _disabled
                  ? null
                  : (value) => setState(() => _postApprovalRequired = value),
              title: Text(l10n.communitySettingsReviewPosts),
              subtitle: Text(
                l10n.communityCreateReviewPostsBody,
                style: TextStyle(color: colors.textMuted, fontSize: 12),
              ),
              contentPadding: EdgeInsets.zero,
            ),
            SwitchListTile(
              value: _memberInviteEnabled,
              onChanged: _disabled
                  ? null
                  : (value) => setState(() => _memberInviteEnabled = value),
              title: Text(l10n.communitySettingsMemberInvites),
              contentPadding: EdgeInsets.zero,
            ),
            const SizedBox(height: Space.x24),
            Text(
              l10n.communityCreateOwnerNote,
              style: TextStyle(
                color: colors.textSubtle,
                fontSize: 12,
                height: 1.4,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
