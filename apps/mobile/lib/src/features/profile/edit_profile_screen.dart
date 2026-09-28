import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/profile.dart';
import '../../services/media_service.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/post_media.dart';
import '../../widgets/states.dart';

/// Edits what the API accepts for the caller's own profile.
///
/// `PATCH /users/me/profile` takes bio, pronouns, location, website, workplace and education, plus the
/// avatar and cover: an asset uploaded through the media pipeline (`avatarMediaId` / `coverMediaId`) or a
/// removal (`clearAvatar` / `clearCover`). A photo is applied as soon as its upload lands — the same as
/// onboarding's photo step — so it never waits on the text form's Save. The handle has its own route
/// (`PATCH /users/me/handle`, the Username row). The display name travels in the same PATCH, only when it
/// changed; the server's field codes (`BLANK`, `TOO_LONG`, `INVALID_CHARACTERS`) are shown as localised
/// errors under the field rather than as the server's English.
class EditProfileScreen extends StatefulWidget {
  const EditProfileScreen({super.key});

  @override
  State<EditProfileScreen> createState() => _EditProfileScreenState();
}

enum _ImageSlot { avatar, cover }

/// One photo being replaced: the picked bytes (shown at once), then the upload, then the PATCH.
class _ImageUpload {
  _ImageUpload(this.bytes, this.contentType);

  final Uint8List bytes;
  final String contentType;
  UploadPhase phase = UploadPhase.requestingTicket;
  double fraction = 0;
  String? error;
  bool applying = false;
  StreamSubscription<UploadProgress>? subscription;
}

class _EditProfileScreenState extends State<EditProfileScreen> {
  final _formKey = GlobalKey<FormState>();
  late final TextEditingController _displayName;
  late final TextEditingController _bio;
  late final TextEditingController _pronouns;
  late final TextEditingController _location;
  late final TextEditingController _website;
  late final TextEditingController _workplace;
  late final TextEditingController _education;

  final Map<_ImageSlot, _ImageUpload> _uploads = {};
  final Set<_ImageSlot> _removing = {};
  bool _saving = false;

  /// The server's refusal of the display name, localised, until the field is edited again.
  String? _displayNameError;

  @override
  void initState() {
    super.initState();
    final me = NexoraScope.of(context).session.me;
    _displayName = TextEditingController(text: me?.displayName ?? '');
    _bio = TextEditingController(text: me?.bio ?? '');
    _pronouns = TextEditingController(text: me?.pronouns ?? '');
    _location = TextEditingController(text: me?.locationText ?? '');
    _website = TextEditingController(text: me?.websiteUrl ?? '');
    _workplace = TextEditingController(text: me?.workplace ?? '');
    _education = TextEditingController(text: me?.education ?? '');
  }

  @override
  void dispose() {
    for (final upload in _uploads.values) {
      upload.subscription?.cancel();
    }
    _displayName.dispose();
    _bio.dispose();
    _pronouns.dispose();
    _location.dispose();
    _website.dispose();
    _workplace.dispose();
    _education.dispose();
    super.dispose();
  }

  // ------------------------------------------------------------------ photos

  Future<void> _choose(_ImageSlot slot) async {
    final l10n = L10n.of(context);
    final config = NexoraScope.of(context).config.config;
    final XFile? file;
    try {
      // Resized on pick: an avatar shows at most at 112 dp and a cover at screen width, so a 12-megapixel
      // original is upload budget spent on pixels nobody sees.
      file = await ImagePicker().pickImage(
        source: ImageSource.gallery,
        maxWidth: slot == _ImageSlot.avatar ? 1024 : 2048,
        maxHeight: slot == _ImageSlot.avatar ? 1024 : 2048,
      );
    } catch (_) {
      if (mounted) showMessage(context, l10n.composerCantOpenPhotos, isError: true);
      return;
    }
    if (file == null || !mounted) return;
    final bytes = await file.readAsBytes();
    if (!mounted) return;
    final type = file.mimeType ?? 'image/jpeg';
    if (!config.allowedImageTypes.contains(type)) {
      showMessage(context, l10n.composerUnsupportedType, isError: true);
      return;
    }
    if (bytes.length > config.maxImageBytes) {
      showMessage(context, l10n.composerImageTooLarge((config.maxImageBytes / (1024 * 1024)).round()),
          isError: true);
      return;
    }
    _uploads[slot]?.subscription?.cancel();
    setState(() => _uploads[slot] = _ImageUpload(bytes, type));
    _start(slot);
  }

