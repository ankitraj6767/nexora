import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/profile.dart';
import '../../models/settings.dart';
import '../../services/media_service.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/birthday_format.dart';
import '../../util/profile_link_rules.dart';
import '../../widgets/avatar.dart';
import '../../widgets/post_media.dart';
import '../../widgets/states.dart';
import 'profile_links_editor.dart';

/// Edits what the API accepts for the caller's own profile.
///
/// `PATCH /users/me/profile` takes bio, pronouns, location, links, workplace and education, plus the
/// avatar and cover: an asset uploaded through the media pipeline (`avatarMediaId` / `coverMediaId`) or a
/// removal (`clearAvatar` / `clearCover`). A photo is applied only after its exact current owned READY image
/// is confirmed, independently of the text form's Save. The handle has its own route
/// (`PATCH /users/me/handle`, the Username row). The display name travels in the same PATCH, only when it
/// changed; the server's field codes (`BLANK`, `TOO_LONG`, `INVALID_CHARACTERS`) are shown as localised
/// errors under the field rather than as the server's English.
///
/// **Links** (V1074) replaced the single website: up to five, added, removed and reordered in
/// [ProfileLinksEditor], checked locally by [ProfileLinkRules] and sent as the whole list only when it
/// changed (the first is what older clients show as the website). **Birthday**: the date is shown read-only;
/// whether a visible birthday includes the year (`showBirthYear`) travels in the same PATCH, and who may see it
/// at all is the privacy setting `privacy.profile.birthday_visibility`, saved through `PATCH /privacy/settings`
/// only when it moved. For a minor that setting is forced to `NO_ONE`, so the control is replaced by the reason.
class EditProfileScreen extends StatefulWidget {
  const EditProfileScreen({super.key, this.photoPicker});

  /// Optional gallery adapter for deterministic host tests. The ordinary
  /// editor uses the platform image picker.
  final Future<XFile?> Function(bool avatar)? photoPicker;

  @override
  State<EditProfileScreen> createState() => _EditProfileScreenState();
}

enum _ImageSlot { avatar, cover }

/// One photo being replaced: the picked bytes (shown at once), then the upload, then the PATCH.
class _ImageUpload {
  _ImageUpload(this.bytes, this.contentType, this.previousAssetId);

  final Uint8List bytes;
  final String contentType;
  final String? previousAssetId;
  String? assetId;
  int serial = 0;
  bool finished = false, terminalFailure = false, attachAttempted = false;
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
  late final TextEditingController _workplace;
  late final TextEditingController _education;

  final Map<_ImageSlot, _ImageUpload> _uploads = {};
  final Set<_ImageSlot> _removing = {};
  bool _saving = false,
      _loading = true,
      _retired = false,
      _reviewOnly = false,
      _picking = false;
  Object? _loadError;
  String? _reviewMessage;
  late final Services _services;
  String? _owner;
  late int _session, _epoch;
  int _generation = 0, _profileRevision = 0;
  StreamSubscription<void>? _credentials;
  final _scopeRetired = ValueNotifier(false);
  Profile? _baseline, _renderProfile;
  String? get _actor =>
      _services.api.hasSession &&
          _services.session.isValidated &&
          _services.session.status == AuthStatus.signedIn
      ? _services.session.profileCacheOwner
      : null;
  bool get _ownsScope =>
      mounted &&
      !_retired &&
      _owner != null &&
      _actor == _owner &&
      _session == _services.api.sessionGeneration &&
      _epoch == _services.api.credentialEpoch;
  bool _current(int generation) => _ownsScope && _generation == generation;
  bool get _editable =>
      _ownsScope && !_loading && _loadError == null && !_reviewOnly && !_saving;
  bool _uploadCurrent(_ImageSlot slot, _ImageUpload upload, int generation) =>
      _current(generation) && identical(_uploads[slot], upload) && !_reviewOnly;

  /// The server's refusal of the display name, localised, until the field is edited again.
  String? _displayNameError;

  /// The links as saved, and as edited.
  late List<ProfileLink> _savedLinks;
  late List<ProfileLink> _links;

  /// The server's refusals of the links, mapped to rows; cleared on the next edit.
  Map<int, ProfileLinkProblem> _linkServerProblems = const {};

  late bool _showBirthYear;

  /// The birthday's privacy setting: loaded after the screen opens, so the rest of the form never waits on it.
  PrivacySettings? _privacy;
  Object? _privacyError;
  bool _privacyLoading = true;
  String? _birthdayVisibility;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _session = _services.api.sessionGeneration;
    _epoch = _services.api.credentialEpoch;
    _displayName = TextEditingController();
    _bio = TextEditingController();
    _pronouns = TextEditingController();
    _location = TextEditingController();
    _workplace = TextEditingController();
    _education = TextEditingController();
    _savedLinks = const [];
    _links = const [];
    _showBirthYear = false;
    _services.session.addListener(_syncScope);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _syncScope(),
    );
    _initialize();
  }

  void _clearPrivate() {
    for (final upload in _uploads.values) {
      unawaited(upload.subscription?.cancel());
    }
    _uploads.clear();
    _removing.clear();
    _picking = false;
    for (final controller in [
      _displayName,
      _bio,
      _pronouns,
      _location,
      _workplace,
      _education,
    ]) {
      controller.clear();
    }
    _savedLinks = const [];
    _links = const [];
    _showBirthYear = false;
    _baseline = null;
    _renderProfile = null;
    _privacy = null;
    _privacyError = null;
    _birthdayVisibility = null;
    _privacyLoading = false;
    _displayNameError = null;
    _linkServerProblems = const {};
  }

  void _syncScope() {
    if (!mounted || _retired) return;
    final actor = _actor,
        generation = _services.api.sessionGeneration,
        epoch = _services.api.credentialEpoch;
    if (_owner == null && actor != null) {
      _owner = actor;
      _session = generation;
      _epoch = epoch;
      _initialize();
      return;
    }
    if (actor == _owner && generation == _session && epoch == _epoch) return;
    _generation++;
    _scopeRetired.value = true;
    _clearPrivate();
    setState(() {
      _retired = true;
      _loading = false;
      _saving = false;
      _reviewOnly = false;
      _reviewMessage = null;
      _loadError = null;
    });
  }

  bool _adoptReceipt(Profile profile, int generation) {
    final owner = _owner;
    return owner != null &&
        _current(generation) &&
        _services.session.adoptOwnProfileReceipt(
          profile,
          owner: owner,
          generation: _session,
          epoch: _epoch,
        ) &&
        _current(generation);
  }

  void _populate(Profile profile) {
    _displayName.text = profile.displayName ?? '';
    _bio.text = profile.bio ?? '';
    _pronouns.text = profile.pronouns ?? '';
    _location.text = profile.locationText ?? '';
    _workplace.text = profile.workplace ?? '';
    _education.text = profile.education ?? '';
    _savedLinks = List.unmodifiable(profile.links);
    _links = _savedLinks;
    _showBirthYear = profile.showBirthYear == true;
    _baseline = profile;
    _renderProfile = profile;
    _profileRevision++;
    _displayNameError = null;
    _linkServerProblems = const {};
  }

  Future<void> _initialize() async {
    if (!_ownsScope || _saving) return;
    final generation = ++_generation, owner = _owner!;
    _clearPrivate();
    setState(() {
      _loading = true;
      _loadError = null;
      _reviewOnly = false;
      _reviewMessage = null;
      _privacyLoading = true;
    });
    try {
      final profile = await _services.profiles.ownExact(owner);
      if (!_current(generation) || !_adoptReceipt(profile, generation)) return;
      setState(() {
        _populate(profile);
        _loading = false;
      });
      await _loadPrivacy();
    } catch (error) {
      if (_current(generation)) {
        setState(() {
          _loadError = error;
          _loading = false;
        });
      }
    }
  }

  static const _birthdayKey = 'privacy.profile.birthday_visibility';

  /// The levels `privacy.profile.birthday_visibility` takes (`PrivacyLevel`), widest first.
  static const _birthdayLevels = [
    'EVERYONE',
    'FOLLOWERS',
    'FRIENDS_OF_FRIENDS',
    'FRIENDS',
    'CLOSE_FRIENDS',
    'NO_ONE',
  ];

  Future<void> _loadPrivacy() async {
    if (!_editable) return;
    final generation = _generation;
    setState(() {
      _privacyLoading = true;
      _privacyError = null;
    });
    try {
      final privacy = await _services.account.privacySettings();
      if (!_current(generation)) return;
      setState(() {
        _privacy = privacy;
        final current = privacy.byKey(_birthdayKey);
        _birthdayVisibility =
            current != null &&
                current.canEdit &&
                _birthdayLevels.contains(current.value)
            ? current.value
            : null;
        _privacyLoading = false;
      });
    } catch (error) {
      if (!_current(generation)) return;
      setState(() {
        _privacy = null;
        _birthdayVisibility = null;
        _privacyError = error;
        _privacyLoading = false;
      });
    }
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _credentials?.cancel();
    _scopeRetired.value = true;
    _scopeRetired.dispose();
    for (final upload in _uploads.values) {
      upload.subscription?.cancel();
    }
    _displayName.dispose();
    _bio.dispose();
    _pronouns.dispose();
    _location.dispose();
    _workplace.dispose();
    _education.dispose();
    super.dispose();
  }

  // ------------------------------------------------------------------ photos

  String? _slotAsset(Profile? profile, _ImageSlot slot) =>
      slot == _ImageSlot.avatar
      ? profile?.avatarMediaId
      : profile?.coverMediaId;

  String? _photoContentType(XFile file) {
    if (file.mimeType != null) return file.mimeType;
    final name = file.name.toLowerCase();
    if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg';
    if (name.endsWith('.png')) return 'image/png';
    if (name.endsWith('.webp')) return 'image/webp';
    if (name.endsWith('.heic')) return 'image/heic';
    if (name.endsWith('.heif')) return 'image/heif';
    return null;
  }

  Future<void> _choose(_ImageSlot slot) async {
    if (!_editable ||
        _picking ||
        _removing.isNotEmpty ||
        _uploads.keys.any((current) => current != slot) ||
        _uploads[slot]?.applying == true) {
      return;
    }
    final generation = _generation, previous = _slotAsset(_renderProfile, slot);
    final l = L10n.of(context), config = _services.config.config;
    setState(() => _picking = true);
    try {
      final picker = widget.photoPicker;
      final file = picker != null
          ? await picker(slot == _ImageSlot.avatar)
          : await ImagePicker().pickImage(
              source: ImageSource.gallery,
              maxWidth: slot == _ImageSlot.avatar ? 1024 : 2048,
              maxHeight: slot == _ImageSlot.avatar ? 1024 : 2048,
            );
      if (file == null || !mounted || !_current(generation) || !_editable) {
        return;
      }
      final bytes = await file.readAsBytes();
      if (!mounted || !_current(generation) || !_editable) return;
      final type = _photoContentType(file);
      if (type == null ||
          !type.startsWith('image/') ||
          type == 'image/gif' ||
          !config.allowedImageTypes.contains(type) ||
          bytes.isEmpty) {
        showMessage(context, l.composerUnsupportedType, isError: true);
        return;
      }
      if (bytes.length > config.maxImageBytes) {
        showMessage(
          context,
          l.composerImageTooLarge(
            (config.maxImageBytes / (1024 * 1024)).round(),
          ),
          isError: true,
        );
        return;
      }
      if (_slotAsset(_renderProfile, slot) != previous) {
        _review(l.editProfileReviewChanged, generation);
        return;
      }
      unawaited(_uploads[slot]?.subscription?.cancel());
      setState(() => _uploads[slot] = _ImageUpload(bytes, type, previous));
      _start(slot);
    } catch (_) {
      if (mounted && _current(generation)) {
        showMessage(context, l.composerCantOpenPhotos, isError: true);
      }
    } finally {
      if (_current(generation)) setState(() => _picking = false);
    }
  }

  void _start(_ImageSlot slot) {
    final upload = _uploads[slot];
    if (upload == null ||
        !_editable ||
        upload.applying ||
        upload.attachAttempted ||
        upload.assetId != null) {
      return;
    }
    final generation = _generation,
        serial = ++upload.serial,
        l = L10n.of(context);
    bool current() =>
        _uploadCurrent(slot, upload, generation) && upload.serial == serial;
    unawaited(upload.subscription?.cancel());
    setState(() {
      upload
        ..phase = UploadPhase.requestingTicket
        ..fraction = 0
        ..error = null
        ..finished = false
        ..terminalFailure = false;
    });
    upload.subscription = _services.media
        .upload(bytes: upload.bytes, contentType: upload.contentType)
        .listen(
          (progress) {
            if (!current()) return;
            final id = progress.assetId;
            if (id != null && upload.assetId != null && id != upload.assetId) {
              setState(() {
                upload
                  ..error = l.editProfilePhotoCheckUnknown
                  ..finished = true
                  ..terminalFailure = true;
              });
              unawaited(upload.subscription?.cancel());
              return;
            }
            setState(() {
              upload
                ..assetId = id ?? upload.assetId
                ..phase = progress.phase
                ..fraction = progress.fraction
                ..terminalFailure = progress.asset?.hasFailed == true
                ..error = progress.phase == UploadPhase.failed
                    ? l.composerUploadFailed
                    : null;
            });
            if (progress.phase == UploadPhase.ready) {
              if (id == null ||
                  progress.asset?.id != id ||
                  progress.asset?.kind != 'IMAGE' ||
                  progress.asset?.isReady != true) {
                setState(() {
                  upload
                    ..error = l.editProfilePhotoCheckUnknown
                    ..finished = true;
                });
                return;
              }
              unawaited(_checkAndApply(slot, upload, generation));
            }
          },
          onError: (Object _) {
            if (current()) {
              setState(() {
                upload
                  ..error = l.editProfilePhotoCheckUnknown
                  ..finished = true;
              });
            }
          },
          onDone: () {
            if (current()) setState(() => upload.finished = true);
          },
        );
  }

  Future<void> _checkAndApply(
    _ImageSlot slot,
    _ImageUpload upload,
    int generation,
  ) async {
    final owner = _owner, id = upload.assetId;
    if (owner == null ||
        id == null ||
        !_uploadCurrent(slot, upload, generation) ||
        upload.applying ||
        upload.attachAttempted ||
        upload.terminalFailure) {
      return;
    }
    final l = L10n.of(context);
    setState(() {
      upload
        ..applying = true
        ..error = null;
    });
    bool current() => _uploadCurrent(slot, upload, generation);
    try {
      final asset = await _services.media.readOwnProfileImageExact(id);
      if (!current()) return;
      if (!asset.isReady) {
        setState(() {
          upload
            ..applying = false
            ..finished = true
            ..phase = asset.hasFailed
                ? UploadPhase.failed
                : UploadPhase.processing
            ..terminalFailure = asset.hasFailed
            ..error = asset.hasFailed ? l.composerUploadFailed : null;
        });
        return;
      }
      final fresh = await _services.profiles.ownExact(owner);
      if (!current()) return;
      if (_slotAsset(fresh, slot) != upload.previousAssetId) {
        if (_adoptReceipt(fresh, generation)) {
          setState(() => _renderProfile = fresh);
        }
        _review(l.editProfileReviewChanged, generation);
        return;
      }
      upload.attachAttempted = true;
      final receipt = await _services.profiles.updateOwnExact(owner, {
        slot == _ImageSlot.avatar ? 'avatarMediaId' : 'coverMediaId': id,
      });
      if (!mounted || !current() || !_adoptReceipt(receipt, generation)) return;
      setState(() {
        _renderProfile = receipt;
        _uploads.remove(slot);
      });
      showMessage(
        context,
        slot == _ImageSlot.avatar
            ? l.editProfilePhotoUpdated
            : l.editProfileCoverUpdated,
      );
    } catch (_) {
      if (!current()) return;
      if (upload.attachAttempted) {
        unawaited(upload.subscription?.cancel());
        _uploads.remove(slot);
        _review(l.editProfileReviewUnknown, generation);
      } else {
        setState(() {
          upload
            ..applying = false
            ..finished = true
            ..error = l.editProfilePhotoCheckUnknown;
        });
      }
    }
  }

  Future<void> _remove(_ImageSlot slot) async {
    final owner = _owner,
        generation = _generation,
        selected = _slotAsset(_renderProfile, slot);
    if (owner == null ||
        selected == null ||
        _picking ||
        !_editable ||
        _uploads.isNotEmpty ||
        _removing.isNotEmpty) {
      return;
    }
    final l10n = L10n.of(context);
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => ValueListenableBuilder<bool>(
        valueListenable: _scopeRetired,
        builder: (context, retired, _) {
          if (retired || !_current(generation)) {
            return AlertDialog(
              title: Text(L10n.of(context).editProfileScopeUnavailable),
              actions: [
                TextButton(
                  onPressed: () => Navigator.of(context).pop(false),
                  child: Text(L10n.of(context).actionCancel),
                ),
              ],
            );
          }
          return AlertDialog(
            title: Text(
              slot == _ImageSlot.avatar
                  ? l10n.editProfileRemovePhotoTitle
                  : l10n.editProfileRemoveCoverTitle,
            ),
            content: Text(l10n.editProfileRemoveImageBody),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(context).pop(false),
                child: Text(l10n.actionCancel),
              ),
              FilledButton(
                onPressed: () => Navigator.of(context).pop(true),
                child: Text(l10n.actionRemove),
              ),
            ],
          );
        },
      ),
    );
    if (ok != true ||
        !_current(generation) ||
        !_editable ||
        _picking ||
        _slotAsset(_renderProfile, slot) != selected ||
        _uploads.isNotEmpty ||
        _removing.isNotEmpty) {
      return;
    }
    final services = _services;
    setState(() => _removing.add(slot));
    var attempted = false;
    try {
      final fresh = await services.profiles.ownExact(owner);
      if (!_current(generation)) return;
      if (_slotAsset(fresh, slot) != selected) {
        if (_adoptReceipt(fresh, generation)) {
          setState(() => _renderProfile = fresh);
        }
        _review(l10n.editProfileReviewChanged, generation);
        return;
      }
      attempted = true;
      final receipt = await services.profiles.updateOwnExact(owner, {
        slot == _ImageSlot.avatar ? 'clearAvatar' : 'clearCover': true,
      });
      if (!mounted ||
          !_current(generation) ||
          !_adoptReceipt(receipt, generation)) {
        return;
      }
      setState(() => _renderProfile = receipt);
      showMessage(context, l10n.editProfileImageRemoved);
    } catch (_) {
      if (_current(generation)) {
        setState(() {
          _reviewOnly = true;
          _reviewMessage = attempted
              ? l10n.editProfileReviewUnknown
              : l10n.editProfileReviewChanged;
        });
      }
    } finally {
      if (_current(generation)) setState(() => _removing.remove(slot));
    }
  }

  // -------------------------------------------------------------------- text

  Map<String, Object?> _changes(Profile baseline) {
    final fields = {
      'displayName': _displayName.text.trim(),
      'bio': _bio.text.trim(),
      'pronouns': _pronouns.text.trim(),
      'locationText': _location.text.trim(),
      'workplace': _workplace.text.trim(),
      'education': _education.text.trim(),
    };
    final saved = baseline.toJson();
    return Map.unmodifiable({
      for (final e in fields.entries)
        if (e.value != ((saved[e.key] as String?)?.trim() ?? ''))
          e.key: e.value,
      if (!ProfileLinkRules.sameAsSaved(_links, baseline.links))
        'links': ProfileLinkRules.toSave(_links),
      if (_showBirthYear != baseline.showBirthYear)
        'showBirthYear': _showBirthYear,
    });
  }

  bool _sameChangedFields(
    Profile baseline,
    Profile fresh,
    Map<String, Object?> changes,
  ) {
    final a = baseline.toJson(), b = fresh.toJson();
    return changes.keys.every(
      (key) => key == 'links'
          ? ProfileLinkRules.sameAsSaved(baseline.links, fresh.links)
          : a[key] == b[key],
    );
  }

  void _review(String message, int generation) {
    if (!_current(generation)) return;
    setState(() {
      _saving = false;
      _reviewOnly = true;
      _reviewMessage = message;
    });
  }

  Future<void> _save() async {
    final baseline = _baseline, owner = _owner, generation = _generation;
    if (!_editable ||
        baseline == null ||
        owner == null ||
        _picking ||
        _uploads.isNotEmpty ||
        _removing.isNotEmpty ||
        !(_formKey.currentState?.validate() ?? false)) {
      return;
    }
    final l10n = L10n.of(context);
    if (!ProfileLinkRules.submittable(_links)) {
      showMessage(context, l10n.editProfileLinksFix, isError: true);
      return;
    }
    final changes = _changes(baseline);
    final savedPrivacy = _privacy?.byKey(_birthdayKey),
        visibility = _birthdayVisibility;
    final visibilityChanged =
        _privacy != null &&
        !_privacy!.minor &&
        savedPrivacy?.canEdit == true &&
        visibility != null &&
        _birthdayLevels.contains(visibility) &&
        visibility != savedPrivacy!.value;
    if (changes.isEmpty && !visibilityChanged) {
      if (Navigator.of(context).canPop()) {
        Navigator.of(context).pop();
      } else {
        showMessage(context, l10n.editProfileNoChanges);
      }
      return;
    }
    setState(() {
      _saving = true;
      _displayNameError = null;
      _linkServerProblems = const {};
    });
    var profileSaved = false,
        profileAttempted = false,
        privacyAttempted = false;
    try {
      if (changes.isNotEmpty) {
        final fresh = await _services.profiles.ownExact(owner);
        if (!_current(generation)) return;
        if (!_sameChangedFields(baseline, fresh, changes)) {
          if (_adoptReceipt(fresh, generation)) {
            setState(() => _renderProfile = fresh);
          }
          _review(l10n.editProfileReviewChanged, generation);
          return;
        }
        profileAttempted = true;
        final receipt = await _services.profiles.updateOwnExact(owner, changes);
        if (!_current(generation) || !_adoptReceipt(receipt, generation)) {
          return;
        }
        profileSaved = true;
        setState(() => _populate(receipt));
      }
      if (visibilityChanged) {
        final current = await _services.account.privacySettings();
        if (!_current(generation)) return;
        final row = current.byKey(_birthdayKey);
        if (current.minor ||
            row == null ||
            !row.canEdit ||
            row.value != savedPrivacy.value) {
          setState(() {
            _privacy = current;
            _birthdayVisibility = row?.value;
          });
          _review(
            profileSaved
                ? l10n.editProfilePrivacyPartial
                : l10n.editProfileReviewChanged,
            generation,
          );
          return;
        }
        privacyAttempted = true;
        final next = await _services.account.updatePrivacy({
          _birthdayKey: visibility,
        });
        if (!_current(generation)) return;
        final actual = next.byKey(_birthdayKey);
        setState(() {
          _privacy = next;
          _birthdayVisibility = actual?.value;
        });
        if (actual == null || actual.value != visibility) {
          _review(
            profileSaved
                ? l10n.editProfilePrivacyPartial
                : l10n.editProfilePrivacyDifferent,
            generation,
          );
          return;
        }
      }
      if (!mounted || !_current(generation)) return;
      setState(() => _saving = false);
      showMessage(context, l10n.editProfileUpdated);
      if (Navigator.of(context).canPop()) Navigator.of(context).pop();
    } on ApiException catch (error) {
      if (!mounted || !_current(generation)) return;
      if (profileSaved || privacyAttempted) {
        _review(
          profileSaved
              ? l10n.editProfilePrivacyPartial
              : l10n.editProfileReviewUnknown,
          generation,
        );
        return;
      }
      if (profileAttempted &&
          error.status == 400 &&
          error.code == 'VALIDATION_FAILED') {
        final nameError = _displayNameErrorFor(
          l10n,
          error,
          _services.config.config.displayNameMaxChars,
        );
        final linkProblems = ProfileLinkRules.serverProblems(
          error.details,
          _links,
        );
        setState(() {
          _saving = false;
          _displayNameError = nameError;
          _linkServerProblems = linkProblems;
        });
        if (nameError == null && linkProblems.isEmpty) {
          showMessage(context, describeError(error), isError: true);
        }
        if (linkProblems.isNotEmpty) {
          showMessage(context, l10n.editProfileLinksFix, isError: true);
        }
      } else {
        _review(
          profileAttempted
              ? l10n.editProfileReviewUnknown
              : l10n.editProfileReviewChanged,
          generation,
        );
      }
    } catch (_) {
      if (_current(generation)) {
        _review(
          profileSaved
              ? l10n.editProfilePrivacyPartial
              : profileAttempted || privacyAttempted
              ? l10n.editProfileReviewUnknown
              : l10n.editProfileReviewChanged,
          generation,
        );
      }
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
              onPressed:
                  !_editable ||
                      _picking ||
                      _uploads.isNotEmpty ||
                      _removing.isNotEmpty
                  ? null
                  : _save,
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
                  : Text(l10n.actionSave),
            ),
          ),
        ],
      ),
      body: !_ownsScope
          ? EmptyStateView(
              title: l10n.editProfileScopeUnavailable,
              message: l10n.editProfileScopeUnavailableBody,
            )
          : _loading
          ? const LoadingState()
          : _loadError != null
          ? ErrorStateView(error: _loadError!, onRetry: _initialize)
          : _reviewOnly
          ? EmptyStateView(
              title: l10n.editProfileReviewTitle,
              message: _reviewMessage ?? l10n.editProfileReviewUnknown,
              action: FilledButton(
                onPressed: _initialize,
                child: Text(l10n.editProfileReviewCurrent),
              ),
            )
          : Form(
              key: _formKey,
              child: ListView(
                padding: const EdgeInsets.all(Space.x16),
                children: [
                  // Rebuilt from the session, so a photo applied here shows as soon as the profile refreshes.
                  _images(context, _renderProfile),
                  const SizedBox(height: Space.x16),
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    minTileHeight: 48,
                    leading: const Icon(Icons.alternate_email),
                    title: Text(l10n.handleTitle),
                    subtitle: _renderProfile?.handle == null
                        ? null
                        : Text('@${_renderProfile!.handle}'),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: !_editable
                        ? null
                        : () => context.push('/settings/username'),
                  ),
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    minTileHeight: 48,
                    leading: const Icon(Icons.interests_outlined),
                    title: Text(l10n.interestsTitle),
                    subtitle: Text(l10n.interestsRowSubtitle),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: !_editable
                        ? null
                        : () => context.push('/settings/interests'),
                  ),
                  const SizedBox(height: Space.x8),
                  TextFormField(
                    key: const Key('edit-profile-display-name'),
                    controller: _displayName,
                    maxLength: config.displayNameMaxChars,
                    enabled: _editable,
                    textCapitalization: TextCapitalization.words,
                    decoration: InputDecoration(
                      labelText: l10n.editProfileDisplayName,
                      counterText: '',
                    ),
                    forceErrorText: _displayNameError,
                    onChanged: (_) {
                      if (_displayNameError != null) {
                        setState(() => _displayNameError = null);
                      }
                    },
                    validator: (value) => displayNameProblem(
                      l10n,
                      value,
                      config.displayNameMaxChars,
                    ),
                  ),
                  const SizedBox(height: Space.x16),
                  TextFormField(
                    key: const Key('edit-profile-bio'),
                    controller: _bio,
                    maxLines: 4,
                    maxLength: config.bioMaxChars,
                    enabled: _editable,
                    textCapitalization: TextCapitalization.sentences,
                    decoration: InputDecoration(
                      labelText: l10n.editProfileBio,
                      alignLabelWithHint: true,
                    ),
                  ),
                  const SizedBox(height: Space.x16),
                  TextFormField(
                    controller: _pronouns,
                    maxLength: 40,
                    enabled: _editable,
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
                    enabled: _editable,
                    decoration: InputDecoration(
                      labelText: l10n.editProfileLocation,
                      counterText: '',
                    ),
                  ),
                  const SizedBox(height: Space.x16),
                  TextFormField(
                    controller: _workplace,
                    maxLength: 100,
                    enabled: _editable,
                    decoration: InputDecoration(
                      labelText: l10n.editProfileWorkplace,
                      counterText: '',
                    ),
                  ),
                  const SizedBox(height: Space.x16),
                  TextFormField(
                    controller: _education,
                    maxLength: 100,
                    enabled: _editable,
                    decoration: InputDecoration(
                      labelText: l10n.editProfileEducation,
                      counterText: '',
                    ),
                  ),
                  const SizedBox(height: Space.x16),
                  ProfileLinksEditor(
                    key: ValueKey('profile-links-$_profileRevision'),
                    initial: _savedLinks,
                    enabled: _editable,
                    serverProblems: _linkServerProblems,
                    onChanged: (links) {
                      if (!_editable) return;
                      setState(() {
                        _links = links;
                        _linkServerProblems = const {};
                      });
                    },
                  ),
                  const SizedBox(height: Space.x16),
                  _birthday(context, l10n),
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

  /// The birthday: the date read-only, who may see it, and whether the year shows.
  Widget _birthday(BuildContext context, L10n l10n) {
    final colors = context.colors;
    final birthday = _renderProfile?.birthday;
    final privacy = _privacy;
    final muted = TextStyle(color: colors.textMuted, fontSize: 12, height: 1.4);
    final Widget control;
    if (_privacyLoading) {
      control = const Padding(
        padding: EdgeInsets.symmetric(vertical: Space.x8),
        child: LinearProgressIndicator(),
      );
    } else if (privacy == null ||
        _privacyError != null ||
        (!privacy.minor && _birthdayVisibility == null)) {
      control = Row(
        children: [
          Expanded(
            child: Text(l10n.editProfileBirthdayUnavailable, style: muted),
          ),
          TextButton(
            onPressed: _loadPrivacy,
            style: TextButton.styleFrom(minimumSize: const Size(0, kTapTarget)),
            child: Text(l10n.actionRetry),
          ),
        ],
      );
    } else if (privacy.minor) {
      control = Text(
        l10n.editProfileBirthdayMinorLocked,
        key: const Key('edit-profile-birthday-locked'),
        style: muted,
      );
    } else {
      final current = _birthdayVisibility!;
      control = Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          DropdownButtonFormField<String>(
            key: const Key('edit-profile-birthday-visibility'),
            initialValue: current,
            isExpanded: true,
            decoration: InputDecoration(
              labelText: l10n.privacyScreenBirthdayVisibility,
            ),
            items: [
              for (final level in _birthdayLevels)
                DropdownMenuItem(
                  value: level,
                  child: Text(_levelLabel(l10n, level)),
                ),
            ],
            onChanged: !_editable
                ? null
                : (value) => setState(() => _birthdayVisibility = value),
          ),
          const SizedBox(height: Space.x4),
          Text(l10n.editProfileBirthdayVisibilityHelp, style: muted),
          SwitchListTile(
            key: const Key('edit-profile-show-birth-year'),
            contentPadding: EdgeInsets.zero,
            value: _showBirthYear,
            onChanged: !_editable
                ? null
                : (value) => setState(() => _showBirthYear = value),
            title: Text(
              l10n.editProfileBirthdayShowYear,
              style: const TextStyle(fontSize: 14),
            ),
          ),
        ],
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          header: true,
          child: Text(
            l10n.editProfileBirthdayTitle,
            style: Theme.of(context).textTheme.titleSmall,
          ),
        ),
        const SizedBox(height: Space.x4),
        Text(
          birthday == null
              ? l10n.editProfileBirthdayNotRecorded
              : l10n.editProfileBirthdayDate(
                  formatBirthday(
                    birthday,
                    Localizations.localeOf(context).toLanguageTag(),
                  ),
                ),
          style: const TextStyle(fontSize: 14),
        ),
        Text(l10n.editProfileBirthdayFixed, style: muted),
        const SizedBox(height: Space.x8),
        control,
      ],
    );
  }

  static String _levelLabel(L10n l10n, String level) => switch (level) {
    'EVERYONE' => l10n.privacyScreenValueEveryone,
    'FOLLOWERS' => l10n.profileFollowers,
    'FRIENDS_OF_FRIENDS' => l10n.privacyScreenValueFriendsOfFriends,
    'FRIENDS' => l10n.profileFriends,
    'CLOSE_FRIENDS' => l10n.privacyScreenValueCloseFriends,
    'NO_ONE' => l10n.privacyScreenValueNoOne,
    _ => level,
  };

  /// The cover, with the avatar over its leading edge, and a change/remove control for each.
  Widget _images(BuildContext context, Profile? me) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final coverUpload = _uploads[_ImageSlot.cover];
    final avatarUpload = _uploads[_ImageSlot.avatar];
    final coverUrl = MediaService.profileImageRendition(
      me?.cover,
      targetWidth: MediaQuery.sizeOf(context).width * 2,
    )?.url;
    final avatarUrl = MediaService.profileImageRendition(
      me?.avatar,
      targetWidth: 72 * MediaQuery.devicePixelRatioOf(context),
    )?.url;
    final fallbackAvatar = Avatar(
      label: me?.title ?? '',
      seed: me?.userId,
      size: 72,
    );
    final hasCover = me?.coverMediaId != null || me?.cover != null;
    final hasAvatar = me?.avatarMediaId != null || me?.avatar != null;

    Widget cover;
    if (coverUpload != null) {
      cover = Image.memory(
        coverUpload.bytes,
        fit: BoxFit.cover,
        gaplessPlayback: false,
      );
    } else if (coverUrl != null && coverUrl.isNotEmpty) {
      cover = Image.network(
        coverUrl,
        key: ValueKey('own-cover-${me?.coverMediaId}'),
        fit: BoxFit.cover,
        gaplessPlayback: false,
        errorBuilder: (_, _, _) => ColoredBox(color: colors.surfaceSunken),
      );
    } else {
      cover = ColoredBox(color: colors.surfaceSunken);
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          image: true,
          label: hasCover
              ? l10n.editProfileCoverLabel
              : l10n.editProfileNoCover,
          child: ClipRRect(
            borderRadius: BorderRadius.circular(Radii.lg),
            child: AspectRatio(aspectRatio: 3, child: cover),
          ),
        ),
        _ImageControls(
          changeLabel: l10n.editProfileChangeCover,
          removeLabel: l10n.editProfileRemoveCover,
          canRemove: hasCover && coverUpload == null,
          busy:
              !_editable ||
              _picking ||
              _removing.isNotEmpty ||
              _uploads.containsKey(_ImageSlot.avatar) ||
              (coverUpload != null && coverUpload.error == null),
          onChange: () => _choose(_ImageSlot.cover),
          onRemove: () => _remove(_ImageSlot.cover),
        ),
        if (coverUpload != null)
          _progress(context, _ImageSlot.cover, coverUpload),
        const SizedBox(height: Space.x8),
        Row(
          children: [
            Semantics(
              image: true,
              label: hasAvatar
                  ? l10n.editProfilePhotoLabel
                  : l10n.onboardingPhotoNone,
              child: avatarUpload != null
                  ? ClipOval(
                      child: Image.memory(
                        avatarUpload.bytes,
                        width: 72,
                        height: 72,
                        fit: BoxFit.cover,
                      ),
                    )
                  : avatarUrl == null
                  ? fallbackAvatar
                  : ClipOval(
                      child: Image.network(
                        avatarUrl,
                        key: ValueKey('own-avatar-${me?.avatarMediaId}'),
                        width: 72,
                        height: 72,
                        fit: BoxFit.cover,
                        gaplessPlayback: false,
                        errorBuilder: (_, _, _) => fallbackAvatar,
                      ),
                    ),
            ),
            const SizedBox(width: Space.x12),
            Expanded(
              child: _ImageControls(
                changeLabel: l10n.editProfileChangePhoto,
                removeLabel: l10n.editProfileRemovePhoto,
                canRemove: hasAvatar && avatarUpload == null,
                busy:
                    !_editable ||
                    _picking ||
                    _removing.isNotEmpty ||
                    _uploads.containsKey(_ImageSlot.cover) ||
                    (avatarUpload != null && avatarUpload.error == null),
                onChange: () => _choose(_ImageSlot.avatar),
                onRemove: () => _remove(_ImageSlot.avatar),
              ),
            ),
          ],
        ),
        if (avatarUpload != null)
          _progress(context, _ImageSlot.avatar, avatarUpload),
      ],
    );
  }

  Widget _progress(BuildContext context, _ImageSlot slot, _ImageUpload upload) {
    final l = L10n.of(context), generation = _generation;
    void discard() {
      if (!_uploadCurrent(slot, upload, generation) || upload.attachAttempted) {
        return;
      }
      unawaited(upload.subscription?.cancel());
      setState(() => _uploads.remove(slot));
    }

    final canCheck =
        upload.finished &&
        upload.assetId != null &&
        !upload.applying &&
        !upload.attachAttempted &&
        !upload.terminalFailure;
    return Padding(
      padding: const EdgeInsetsDirectional.only(top: Space.x8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          UploadProgressRow(
            label: upload.applying
                ? l.onboardingPhotoApplying
                : upload.phase == UploadPhase.processing
                ? l.editProfilePhotoProcessing
                : l.composerUploading,
            fraction: upload.fraction,
            error: upload.error,
            // A known asset is checked read-only, not uploaded again.
            onRetry:
                upload.error != null &&
                    upload.assetId == null &&
                    !upload.applying &&
                    !upload.attachAttempted
                ? () => _start(slot)
                : null,
            onCancel: upload.attachAttempted ? null : discard,
          ),
          if (canCheck)
            OutlinedButton(
              key: ValueKey('profile-photo-check-${slot.name}'),
              onPressed: () => _checkAndApply(slot, upload, generation),
              child: Text(l.editProfilePhotoCheckAction),
            ),
        ],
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
  if (name.runes.length > maxChars) {
    return l10n.editProfileDisplayNameTooLong(maxChars);
  }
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