  void _start(_ImageSlot slot) {
    final upload = _uploads[slot];
    if (upload == null) return;
    final services = NexoraScope.of(context);
    final l10n = L10n.of(context);
    upload.subscription?.cancel();
    setState(() {
      upload
        ..phase = UploadPhase.requestingTicket
        ..fraction = 0
        ..error = null
        ..applying = false;
    });
    upload.subscription = services.media.upload(bytes: upload.bytes, contentType: upload.contentType).listen(
      (progress) async {
        if (!mounted) return;
        setState(() {
          upload
            ..phase = progress.phase
            ..fraction = progress.fraction
            ..error = progress.phase == UploadPhase.failed ? (progress.error ?? l10n.composerUploadFailed) : null;
        });
        final uploaded = progress.phase == UploadPhase.processing || progress.phase == UploadPhase.ready;
        final assetId = progress.assetId;
        if (!uploaded || assetId == null || upload.applying) return;
        upload.applying = true;
        // The rest of the stream is processing polls the profile does not need to wait for: the server
        // accepts an uploaded asset and renders it once processed.
        await upload.subscription?.cancel();
        try {
          if (slot == _ImageSlot.avatar) {
            await services.profiles.updateOwn(avatarMediaId: assetId);
          } else {
            await services.profiles.updateOwn(coverMediaId: assetId);
          }
          await services.session.refreshProfile();
          if (!mounted) return;
          setState(() => _uploads.remove(slot));
          showMessage(context, slot == _ImageSlot.avatar ? l10n.editProfilePhotoUpdated : l10n.editProfileCoverUpdated);
        } catch (error) {
          if (mounted) {
            setState(() {
              upload
                ..applying = false
                ..phase = UploadPhase.failed
                ..error = describeError(error);
            });
          }
        }
      },
    );
  }

  Future<void> _remove(_ImageSlot slot) async {
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: slot == _ImageSlot.avatar ? l10n.editProfileRemovePhotoTitle : l10n.editProfileRemoveCoverTitle,
      message: l10n.editProfileRemoveImageBody,
      confirmLabel: l10n.actionRemove,
    );
    if (!ok || !mounted) return;
    final services = NexoraScope.of(context);
    setState(() => _removing.add(slot));
    try {
      if (slot == _ImageSlot.avatar) {
        await services.profiles.updateOwn(clearAvatar: true);
      } else {
        await services.profiles.updateOwn(clearCover: true);
      }
      await services.session.refreshProfile();
      if (mounted) showMessage(context, l10n.editProfileImageRemoved);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _removing.remove(slot));
    }
  }

  // -------------------------------------------------------------------- text

  Future<void> _save() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    setState(() {
      _saving = true;
      _displayNameError = null;
    });
    final services = NexoraScope.of(context);
    final name = _displayName.text.trim();
    // Absent leaves the name alone, so it is sent only when it changed — an untouched field never races
    // an edit made from another device.
    final nameChanged = name != (services.session.me?.displayName ?? '');
    try {
      await services.profiles.updateOwn(
        displayName: nameChanged ? name : null,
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
      showMessage(context, L10n.of(context).editProfileUpdated);
    } on ApiException catch (error) {
      if (!mounted) return;
      final nameError = _displayNameErrorFor(L10n.of(context), error, services.config.config.displayNameMaxChars);
      setState(() {
        _saving = false;
        _displayNameError = nameError;
      });
      // A refusal of the name is shown under the field; anything else as the usual message.
      if (nameError == null) showMessage(context, describeError(error), isError: true);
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
    final services = NexoraScope.of(context);
    final config = services.config.config;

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
            // Rebuilt from the session, so a photo applied here shows as soon as the profile refreshes.
            ListenableBuilder(
              listenable: services.session,
              builder: (context, _) => _images(context, services.session.me),
            ),
            const SizedBox(height: Space.x16),
            ListenableBuilder(
              listenable: services.session,
              builder: (context, _) {
                final handle = services.session.me?.handle;
                return ListTile(
                  contentPadding: EdgeInsets.zero,
                  minTileHeight: 48,
                  leading: const Icon(Icons.alternate_email),
                  title: Text(l10n.handleTitle),
                  subtitle: handle == null ? null : Text('@$handle'),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => context.push('/settings/username'),
                );
              },
            ),
            ListTile(
              contentPadding: EdgeInsets.zero,
              minTileHeight: 48,
              leading: const Icon(Icons.interests_outlined),
              title: Text(l10n.interestsTitle),
              subtitle: Text(l10n.interestsRowSubtitle),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => context.push('/settings/interests'),
            ),
            const SizedBox(height: Space.x8),
            TextFormField(
              key: const Key('edit-profile-display-name'),
              controller: _displayName,
              maxLength: config.displayNameMaxChars,
              enabled: !_saving,
              textCapitalization: TextCapitalization.words,
              decoration: InputDecoration(labelText: l10n.editProfileDisplayName, counterText: ''),
              forceErrorText: _displayNameError,
              onChanged: (_) {
                if (_displayNameError != null) setState(() => _displayNameError = null);
              },
              validator: (value) => displayNameProblem(l10n, value, config.displayNameMaxChars),
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _bio,
              maxLines: 4,
              maxLength: config.bioMaxChars,
              enabled: !_saving,
              textCapitalization: TextCapitalization.sentences,
              decoration: InputDecoration(labelText: l10n.editProfileBio, alignLabelWithHint: true),
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _pronouns,
              maxLength: 40,
              enabled: !_saving,
              decoration: InputDecoration(
                labelText: l10n.editProfilePronouns,
                counterText: '',
                helperText: l10n.appealStatementHint,
              ),
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _location,
              maxLength: 100,
              enabled: !_saving,
              decoration: InputDecoration(labelText: l10n.editProfileLocation, counterText: ''),
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _website,
              maxLength: 200,
              enabled: !_saving,
              keyboardType: TextInputType.url,
              decoration: InputDecoration(labelText: l10n.editProfileWebsite, counterText: ''),
              validator: (value) {
                final text = value?.trim() ?? '';
                if (text.isEmpty) return null;
                final uri = Uri.tryParse(text);
                // Scheme required. The server stores what it is given and clients render it as a link, so
                // a bare "example.com" would resolve as a relative path on the web client.
                if (uri == null || !uri.hasScheme || (uri.scheme != 'http' && uri.scheme != 'https')) {
                  return l10n.editProfileWebsiteInvalid;
                }
                return null;
              },
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _workplace,
              maxLength: 100,
              enabled: !_saving,
              decoration: InputDecoration(labelText: l10n.editProfileWorkplace, counterText: ''),
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _education,
              maxLength: 100,
              enabled: !_saving,
              decoration: InputDecoration(labelText: l10n.editProfileEducation, counterText: ''),
            ),
            const SizedBox(height: Space.x24),
            Text(
              l10n.editProfilePrivacyNote,
              style: TextStyle(color: colors.textSubtle, fontSize: 12),
            ),
          ],
        ),
      ),
    );
  }

  /// The cover, with the avatar over its leading edge, and a change/remove control for each.
  Widget _images(BuildContext context, Profile? me) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final coverUpload = _uploads[_ImageSlot.cover];
    final avatarUpload = _uploads[_ImageSlot.avatar];
    final coverUrl = me?.cover?.renditionFor(targetWidth: MediaQuery.sizeOf(context).width * 2)?.url;
    final hasCover = me?.coverMediaId != null || me?.cover != null;
    final hasAvatar = me?.avatarMediaId != null || me?.avatar != null;

    Widget cover;
    if (coverUpload != null) {
      cover = Image.memory(coverUpload.bytes, fit: BoxFit.cover, gaplessPlayback: true);
    } else if (coverUrl != null && coverUrl.isNotEmpty) {
      cover = CachedNetworkImage(
        imageUrl: coverUrl,
        fit: BoxFit.cover,
        errorWidget: (_, _, _) => ColoredBox(color: colors.surfaceSunken),
      );
    } else {
      cover = ColoredBox(color: colors.surfaceSunken);
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          image: true,
          label: hasCover ? l10n.editProfileCoverLabel : l10n.editProfileNoCover,
          child: ClipRRect(
            borderRadius: BorderRadius.circular(Radii.lg),
            child: AspectRatio(aspectRatio: 3, child: cover),
          ),
        ),
        _ImageControls(
          changeLabel: l10n.editProfileChangeCover,
          removeLabel: l10n.editProfileRemoveCover,
          canRemove: hasCover && coverUpload == null,
          busy: _removing.contains(_ImageSlot.cover) || (coverUpload != null && coverUpload.error == null),
          onChange: () => _choose(_ImageSlot.cover),
          onRemove: () => _remove(_ImageSlot.cover),
        ),
        if (coverUpload != null) _progress(context, _ImageSlot.cover, coverUpload),
        const SizedBox(height: Space.x8),
        Row(
          children: [
            Semantics(
              image: true,
              label: hasAvatar ? l10n.editProfilePhotoLabel : l10n.onboardingPhotoNone,
              child: avatarUpload != null
                  ? ClipOval(child: Image.memory(avatarUpload.bytes, width: 72, height: 72, fit: BoxFit.cover))
                  : Avatar(label: me?.title ?? '', seed: me?.userId, size: 72, image: me?.avatar),
            ),
            const SizedBox(width: Space.x12),
            Expanded(
              child: _ImageControls(
                changeLabel: l10n.editProfileChangePhoto,
                removeLabel: l10n.editProfileRemovePhoto,
                canRemove: hasAvatar && avatarUpload == null,
                busy: _removing.contains(_ImageSlot.avatar) || (avatarUpload != null && avatarUpload.error == null),
                onChange: () => _choose(_ImageSlot.avatar),
                onRemove: () => _remove(_ImageSlot.avatar),
              ),
            ),
          ],
        ),
        if (avatarUpload != null) _progress(context, _ImageSlot.avatar, avatarUpload),
      ],
    );
  }

  Widget _progress(BuildContext context, _ImageSlot slot, _ImageUpload upload) {
    final l10n = L10n.of(context);
    return Padding(
      padding: const EdgeInsetsDirectional.only(top: Space.x8),
      child: UploadProgressRow(
        label: upload.error != null
            ? l10n.composerUploadFailed
            : upload.phase == UploadPhase.processing || upload.phase == UploadPhase.ready || upload.applying
                ? l10n.onboardingPhotoApplying
                : l10n.composerUploading,
        fraction: upload.fraction,
        error: upload.error,
        onRetry: upload.error != null ? () => _start(slot) : null,
        onCancel: () {
          upload.subscription?.cancel();
          setState(() => _uploads.remove(slot));
        },
      ),
    );
  }
}

/// The display-name rules the server applies (`DisplayNames.normalise`), checked locally for a fast answer.
///
/// Length is in code points, as the server counts it, so an emoji is one character. The invisible and
/// reordering characters are the server's explicit list plus controls, separators and private use; the
/// server remains the authority, and its refusal is mapped by [_displayNameErrorFor].
@visibleForTesting
String? displayNameProblem(L10n l10n, String? value, int maxChars) {
  final name = (value ?? '').trim();
  if (name.isEmpty) return l10n.editProfileDisplayNameBlank;
  if (name.runes.length > maxChars) return l10n.editProfileDisplayNameTooLong(maxChars);
  if (name.runes.any(_refusedInName)) return l10n.editProfileDisplayNameInvalid;
  return null;
}

bool _refusedInName(int c) =>
    c < 0x20 ||
    (c >= 0x7F && c <= 0x9F) ||
    c == 0x2028 ||
    c == 0x2029 ||
    (c >= 0xD800 && c <= 0xDFFF) ||
    (c >= 0xE000 && c <= 0xF8FF) ||
    c >= 0xF0000 ||
    (c >= 0x202A && c <= 0x202E) ||
    (c >= 0x2066 && c <= 0x2069) ||
    c == 0x200B ||
    c == 0x200E ||
    c == 0x200F ||
    c == 0x061C ||
    (c >= 0x2060 && c <= 0x2064) ||
    c == 0xFEFF ||
    c == 0x00AD ||
    c == 0x115F ||
    c == 0x1160 ||
    c == 0x3164 ||
    c == 0xFFA0;

/// The localised copy for a server refusal of `displayName`, or null when the error is about something else.
String? _displayNameErrorFor(L10n l10n, ApiException error, int maxChars) {
  final code = error.fieldCode('displayName');
  final message = error.fieldMessage('displayName');
  if (code == null && message == null) return null;
  return switch (code) {
    'BLANK' => l10n.editProfileDisplayNameBlank,
    'TOO_LONG' => l10n.editProfileDisplayNameTooLong(maxChars),
    'INVALID_CHARACTERS' => l10n.editProfileDisplayNameInvalid,
    _ => message ?? error.message,
  };
}

class _ImageControls extends StatelessWidget {
  const _ImageControls({
    required this.changeLabel,
    required this.removeLabel,
    required this.canRemove,
    required this.busy,
    required this.onChange,
    required this.onRemove,
  });

  final String changeLabel;
  final String removeLabel;
  final bool canRemove;
  final bool busy;
  final VoidCallback onChange;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Wrap(
      spacing: Space.x4,
      children: [
        TextButton.icon(
          onPressed: busy ? null : onChange,
          icon: const Icon(Icons.photo_library_outlined, size: 18),
          label: Text(changeLabel),
          style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
        ),
        if (canRemove)
          TextButton.icon(
            onPressed: busy ? null : onRemove,
            icon: Icon(Icons.delete_outline, size: 18, color: colors.danger),
            label: Text(removeLabel, style: TextStyle(color: colors.danger)),
            style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
          ),
      ],
    );
  }
}
