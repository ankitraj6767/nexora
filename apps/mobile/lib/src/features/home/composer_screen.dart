import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/app_config.dart';
import '../../models/community.dart';
import '../../models/gif.dart';
import '../../models/media.dart';
import '../../models/post.dart';
import '../../models/search.dart';
import '../../services/media_service.dart';
import '../../services/post_service.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/catalog_labels.dart';
import '../../util/compose_tokens.dart';
import '../../util/composer_draft.dart';
import '../../util/l10n_format.dart';
import '../../util/video_pick.dart';
import '../../widgets/avatar.dart';
import '../../widgets/gif_picker_sheet.dart';
import '../../widgets/post_media.dart';
import '../../widgets/states.dart';
import 'custom_audience_sheet.dart';
import 'post_extras.dart';

/// One image being attached: its bytes, its upload state, and the asset id once the server has one.
class _Attachment {
  _Attachment({
    required this.bytes,
    required this.contentType,
    required this.name,
  }) : video = null,
       providerId = null,
       previewUrl = null,
       restoredVideo = false;

  bool get isGif => contentType == 'image/gif';

  /// A video, streamed from disk rather than read into memory.
  _Attachment.video(PickedVideo this.video)
    : bytes = Uint8List(0),
      contentType = video.contentType,
      name = video.name,
      providerId = null,
      previewUrl = null,
      restoredVideo = false;

  /// A GIF chosen from the search provider: imported server-side by [providerId], so there are no bytes here.
  /// [previewUrl] is the provider's own thumbnail, already on screen in the picker.
  _Attachment.providerGif({
    required String this.providerId,
    required String this.previewUrl,
    String? title,
  }) : bytes = Uint8List(0),
       video = null,
       contentType = 'image/gif',
       name = title?.trim() ?? '',
       restoredVideo = false {
    // The provider's description is a reasonable starting point for alt text; the author can change it.
    altText = name;
  }

  /// An attachment brought back from an autosaved draft: already on the server as [assetId], re-read on
  /// restore so an asset is not shown as attached without a verified owner response.
  _Attachment.restored({
    required String this.assetId,
    required MediaAsset this.asset,
    required this.contentType,
    required this.name,
    required this.altText,
  }) : bytes = Uint8List(0),
       video = null,
       providerId = null,
       previewUrl = asset.thumbnail?.url,
       restoredVideo = asset.isVideo,
       phase = asset.isReady ? UploadPhase.ready : UploadPhase.processing,
       fraction = 1;

  /// A private local reference only. No rendition, alt-text write or publishing authority.
  _Attachment.awaitingDraftCheck(DraftAttachment entry)
    : bytes = Uint8List(0),
      video = null,
      name = entry.name,
      contentType = entry.contentType,
      providerId = null,
      previewUrl = null,
      restoredVideo = entry.contentType.startsWith('video/'),
      draftVerificationPending = true,
      phase = UploadPhase.failed,
      assetId = entry.assetId,
      altText = entry.altText;

  final Uint8List bytes;
  final PickedVideo? video;
  final String contentType;
  final String name;
  final String? providerId;

  /// A remote preview for an attachment with no local bytes (a provider GIF, a restored draft attachment).
  final String? previewUrl;
  final bool restoredVideo;

  bool get isVideo => video != null || restoredVideo;

  /// Whether a failed attachment can be tried again: only when there is something to send again.
  bool get canRetry => providerId != null || video != null || bytes.isNotEmpty;

  /// What the draft keeps: the server's id and what the row needs to draw it. Never the bytes.
  Map<String, dynamic> toDraft() => {
    'assetId': assetId,
    'contentType': contentType,
    'name': name,
    'altText': altText,
  };

  String? assetId;
  MediaAsset? asset;
  UploadPhase phase = UploadPhase.requestingTicket;
  double fraction = 0;
  String? error;
  String altText = '';
  StreamSubscription<UploadProgress>? subscription;

  bool draftVerificationPending = false;
  bool checkingDraftAsset = false;

  bool get isUsable =>
      assetId != null &&
      phase != UploadPhase.failed &&
      !draftVerificationPending;
  bool get isDone =>
      phase == UploadPhase.ready || phase == UploadPhase.processing;
}

/// Rules already loaded for this exact community by the entry screen. This
/// in-memory reminder is not a fresh publish authorization or a saved draft.
class CommunityComposerRulesSnapshot {
  CommunityComposerRulesSnapshot(this.communityId, List<CommunityRule> rules)
    : rules = List.unmodifiable(rules);

  final String communityId;
  final List<CommunityRule> rules;
}

/// The post composer.
///
/// Three properties are load-bearing and were the gap this screen fills:
///
///  - **Uploads start immediately and go straight to object storage.** Waiting for Post to be tapped
///    means the user watches a progress bar after deciding to publish; uploading as they type means the
///    image is usually ready before they finish writing. Neither path proxies bytes through the API.
///  - **A draft is autosaved.** Brief §45 — nothing a user typed is lost. Closing the composer, being
///    killed by the OS, or losing connectivity all preserve the text.
///  - **Nothing is offered that cannot work.** Video is only offered when the server says it accepts
///    video; on a deployment without a transcoder the control is absent with a stated reason rather than
///    present and failing.
class ComposerScreen extends StatefulWidget {
  const ComposerScreen({
    super.key,
    this.quotePostId,
    this.communityId,
    this.communityName,
    this.communityRules,
    this.authorPageId,
    this.authorPageName,
  });

  /// Set when composing a quote repost.
  final String? quotePostId;

  /// Set when posting into a community.
  final String? communityId;
  final String? communityName;
  final CommunityComposerRulesSnapshot? communityRules;

  /// Set when publishing as a page rather than as the account.
  ///
  /// Mutually exclusive with [communityId] — the server refuses the combination, because a page cannot
  /// hold a community membership. Only ever passed from a surface that has already seen the server say
  /// `canPublish` for this page, so opening the composer is not itself a permission guess.
  final String? authorPageId;
  final String? authorPageName;

  @override
  State<ComposerScreen> createState() => _ComposerScreenState();
}

class _ComposerScreenState extends State<ComposerScreen> {
  final _body = TextEditingController();
  final _attachments = <_Attachment>[];
  final _pollOptions = <TextEditingController>[];

  Audience _audience = Audience.public;

  /// The people a `CUSTOM` post is shown to (`customAudienceUserIds`). Kept when the audience changes away and
  /// back, and autosaved with the draft.
  List<AudienceMember> _customAudience = const [];
  ReplySettings _replySettings = ReplySettings.everyone;
  bool _submitting = false;
  bool _pollEnabled = false;
  Timer? _draftTimer;
  late final String? _editorOwner;
  late final Services _editorServices;
  StreamSubscription<void>? _credentials;
  bool _reviewOnly = false;
  bool _reservedAttempt = false;
  int? _submitEpoch;

  void _credentialChanged() {
    if (!mounted) return;
    if (_submitEpoch != null &&
        _submitEpoch != _editorServices.api.credentialEpoch) {
      if (_reservedAttempt || _submitting) _reviewOnly = true;
      _submitting = false;
    }
    setState(() {});
  }

  /// A key from `GET /meta/feelings`, a typed place name, and a publication time — each optional.
  String? _feeling;
  String? _place;
  DateTime? _scheduledFor;

  /// Scheduling is refused by the server for page posts, community posts and polls (and quotes are shares,
  /// not posts), and for an account without the creator permission — which the own profile states as
  /// `canSchedulePosts` — so the control is only offered where it can succeed. An absent flag (an older
  /// server) keeps the control; the 403 fallback in [_submit] still covers it.
  bool get _canSchedule =>
      NexoraScope.of(context).session.me?.canSchedulePosts != false &&
      widget.communityId == null &&
      widget.authorPageId == null &&
      widget.quotePostId == null &&
      !_pollEnabled;

  /// The `@name` or `#tag` under the cursor, and what the server suggests for it.
  ComposeToken? _token;
  List<SearchResult> _suggestions = const [];
  Timer? _suggestTimer;

  /// Bumped per request so a slow answer for "@ra" cannot overwrite the answer for "@rah".
  int _suggestSeq = 0;

  AppConfig get _config => NexoraScope.of(context).config.config;

  bool get _gifAllowed => _config.allowedImageTypes.contains('image/gif');

  /// The existing single draft slot belongs to the ordinary composer. A quote
  /// community or page composer has no saved slot for its subject/audience, and must
  /// not read, overwrite or clear this unrelated draft.
  bool get _usesOrdinaryDraft =>
      widget.quotePostId == null &&
      widget.communityId == null &&
      widget.authorPageId == null;

  String? get _reviewContext => widget.quotePostId != null
      ? 'quote:${widget.quotePostId}'
      : widget.authorPageId != null
      ? 'page:${widget.authorPageId}'
      : widget.communityId != null
      ? 'community:${widget.communityId}'
      : null;

  @override
  void initState() {
    super.initState();
    _editorServices = NexoraScope.of(context);
    _editorOwner = _editorServices.session.profileCacheOwner;
    _editorServices.session.addListener(_credentialChanged);
    _credentials = _editorServices.api.credentialEpochChanges.listen(
      (_) => _credentialChanged(),
    );
    _body.addListener(_scheduleDraftSave);
    _body.addListener(_onBodyChanged);
    _restoreDraft();
  }

  @override
  void dispose() {
    _editorServices.session.removeListener(_credentialChanged);
    _credentials?.cancel();
    _draftTimer?.cancel();
    _suggestTimer?.cancel();
    for (final attachment in _attachments) {
      attachment.subscription?.cancel();
    }
    for (final option in _pollOptions) {
      option.dispose();
    }
    _body.dispose();
    super.dispose();
  }

  // ------------------------------------------------------------------- drafts

  /// Drafts hold the text, the audience (with a custom audience's members) and the **asset ids** of uploaded
  /// attachments — never their bytes.
  ///
  /// Persisting image bytes would mean writing megabytes into the store on every keystroke's debounce; the
  /// asset is already on the server, so its id is enough. An id from a previous session may since have been
  /// reaped or rejected, so each is re-read (`GET /media/{id}`) on restore. An unverifiable outcome, including
  /// an opaque missing response, retains the private reference without rendering or publishing it.
  Future<void> _restoreDraft() async {
    final reviewContext = _reviewContext;
    final services = NexoraScope.of(context);
    final sameOwner = _sameValidatedDraftOwner(services);
    final validScope = _draftReadScope(services);
    final owner = _editorOwner;
    if (owner == null || !validScope()) return;
    _restoring = true;
    final Map<String, dynamic>? draft;
    try {
      draft = reviewContext == null
          ? await services.store.readDraft(viewerId: owner)
          : await services.store.readPostContextReview(
              reviewContext,
              viewerId: owner,
            );
    } catch (_) {
      if (mounted && sameOwner()) {
        setState(() {
          _restoring = false;
          _reviewOnly = true;
        });
      }
      return;
    }
    if (!mounted || !sameOwner()) return;
    final loadedDraft = draft;
    if (loadedDraft == null) {
      setState(() => _restoring = false);
      if (_body.text.isNotEmpty) _scheduleDraftSave();
      return;
    }
    final body = loadedDraft['body'] as String? ?? '';
    final saved = parseDraftAttachments(loadedDraft['attachments']);
    final members =
        (loadedDraft['customAudience'] as List<dynamic>? ?? const [])
            .map(AudienceMember.tryParse)
            .whereType<AudienceMember>()
            .toList(growable: false);
    if (body.trim().isEmpty &&
        saved.isEmpty &&
        loadedDraft['reviewOnly'] != true) {
      setState(() => _restoring = false);
      if (_body.text.isNotEmpty) _scheduleDraftSave();
      return;
    }

    final l10n = L10n.of(context);
    // Setting the text fires the autosave; held off until the attachments are back, so the saved draft is
    // never briefly rewritten without them.
    setState(() {
      if (_body.text.isEmpty) _body.text = body;
      _audience = Audience.fromWire(loadedDraft['audience'] as String?);
      _customAudience = members;
      if (loadedDraft['replySettings'] is String) {
        _replySettings = ReplySettings.values.firstWhere(
          (value) => value.wire == loadedDraft['replySettings'],
          orElse: () => ReplySettings.everyone,
        );
      }
      _feeling = loadedDraft['feeling'] as String?;
      _place = loadedDraft['place'] as String?;
      _scheduledFor = DateTime.tryParse(
        loadedDraft['scheduledFor'] as String? ?? '',
      );
      final savedPoll = loadedDraft['pollOptions'];
      if (savedPoll is List && savedPoll.whereType<String>().length >= 2) {
        _pollEnabled = true;
        for (final option in _pollOptions) {
          option.dispose();
        }
        _pollOptions
          ..clear()
          ..addAll(
            savedPoll.whereType<String>().map(
              (value) => TextEditingController(text: value),
            ),
          );
      }
    });

    if (loadedDraft['reviewOnly'] == true) {
      setState(() {
        _reviewOnly = true;
        _restoring = false;
        _attachments.addAll(saved.map(_Attachment.awaitingDraftCheck));
      });
      return;
    }
    final restored = <_Attachment>[];
    for (final entry in saved) {
      if (!validScope()) break;
      final asset = await services.media.readDraftAttachment(entry.assetId);
      if (!mounted || !sameOwner()) return;
      if (!validScope()) break;
      restored.add(
        asset == null
            ? _Attachment.awaitingDraftCheck(entry)
            : _verifiedDraftAttachment(entry, asset),
      );
    }
    if (!validScope()) {
      // Same owner, newer credentials. Do not adopt receipts from the retired credential epoch.
      restored
        ..clear()
        ..addAll(saved.map(_Attachment.awaitingDraftCheck));
    }
    _restoring = false;
    if (!mounted) return;
    if (restored.isNotEmpty) {
      setState(() => _attachments.insertAll(0, restored));
    }
    if (!restored.any((entry) => entry.draftVerificationPending)) {
      showMessage(context, l10n.composerDraftRestored);
    }
    // Keep references for unresolved checks, in their original positions.
    _scheduleDraftSave();
  }

  bool Function() _draftReadScope(Services services) {
    final epoch = services.api.credentialEpoch;
    final sameOwner = _sameValidatedDraftOwner(services);
    return () => services.api.credentialEpoch == epoch && sameOwner();
  }

  bool Function() _sameValidatedDraftOwner(Services services) {
    final userId = _editorOwner;
    return () =>
        mounted &&
        identical(services, NexoraScope.of(context)) &&
        services.api.hasSession &&
        services.session.status == AuthStatus.signedIn &&
        services.session.isValidated &&
        userId != null &&
        userId == services.session.profileCacheOwner;
  }

  _Attachment _verifiedDraftAttachment(
    DraftAttachment entry,
    MediaAsset asset,
  ) => _Attachment.restored(
    assetId: entry.assetId,
    asset: asset,
    contentType: entry.contentType,
    name: entry.name,
    altText: entry.altText,
  );

  Future<void> _recheckDraftAttachment(_Attachment row) async {
    if (!row.draftVerificationPending ||
        row.checkingDraftAsset ||
        !_attachments.contains(row)) {
      return;
    }
    final assetId = row.assetId;
    if (assetId == null) return;
    final services = NexoraScope.of(context);
    final sameOwner = _sameValidatedDraftOwner(services);
    final validScope = _draftReadScope(services);
    if (!validScope()) return;
    setState(() => row.checkingDraftAsset = true);
    final asset = await services.media.readDraftAttachment(assetId);
    if (!mounted) return;
    if (!sameOwner()) {
      // Revalidation may restore the original owner, but an unconfirmed
      // replacement must never adopt this receipt or leave retry locked.
      if (_attachments.contains(row)) {
        setState(() => row.checkingDraftAsset = false);
      }
      return;
    }
    // Reordering is allowed during the read; removal is final.
    final index = _attachments.indexOf(row);
    if (index < 0) return;
    if (validScope() && asset != null) {
      setState(
        () => _attachments[index] = _verifiedDraftAttachment(
          DraftAttachment(
            assetId: assetId,
            contentType: row.contentType,
            name: row.name,
            altText: row.altText,
          ),
          asset,
        ),
      );
    } else {
      setState(() => row.checkingDraftAsset = false);
      return;
    }
    _scheduleDraftSave();
  }

  /// True while [_restoreDraft] is rebuilding the composer from the saved draft.
  bool _restoring = false;

  void _scheduleDraftSave() {
    if (_restoring || _submitting || _reviewOnly) return;
    if (!_usesOrdinaryDraft) {
      // Context editors still update validation and controls as the user types.
      setState(() {});
      return;
    }
    _draftTimer?.cancel();
    final services = NexoraScope.of(context);
    final validScope = _draftReadScope(services);
    final owner = _editorOwner;
    final generation = services.store.privatePageGeneration;
    _draftTimer = Timer(const Duration(milliseconds: 600), () {
      if (owner == null || !validScope()) return;
      final text = _body.text;
      final store = services.store;
      final attachments = [
        for (final attachment in _attachments)
          if (attachment.assetId != null &&
              (attachment.draftVerificationPending ||
                  attachment.phase != UploadPhase.failed))
            attachment.toDraft(),
      ];
      if (text.trim().isEmpty && attachments.isEmpty) {
        store.writeDraft(null, viewerId: owner, generation: generation);
      } else {
        store.writeDraft(
          {
            'body': text,
            'audience': _audience.wire,
            if (attachments.isNotEmpty) 'attachments': attachments,
            if (_audience == Audience.custom && _customAudience.isNotEmpty)
              'customAudience': [
                for (final member in _customAudience) member.toJson(),
              ],
          },
          viewerId: owner,
          generation: generation,
        );
      }
    });
    setState(() {});
  }

  // ------------------------------------------------------------- suggestions

  /// Watches the cursor for a mention or hashtag being typed.
  ///
  /// Debounced at 250 ms: `GET /search/users/suggest` is rate limited, and a request per keystroke would
  /// spend the budget before a name is finished. Nothing is fetched for a bare trigger character.
  void _onBodyChanged() {
    final token = activeComposeToken(_body.value);
    if (token == _token) return;
    _token = token;
    _suggestTimer?.cancel();
    if (token == null) {
      if (_suggestions.isNotEmpty) setState(() => _suggestions = const []);
      return;
    }
    _suggestTimer = Timer(
      const Duration(milliseconds: 250),
      () => _fetchSuggestions(token),
    );
  }

  Future<void> _fetchSuggestions(ComposeToken token) async {
    final seq = ++_suggestSeq;
    final discovery = NexoraScope.of(context).discovery;
    try {
      final results = token.kind == ComposeTokenKind.mention
          ? await discovery.suggestUsers(token.query, limit: 6)
          : await discovery.searchHashtags(token.query, limit: 6);
      if (!mounted || seq != _suggestSeq || _token != token) return;
      setState(() => _suggestions = results);
    } catch (_) {
      // Suggestions are a convenience. A failure leaves the person typing the handle by hand, which is
      // exactly what they would do without this, so it is not worth an error.
      if (mounted && seq == _suggestSeq) {
        setState(() => _suggestions = const []);
      }
    }
  }

  /// Completes the token with a suggestion: `@handle` for a person, `#tag` for a hashtag.
  void _complete(SearchResult result) {
    final token = _token;
    if (token == null) return;
    final String value;
    if (token.kind == ComposeTokenKind.mention) {
      final handle = result.handle;
      if (handle == null || handle.isEmpty) return;
      value = '@$handle';
    } else {
      final tag = result.title.replaceFirst(RegExp(r'^#'), '');
      if (tag.isEmpty) return;
      value = '#$tag';
    }
    _suggestTimer?.cancel();
    _suggestSeq++;
    setState(() => _suggestions = const []);
    _body.value = applyComposeCompletion(_body.value, token, value);
  }

  // -------------------------------------------------------------- attachments

  /// One animated GIF from the gallery, offered only when the server lists `image/gif` as accepted.
  ///
  /// Picked without resizing or re-encoding: any `maxWidth`/`imageQuality` makes the plugin re-encode to a
  /// still JPEG, which would upload the first frame of the GIF and call it done.
  ///
  /// With a search provider configured (`capabilities.gifSearch`) the picker sheet opens first: a chosen result
  /// is imported server-side by id ([_addProviderGif]), and "Choose a GIF file" falls through to the gallery.
  Future<void> _pickGif() async {
    final l10n = L10n.of(context);
    if (_attachments.any((a) => a.isVideo)) {
      showMessage(context, l10n.composerVideoAlone, isError: true);
      return;
    }
    if (_attachments.length >= _config.mediaPerPostMax) {
      showMessage(
        context,
        l10n.composerTooManyPhotos(_config.mediaPerPostMax),
        isError: true,
      );
      return;
    }
    if (_config.gifSearchAvailable) {
      final pick = await showGifPicker(context, provider: _config.gifProvider);
      if (pick == null || !mounted) return;
      if (pick is GifPickResult) {
        _addProviderGif(pick.gif);
        return;
      }
    }
    final XFile? file;
    try {
      file = await ImagePicker().pickImage(
        source: ImageSource.gallery,
        requestFullMetadata: false,
      );
    } catch (_) {
      if (mounted) {
        showMessage(context, l10n.composerCantOpenPhotos, isError: true);
      }
      return;
    }
    if (file == null || !mounted) return;
    final bytes = await file.readAsBytes();
    if (!mounted) return;
    final contentType = _contentTypeFor(file.name, file.mimeType);
    if (contentType != 'image/gif' || !_isGifBytes(bytes)) {
      showMessage(context, l10n.composerNotAGif, isError: true);
      return;
    }
    if (bytes.length > _config.maxImageBytes) {
      showMessage(
        context,
        l10n.composerImageTooLarge(
          (_config.maxImageBytes / (1024 * 1024)).round(),
        ),
        isError: true,
      );
      return;
    }
    final attachment = _Attachment(
      bytes: bytes,
      contentType: contentType,
      name: file.name,
    );
    setState(() => _attachments.add(attachment));
    _startUpload(attachment);
  }

  /// Attaches a GIF chosen in the provider picker. No bytes pass through the device: the API fetches it from
  /// the provider's CDN and runs it through the ordinary pipeline, and the row shows that like an upload.
  void _addProviderGif(GifResult gif) {
    final attachment = _Attachment.providerGif(
      providerId: gif.id,
      previewUrl: gif.previewUrl,
      title: gif.title,
    );
    setState(() => _attachments.add(attachment));
    _startUpload(attachment);
  }

  /// The file's own magic number, because a picker's mime type is sometimes just the extension.
  static bool _isGifBytes(Uint8List bytes) =>
      bytes.length >= 6 &&
      bytes[0] == 0x47 && // G
      bytes[1] == 0x49 && // I
      bytes[2] == 0x46; // F

  Future<void> _pickImages() async {
    final l10n = L10n.of(context);
    if (_attachments.any((a) => a.isVideo)) {
      showMessage(context, l10n.composerVideoAlone, isError: true);
      return;
    }
    if (_attachments.length >= _config.mediaPerPostMax) {
      showMessage(
        context,
        l10n.composerTooManyPhotos(_config.mediaPerPostMax),
        isError: true,
      );
      return;
    }

    final picker = ImagePicker();
    final List<XFile> picked;
    try {
      picked = await picker.pickMultiImage(
        limit: _config.mediaPerPostMax - _attachments.length,
      );
    } catch (error) {
      if (mounted) {
        showMessage(context, l10n.composerCantOpenPhotos, isError: true);
      }
      return;
    }
    if (picked.isEmpty || !mounted) return;

    for (final file in picked) {
      final bytes = await file.readAsBytes();
      if (!mounted) return;

      final contentType = _contentTypeFor(file.name, file.mimeType);
      if (!_config.allowedImageTypes.contains(contentType)) {
        showMessage(
          context,
          contentType == 'image/gif'
              ? l10n.composerGifNotAccepted
              : l10n.composerUnsupportedType,
          isError: true,
        );
        continue;
      }
      if (bytes.length > _config.maxImageBytes) {
        showMessage(
          context,
          l10n.composerImageTooLarge(
            (_config.maxImageBytes / (1024 * 1024)).round(),
          ),
          isError: true,
        );
        continue;
      }

      final attachment = _Attachment(
        bytes: bytes,
        contentType: contentType,
        name: file.name,
      );
      setState(() => _attachments.add(attachment));
      _startUpload(attachment);
    }
  }

  /// One video, on its own. A video post gives the reader a player rather than a gallery, so the server
  /// treats a single video as the post's kind — mixing it with photos is refused here before it starts.
  Future<void> _pickVideo() async {
    final l10n = L10n.of(context);
    if (_attachments.isNotEmpty) {
      showMessage(context, l10n.composerVideoOnlyAttachment, isError: true);
      return;
    }
    final PickedVideo? video;
    try {
      video = await pickVideo(_config);
    } on VideoPickRefused catch (refused) {
      if (mounted) showMessage(context, refused.message, isError: true);
      return;
    } catch (_) {
      if (mounted) {
        showMessage(context, l10n.composerCantOpenVideos, isError: true);
      }
      return;
    }
    if (video == null || !mounted) return;
    final attachment = _Attachment.video(video);
    setState(() => _attachments.add(attachment));
    _startUpload(attachment);
  }

  void _startUpload(_Attachment attachment) {
    final services = NexoraScope.of(context);
    attachment.subscription?.cancel();
    attachment
      ..error = null
      ..phase = UploadPhase.requestingTicket
      ..fraction = 0;

    final video = attachment.video;
    final providerId = attachment.providerId;
    final uploads = providerId != null
        ? services.media.importGif(providerId)
        : video != null
        ? services.media.uploadFile(
            file: video.file,
            contentType: video.contentType,
          )
        : services.media.upload(
            bytes: attachment.bytes,
            contentType: attachment.contentType,
          );
    attachment.subscription = uploads.listen((progress) {
      if (!mounted) return;
      final hadId = attachment.assetId != null;
      setState(() {
        attachment.phase = progress.phase;
        attachment.fraction = progress.fraction;
        attachment.assetId = progress.assetId ?? attachment.assetId;
        attachment.asset = progress.asset ?? attachment.asset;
        attachment.error = progress.error;
      });
      // The draft keeps asset ids, so it is rewritten once the server has given this one an id.
      if (!hadId && attachment.assetId != null) _scheduleDraftSave();
    });
  }

  /// Moves an attachment to [to], for the drag handle and the Move earlier / later buttons alike. The order
  /// here is the order `mediaAssetIds` is sent in, which is the order readers see.
  void _moveAttachment(int from, int to) {
    if (_reviewOnly || _submitting) return;
    final moved = _attachments[from];
    var changed = false;
    setState(() => changed = moveItem(_attachments, from, to));
    if (!changed) return;
    _scheduleDraftSave();
    final l10n = L10n.of(context);
    // Announced, because a drag or a button press gives a screen-reader user no other sign it worked.
    SemanticsService.sendAnnouncement(
      View.of(context),
      l10n.composerAttachmentMoved(
        _attachments.indexOf(moved) + 1,
        _attachments.length,
      ),
      Directionality.of(context),
    );
  }

  void _removeAttachment(_Attachment attachment) {
    if (_reviewOnly ||
        _submitting ||
        !_sameValidatedDraftOwner(_editorServices)()) {
      return;
    }
    attachment.subscription?.cancel();
    final assetId = attachment.assetId;
    setState(() => _attachments.remove(attachment));
    _scheduleDraftSave();
    if (assetId != null && !attachment.draftVerificationPending) {
      // Best effort. An orphaned asset is reaped server-side, so a failure here costs storage briefly
      // rather than leaving the user with something they thought they removed.
      NexoraScope.of(context).media.delete(assetId).ignore();
    }
  }

  Future<void> _editAltText(_Attachment attachment) async {
    if (_reviewOnly ||
        _submitting ||
        !_sameValidatedDraftOwner(_editorServices)()) {
      return;
    }
    final controller = TextEditingController(text: attachment.altText);
    final result = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(L10n.of(context).composerAltText),
        content: TextField(
          controller: controller,
          maxLines: 3,
          maxLength: _config.altTextMaxChars,
          autofocus: true,
          decoration: InputDecoration(
            hintText: L10n.of(context).composerAltTextHint,
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: Text(L10n.of(context).actionCancel),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(controller.text.trim()),
            child: Text(L10n.of(context).actionSave),
          ),
        ],
      ),
    );
    controller.dispose();
    if (result == null || !mounted) return;

    setState(() => attachment.altText = result);
    _scheduleDraftSave();
    final assetId = attachment.assetId;
    if (assetId != null && result.isNotEmpty) {
      try {
        await NexoraScope.of(context).media.setAltText(assetId, result);
      } catch (error) {
        if (mounted) showMessage(context, describeError(error), isError: true);
      }
    }
  }

  // ---------------------------------------------------------------- publishing

  bool get _canSubmit {
    if (_submitting ||
        _reviewOnly ||
        !_sameValidatedDraftOwner(_editorServices)() ||
        _restoring ||
        _attachments.any((row) => row.draftVerificationPending)) {
      return false;
    }
    final hasText = _body.text.trim().isNotEmpty;
    if (widget.quotePostId != null) {
      return hasText &&
          _body.text.trim().length <= 5000 &&
          _audience != Audience.custom;
    }
    final hasMedia = _attachments.any((a) => a.isUsable);
    final hasPoll =
        _pollEnabled &&
        _pollOptions.where((o) => o.text.trim().isNotEmpty).length >= 2;
    if (!hasText && !hasMedia && !hasPoll) return false;
    // An upload still in flight blocks publishing rather than being silently dropped: the server drops
    // an unknown asset id without failing the post, so publishing early loses the photo quietly.
    if (_attachments.any((a) => !a.isDone && a.error == null)) return false;
    return true;
  }

  Future<void> _submit() async {
    if (!_canSubmit) return;
    final services = _editorServices;
    final scope = _draftReadScope(services);
    final owner = _editorOwner;
    if (owner == null || !scope()) return;
    final clearDraft = _captureDraftClear(services);
    final generation = services.store.privatePageGeneration;
    _draftTimer?.cancel();
    _submitEpoch = services.api.credentialEpoch;
    setState(() => _submitting = true);
    final text = _body.text.trim();
    final quoteId = widget.quotePostId;
    final audience = _audience.wire;
    final replySettings = _replySettings.wire;
    final mediaIds = List<String>.unmodifiable(
      _attachments.where((a) => a.isUsable).map((a) => a.assetId!),
    );
    final custom = _audience == Audience.custom
        ? List<String>.unmodifiable(
            _customAudience.map((member) => member.userId),
          )
        : null;
    final feeling = _feeling;
    final place = _place;
    final scheduled = _canSchedule ? _scheduledFor : null;
    final hasAltText = _attachments.any((a) => a.altText.trim().isNotEmpty);
    Map<String, Object?>? poll;
    if (_pollEnabled) {
      final options = _pollOptions
          .map((option) => option.text.trim())
          .where((label) => label.isNotEmpty)
          .toList(growable: false);
      if (options.length >= 2) poll = {'options': options};
    }
    final queueable =
        mediaIds.isEmpty &&
        poll == null &&
        widget.authorPageId == null &&
        scheduled == null &&
        custom == null &&
        quoteId == null;
    // Only a physical interface known absent before any dispatch proves
    // there has been no attempt. An unreachable API or lost response does not.
    final offlineBeforeDispatch = services.network.deviceOffline;
    if (offlineBeforeDispatch && !queueable) {
      setState(() => _submitting = false);
      showMessage(
        context,
        describeError(ApiException.network()),
        isError: true,
      );
      return;
    }
    final fingerprint = sha256
        .convert(
          utf8.encode(
            jsonEncode({
              'body': text,
              'audience': audience,
              'media': mediaIds,
              'community': widget.communityId,
              'page': widget.authorPageId,
              'quote': quoteId,
              'reply': replySettings,
              'custom': custom,
              'poll': poll,
              'feeling': feeling,
              'place': place,
              'scheduled': scheduled?.toUtc().toIso8601String(),
            }),
          ),
        )
        .toString();
    final key =
        'post-${DateTime.now().toUtc().microsecondsSinceEpoch.toRadixString(36)}-${Random.secure().nextInt(1 << 32).toRadixString(36)}';
    Future<void> clearReview() => services.store.clearPostCreateReview(
      fingerprint,
      key,
      viewerId: owner,
      generation: generation,
    );
    final contextReview = _reviewContext;
    Future<void> clearAttemptDraft() async {
      if (!scope()) return;
      if (contextReview == null) {
        await clearDraft();
      } else {
        await services.store.writePostContextReview(
          contextReview,
          null,
          viewerId: owner,
          generation: generation,
        );
      }
    }

    Future<void> persistAttemptDraft(bool review) async {
      if (!scope()) return;
      final draft = <String, dynamic>{
        'body': text,
        'audience': audience,
        'replySettings': replySettings,
        'feeling': feeling,
        'place': place,
        'scheduledFor': scheduled?.toUtc().toIso8601String(),
        if (poll != null) 'pollOptions': poll['options'],
        'attachments': [
          for (final item in _attachments)
            if (item.assetId != null) item.toDraft(),
        ],
        if (_customAudience.isNotEmpty)
          'customAudience': [
            for (final member in _customAudience) member.toJson(),
          ],
        if (review) 'reviewOnly': true,
      };
      if (contextReview == null) {
        await services.store.writeDraft(
          draft,
          viewerId: owner,
          generation: generation,
        );
      } else {
        await services.store.writePostContextReview(
          contextReview,
          review ? draft : null,
          viewerId: owner,
          generation: generation,
        );
      }
    }

    void unconfirmed() {
      if (!mounted) return;
      setState(() {
        _reviewOnly = true;
        _submitting = false;
      });
    }

    try {
      // A failed local read/write is not proof there was no earlier attempt.
      final reserved = await services.store.reservePostCreateReview(
        fingerprint,
        key,
        viewerId: owner,
        generation: generation,
      );
      if (!mounted) return;
      if (!reserved || !scope()) {
        unconfirmed();
        return;
      }
      _reservedAttempt = true;
      await persistAttemptDraft(true);
      if (!scope()) {
        unconfirmed();
        return;
      }
    } catch (_) {
      unconfirmed();
      return;
    }

    if (offlineBeforeDispatch) {
      try {
        await services.outbox.enqueue(
          body: text,
          audience: audience,
          replySettings: replySettings,
          communityId: widget.communityId,
          communityName: widget.communityName,
          feeling: feeling,
          locationName: place,
        );
        if (!scope()) return;
        _draftTimer?.cancel();
        await clearAttemptDraft();
        if (!scope()) return;
        await clearReview();
        if (!mounted || !scope()) return;
        final l10n = L10n.of(context);
        Navigator.of(context).pop();
        showMessage(context, l10n.composerQueuedOffline);
      } catch (_) {
        unconfirmed();
      }
      return;
    }
    final attachmentObservation =
        mediaIds.isNotEmpty &&
            _usesOrdinaryDraft &&
            widget.authorPageId == null &&
            scheduled == null
        ? PostAttachmentObservation(owner, _submitEpoch!)
        : null;
    try {
      final created = quoteId != null
          ? await services.posts.quoteExact(
              quoteId,
              body: text,
              audience: audience,
              owner: owner,
              idempotencyKey: key,
            )
          : await services.posts.create(
              body: text,
              audience: audience,
              mediaAssetIds: mediaIds.isEmpty ? null : mediaIds,
              communityId: widget.communityId,
              authorPageId: widget.authorPageId,
              customAudienceUserIds: custom,
              replySettings: replySettings,
              poll: poll,
              feeling: feeling,
              location: place == null ? null : PostLocation(name: place),
              scheduledFor: scheduled,
              attachmentObservation: attachmentObservation,
              exactOwner: owner,
              idempotencyKey: key,
            );
      if (!scope()) {
        unconfirmed();
        return;
      }
      // Exact own 201: clear the attempted marker, then only this same draft.
      _draftTimer?.cancel();
      await clearAttemptDraft();
      if (!scope()) return;
      await clearReview();
      if (!scope()) return;
      if (quoteId != null) {
        services.analytics.record(
          'share_created',
          properties: {'postId': quoteId, 'channel': 'quote'},
        );
      } else if (!created.isScheduled && !created.pendingApproval) {
        services.analytics.record(
          'post_created',
          properties: {
            'postId': created.id,
            'kind': created.kind,
            'audience': created.audience,
            'mediaCount': created.media.length,
            'bodyLength': text.runes.length,
            'hasAltText': hasAltText,
          },
        );
      }
      if (!mounted) return;
      final l10n = L10n.of(context);
      final time = created.scheduledFor;
      final attachmentMessage = switch (attachmentObservation?.result) {
        PostAttachmentReceipt.notAllConfirmed =>
          l10n.composerAttachmentsNotConfirmed,
        PostAttachmentReceipt.processing => l10n.composerAttachmentsProcessing,
        PostAttachmentReceipt.unavailable =>
          l10n.composerAttachmentsStatusUnavailable,
        _ => l10n.composerPosted,
      };
      final narrowed =
          widget.authorPageId == null && created.audience != audience;
      Navigator.of(context).pop(created.id);
      final outcome = created.isScheduled && time != null
          ? l10n.composerScheduledFor(dateTimeOf(context, time))
          : created.pendingApproval
          ? l10n.composerSentForApproval
          : attachmentMessage;
      showMessage(
        context,
        narrowed
            ? '$outcome\n${l10n.postAudienceNarrowed(audienceLabelOf(l10n, created.audience))}'
            : outcome,
      );
    } on ApiException catch (error) {
      if (!scope()) {
        unconfirmed();
        return;
      }
      // Only an explicit, non-conflicting client refusal permits a corrected
      // new intent. A timeout, lost response, malformed receipt, conflict or
      // upstream error retains the original immutable attempt marker.
      final refused =
          error.status >= 400 &&
          error.status < 500 &&
          !const [408, 409, 425, 429].contains(error.status);
      if (!refused) {
        unconfirmed();
        return;
      }
      try {
        await clearReview();
        await persistAttemptDraft(false);
      } catch (_) {
        unconfirmed();
        return;
      }
      if (!scope() || !mounted) return;
      _reservedAttempt = false;
      if (error.status == 403 && scheduled != null) {
        setState(() {
          _submitting = false;
          _scheduledFor = null;
        });
        showMessage(
          context,
          L10n.of(context).composerScheduleNotAllowed,
          isError: true,
        );
        return;
      }
      setState(() => _submitting = false);
      showMessage(context, describeError(error), isError: true);
    } catch (_) {
      unconfirmed();
    }
  }

  Future<void> _discardReviewedDraft() async {
    final scope = _draftReadScope(_editorServices);
    if (!scope()) return;
    final l10n = L10n.of(context);
    final clear = _captureDraftClear(_editorServices);
    final contextReview = _reviewContext;
    final generation = _editorServices.store.privatePageGeneration;
    final owner = _editorOwner;
    final ok = await confirmDestructive(
      context,
      title: l10n.composerDiscard,
      message: l10n.composerPublishUnconfirmed,
      confirmLabel: l10n.composerDiscard,
    );
    if (!ok || !mounted || !scope()) return;
    try {
      if (contextReview == null) {
        await clear();
      } else if (owner != null) {
        await _editorServices.store.writePostContextReview(
          contextReview,
          null,
          viewerId: owner,
          generation: generation,
        );
      }
      if (mounted && scope()) Navigator.of(context).pop();
    } catch (error) {
      if (mounted && scope()) {
        showMessage(context, describeError(error), isError: true);
      }
    }
  }

  void _reviewPosts() {
    if (!_sameValidatedDraftOwner(_editorServices)()) return;
    final page = widget.authorPageId;
    final community = widget.communityId;
    final route = _scheduledFor != null
        ? '/posts/scheduled'
        : page != null
        ? '/pages/${Uri.encodeComponent(page)}'
        : community != null
        ? '/c/${Uri.encodeComponent(community)}'
        : '/me';
    context.push(route);
  }

  Future<void> _chooseFeeling() async {
    final choice = await showFeelingPicker(context, current: _feeling);
    if (choice != null && mounted) setState(() => _feeling = choice.key);
  }

  Future<void> _choosePlace() async {
    final name = await showPlaceDialog(context, current: _place);
    if (name != null && mounted) {
      setState(() => _place = name.isEmpty ? null : name);
    }
  }

  Future<void> _chooseSchedule() async {
    final chosen = await pickScheduleTime(context, initial: _scheduledFor);
    if (chosen != null && mounted) setState(() => _scheduledFor = chosen);
  }

  /// The chosen feeling, place and publication time, each removable.
  Widget _extras(BuildContext context) {
    final l10n = L10n.of(context);
    final feeling = _feeling;
    final place = _place;
    final scheduledFor = _scheduledFor;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          spacing: Space.x8,
          runSpacing: Space.x4,
          children: [
            if (feeling != null)
              ExtraChip(
                leading: Text(feelingEmoji[feeling] ?? ''),
                label: l10n.postFeelingLine(feelingLabel(l10n, feeling)),
                onTap: _submitting ? null : _chooseFeeling,
                onRemove: _submitting
                    ? null
                    : () => setState(() => _feeling = null),
                removeLabel: l10n.composerFeelingRemove,
              ),
            if (place != null)
              ExtraChip(
                leading: const Icon(Icons.place_outlined, size: 18),
                label: place,
                onTap: _submitting ? null : _choosePlace,
                onRemove: _submitting
                    ? null
                    : () => setState(() => _place = null),
                removeLabel: l10n.composerLocationRemove,
              ),
            if (scheduledFor != null && _canSchedule)
              ExtraChip(
                key: const Key('composer-schedule-chip'),
                leading: const Icon(Icons.schedule, size: 18),
                label: l10n.composerScheduledChip(
                  dateTimeOf(context, scheduledFor),
                ),
                onTap: _submitting ? null : _chooseSchedule,
                onRemove: _submitting
                    ? null
                    : () => setState(() => _scheduledFor = null),
                removeLabel: l10n.composerScheduleRemove,
              ),
          ],
        ),
        if (scheduledFor != null && _canSchedule)
          TextButton(
            onPressed: () => context.push('/posts/scheduled'),
            style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
            child: Text(l10n.scheduledPostsOpen),
          ),
      ],
    );
  }

  Future<void> Function() _captureDraftClear(Services services) {
    final owner = _editorOwner;
    final session = services.api.sessionGeneration;
    final generation = services.store.privatePageGeneration;
    return () async {
      if (!_usesOrdinaryDraft ||
          owner == null ||
          owner != services.session.profileCacheOwner ||
          session != services.api.sessionGeneration ||
          generation != services.store.privatePageGeneration) {
        return;
      }
      await services.store.writeDraft(
        null,
        viewerId: owner,
        generation: generation,
      );
    };
  }

  Future<bool> _confirmDiscard() async {
    if (_body.text.trim().isEmpty && _attachments.isEmpty) return true;
    // Context composers can cancel the close or deliberately discard in-memory
    // text. Only the ordinary composer can offer to leave its saved draft.
    final services = NexoraScope.of(context);
    final store = _usesOrdinaryDraft ? services.store : null;
    final clearDraft = _captureDraftClear(services);
    final l10n = L10n.of(context);
    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (store != null)
              ListTile(
                leading: const Icon(Icons.save_outlined),
                title: Text(l10n.composerKeepDraft),
                onTap: () => Navigator.of(context).pop('keep'),
              )
            else
              ListTile(
                leading: const Icon(Icons.arrow_back_outlined),
                title: Text(l10n.actionCancel),
                onTap: () => Navigator.of(context).pop(),
              ),
            ListTile(
              leading: const Icon(Icons.delete_outline),
              title: Text(l10n.composerDiscard),
              onTap: () => Navigator.of(context).pop('discard'),
            ),
          ],
        ),
      ),
    );
    if (action == null) return false;
    if (action == 'discard' && store != null) {
      await clearDraft();
    }
    return true;
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    if (!_sameValidatedDraftOwner(_editorServices)()) {
      return Scaffold(
        appBar: AppBar(),
        body: Padding(
          padding: const EdgeInsets.all(Space.x16),
          child: Text(l10n.deleteAccountScreenSessionChanged),
        ),
      );
    }
    if (_reviewOnly) {
      return Scaffold(
        appBar: AppBar(title: Text(l10n.actionPost)),
        body: ListView(
          padding: const EdgeInsets.all(Space.x16),
          children: [
            Semantics(
              liveRegion: true,
              child: Text(l10n.composerPublishUnconfirmed),
            ),
            const SizedBox(height: Space.x16),
            Text(_body.text),
            for (final item in _attachments) Text(item.name),
            for (final item in _pollOptions)
              if (item.text.isNotEmpty) Text(item.text),
            if (_place != null) Text(_place!),
            if (_scheduledFor != null)
              Text(dateTimeOf(context, _scheduledFor!)),
            TextButton(
              onPressed: _reviewPosts,
              child: Text(l10n.composerReviewPosts),
            ),
            TextButton(
              onPressed: _discardReviewedDraft,
              child: Text(l10n.composerDiscard),
            ),
          ],
        ),
      );
    }
    final bodyLimit = widget.quotePostId == null
        ? _config.postBodyMaxChars
        : min(_config.postBodyMaxChars, 5000);
    final remaining = bodyLimit - _body.text.characters.length;

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        final discard = await _confirmDiscard();
        if (discard && context.mounted) Navigator.of(context).pop();
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(
            widget.communityName != null
                ? l10n.composerPostTo(widget.communityName!)
                : widget.quotePostId != null
                ? l10n.composerQuoteTitle
                : l10n.actionPost,
          ),
          leading: IconButton(
            icon: const Icon(Icons.close),
            tooltip: l10n.actionClose,
            onPressed: () async {
              final discard = await _confirmDiscard();
              if (discard && context.mounted) Navigator.of(context).pop();
            },
          ),
          actions: [
            Padding(
              padding: const EdgeInsets.symmetric(
                horizontal: Space.x8,
                vertical: Space.x8,
              ),
              child: FilledButton(
                onPressed: _canSubmit ? _submit : null,
                style: FilledButton.styleFrom(minimumSize: const Size(72, 36)),
                child: _submitting
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.white,
                        ),
                      )
                    : Text(
                        _scheduledFor != null && _canSchedule
                            ? l10n.composerScheduleAction
                            : l10n.actionPost,
                      ),
              ),
            ),
          ],
        ),
        body: ListView(
          padding: const EdgeInsets.all(Space.x16),
          children: [
            _audienceRow(context),
            if (widget.communityId != null) _communityRulesReminder(context),
            if (_audience == Audience.custom &&
                widget.authorPageId == null &&
                widget.communityId == null)
              Row(
                children: [
                  Expanded(
                    child: Text(
                      // Said plainly: the server treats an empty custom audience as "only me".
                      _customAudience.isEmpty
                          ? l10n.composerCustomAudienceEmpty
                          : _customAudience
                                    .map((member) => member.name)
                                    .take(3)
                                    .join(', ') +
                                (_customAudience.length > 3
                                    ? l10n.composerCustomAudienceMore(
                                        _customAudience.length - 3,
                                      )
                                    : ''),
                      style: TextStyle(color: colors.textMuted, fontSize: 12),
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  TextButton(
                    key: const Key('composer-custom-audience-edit'),
                    onPressed: _submitting ? null : _chooseCustomAudience,
                    style: TextButton.styleFrom(
                      minimumSize: const Size(48, 48),
                    ),
                    child: Text(l10n.composerCustomAudienceEdit),
                  ),
                ],
              ),
            const SizedBox(height: Space.x12),
            TextField(
              controller: _body,
              enabled: !_reviewOnly && !_submitting,
              autofocus: !_reviewOnly,
              minLines: 5,
              maxLines: null,
              maxLength: bodyLimit,
              textCapitalization: TextCapitalization.sentences,
              decoration: InputDecoration(
                hintText: l10n.composerHint,
                border: InputBorder.none,
                enabledBorder: InputBorder.none,
                focusedBorder: InputBorder.none,
                filled: false,
                counterText: '',
              ),
              style: const TextStyle(fontSize: 17, height: 1.45),
            ),
            if (_suggestions.isNotEmpty && _token != null)
              _SuggestionList(
                kind: _token!.kind,
                results: _suggestions,
                onSelected: _complete,
              ),
            if (_attachments.isNotEmpty) ...[
              const SizedBox(height: Space.x8),
              // Reorderable by dragging the handle and, for anyone who cannot drag, by the Move earlier / later
              // buttons on each row. The order is the order the post shows them in.
              ReorderableListView.builder(
                key: const Key('composer-attachments'),
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                buildDefaultDragHandles: false,
                itemCount: _attachments.length,
                // onReorderItem reports the final index (already adjusted for the removed item), which is what
                // moveItem takes.
                onReorderItem: (from, to) {
                  if (!_submitting && !_reviewOnly) _moveAttachment(from, to);
                },
                itemBuilder: (context, index) {
                  final attachment = _attachments[index];
                  final reorderable = _attachments.length > 1 && !_submitting;
                  return Padding(
                    key: ObjectKey(attachment),
                    padding: const EdgeInsetsDirectional.only(bottom: Space.x8),
                    child: _AttachmentRow(
                      attachment: attachment,
                      position: index + 1,
                      count: _attachments.length,
                      dragHandle: reorderable
                          ? ReorderableDragStartListener(
                              index: index,
                              child: Tooltip(
                                message: l10n.composerAttachmentDrag,
                                child: const SizedBox(
                                  width: kTapTarget,
                                  height: kTapTarget,
                                  child: Icon(Icons.drag_indicator),
                                ),
                              ),
                            )
                          : null,
                      onMoveEarlier: reorderable && index > 0
                          ? () => _moveAttachment(index, index - 1)
                          : null,
                      onMoveLater:
                          reorderable && index < _attachments.length - 1
                          ? () => _moveAttachment(index, index + 1)
                          : null,
                      onRemove: () => _removeAttachment(attachment),
                      onRetry: attachment.draftVerificationPending
                          ? (attachment.checkingDraftAsset
                                ? null
                                : () => _recheckDraftAttachment(attachment))
                          : (attachment.canRetry
                                ? () => _startUpload(attachment)
                                : null),
                      onAltText: () => _editAltText(attachment),
                    ),
                  );
                },
              ),
            ],
            if (_pollEnabled) ...[
              const SizedBox(height: Space.x8),
              _pollEditor(context),
            ],
            if (_feeling != null ||
                _place != null ||
                _scheduledFor != null) ...[
              const SizedBox(height: Space.x8),
              _extras(context),
            ],
            const SizedBox(height: Space.x16),
            Divider(color: colors.border),
            Row(
              children: [
                // Scrolls rather than wraps: seven tools do not fit a 360 dp phone, and a second row of icons
                // would push the reply settings below the keyboard.
                if (widget.quotePostId == null)
                  Expanded(
                    child: SingleChildScrollView(
                      scrollDirection: Axis.horizontal,
                      child: Row(
                        children: [
                          IconButton(
                            onPressed: _submitting ? null : _pickImages,
                            icon: const Icon(Icons.image_outlined),
                            tooltip: l10n.composerAddPhoto,
                          ),
                          if (_gifAllowed)
                            IconButton(
                              onPressed: _submitting ? null : _pickGif,
                              icon: const Icon(Icons.gif_box_outlined),
                              tooltip: l10n.composerAddGif,
                            ),
                          if (_config.videoUploadAvailable)
                            IconButton(
                              onPressed: _submitting ? null : _pickVideo,
                              icon: const Icon(Icons.videocam_outlined),
                              tooltip: l10n.composerAddVideo,
                            ),
                          IconButton(
                            onPressed: _submitting
                                ? null
                                : () => setState(() {
                                    _pollEnabled = !_pollEnabled;
                                    // A poll cannot be scheduled; the server refuses the combination.
                                    if (_pollEnabled) _scheduledFor = null;
                                    if (_pollEnabled && _pollOptions.isEmpty) {
                                      _pollOptions.addAll([
                                        TextEditingController(),
                                        TextEditingController(),
                                      ]);
                                    }
                                  }),
                            icon: Icon(
                              _pollEnabled ? Icons.poll : Icons.poll_outlined,
                            ),
                            tooltip: l10n.composerPoll,
                            color: _pollEnabled ? colors.accent : null,
                          ),
                          IconButton(
                            key: const Key('composer-feeling'),
                            onPressed: _submitting ? null : _chooseFeeling,
                            icon: const Icon(Icons.mood_outlined),
                            tooltip: l10n.composerFeelingAdd,
                            color: _feeling != null ? colors.accent : null,
                          ),
                          IconButton(
                            key: const Key('composer-place'),
                            onPressed: _submitting ? null : _choosePlace,
                            icon: const Icon(Icons.add_location_alt_outlined),
                            tooltip: l10n.composerLocationAdd,
                            color: _place != null ? colors.accent : null,
                          ),
                          if (_canSchedule)
                            IconButton(
                              key: const Key('composer-schedule'),
                              onPressed: _submitting ? null : _chooseSchedule,
                              icon: const Icon(Icons.schedule),
                              tooltip: l10n.composerSchedule,
                              color: _scheduledFor != null
                                  ? colors.accent
                                  : null,
                            ),
                        ],
                      ),
                    ),
                  ),
                if (widget.quotePostId != null) const Spacer(),
                const SizedBox(width: Space.x8),
                Text(
                  '$remaining',
                  style: TextStyle(
                    color: remaining < 0
                        ? colors.danger
                        : remaining < 100
                        ? colors.warning
                        : colors.textSubtle,
                    fontSize: 13,
                  ),
                ),
              ],
            ),
            if (widget.quotePostId == null && !_config.videoUploadAvailable)
              Padding(
                padding: const EdgeInsetsDirectional.only(top: Space.x8),
                child: Text(
                  // Stated rather than hidden. A missing button with no explanation reads as a bug; this
                  // is a server capability the user cannot change and should not be left guessing about.
                  l10n.composerVideoUnavailable,
                  style: TextStyle(color: colors.textSubtle, fontSize: 12),
                ),
              ),
            const SizedBox(height: Space.x16),
            if (widget.quotePostId == null) _replySettingsRow(context),
          ],
        ),
      ),
    );
  }

  Widget _communityRulesReminder(BuildContext context) {
    final l = L10n.of(context);
    final snapshot = widget.communityRules;
    final rules = snapshot?.communityId == widget.communityId
        ? snapshot?.rules
        : null;
    if (rules == null || rules.isEmpty) {
      return ListTile(
        contentPadding: EdgeInsets.zero,
        leading: const Icon(Icons.rule_outlined),
        title: Text(l.communitiesRules),
        subtitle: Text(
          rules == null
              ? l.composerCommunityRulesUnavailable
              : l.composerCommunityRulesEmpty,
        ),
      );
    }
    return ExpansionTile(
      key: const Key('composer-community-rules'),
      tilePadding: EdgeInsets.zero,
      leading: const Icon(Icons.rule_outlined),
      title: Text(l.communitiesRules),
      subtitle: Text(l.composerCommunityRulesLoaded),
      children: [
        for (final rule in rules)
          ListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(rule.title),
            subtitle: rule.detail == null ? null : Text(rule.detail!),
          ),
      ],
    );
  }

  Widget _audienceRow(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);

    // A page post is public and cannot be anything else — the server refuses a narrower audience rather
    // than reconciling it, because every value below PUBLIC is defined by the *operator's* relationship
    // graph. So the picker is replaced by the rule rather than shown disabled: a greyed-out control would
    // imply the choice exists and is temporarily unavailable.
    if (widget.authorPageId != null) {
      return Row(
        children: [
          Icon(Icons.flag_outlined, size: 16, color: colors.textMuted),
          const SizedBox(width: Space.x6),
          Expanded(
            child: Text(
              l10n.composerPostingAsPage(
                widget.authorPageName ?? l10n.composerYourPage,
              ),
              style: TextStyle(color: colors.textMuted, fontSize: 13),
            ),
          ),
        ],
      );
    }

    // A community post's audience is the community. Offering a picker would imply a post could be
    // narrower or wider than its container, which the server does not model — there is deliberately no
    // `Audience.COMMUNITY`, because that would open a leak between a public post and a private group.
    if (widget.communityId != null) {
      return Row(
        children: [
          Icon(Icons.groups_outlined, size: 16, color: colors.textMuted),
          const SizedBox(width: Space.x6),
          Expanded(
            child: Text(
              l10n.composerVisibleToMembers(
                widget.communityName ?? l10n.composerThisCommunity,
              ),
              style: TextStyle(color: colors.textMuted, fontSize: 13),
            ),
          ),
        ],
      );
    }

    return Align(
      alignment: AlignmentDirectional.centerStart,
      child: OutlinedButton.icon(
        onPressed: _submitting
            ? null
            : () async {
                final chosen = await showModalBottomSheet<Audience>(
                  context: context,
                  builder: (context) => SafeArea(
                    // Scrolls: six options with descriptions do not fit a short phone or large text.
                    child: SingleChildScrollView(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          for (final value in Audience.values)
                            if (widget.quotePostId == null ||
                                value != Audience.custom)
                              ListTile(
                                key: Key('composer-audience-${value.wire}'),
                                title: Text(audienceLabelOf(l10n, value.wire)),
                                subtitle: Text(
                                  audienceDescriptionOf(l10n, value),
                                ),
                                trailing: _audience == value
                                    ? const Icon(Icons.check)
                                    : null,
                                onTap: () => Navigator.of(context).pop(value),
                              ),
                        ],
                      ),
                    ),
                  ),
                );
                if (chosen == null || !mounted) return;
                if (chosen == Audience.custom) {
                  // Custom is only chosen together with its people; dismissing the picker keeps the old audience.
                  final picked = await _chooseCustomAudience();
                  if (!picked) return;
                }
                setState(() => _audience = chosen);
                _scheduleDraftSave();
              },
        icon: Icon(
          _audience == Audience.custom ? Icons.group_outlined : Icons.public,
          size: 16,
        ),
        label: Text(
          _audience == Audience.custom
              ? l10n.composerCustomAudienceLabel(_customAudience.length)
              : audienceLabelOf(l10n, _audience.wire),
        ),
        style: OutlinedButton.styleFrom(
          minimumSize: const Size(0, 34),
          padding: const EdgeInsets.symmetric(horizontal: Space.x12),
          textStyle: const TextStyle(fontSize: 13, fontWeight: FontWeight.w500),
        ),
      ),
    );
  }

  /// Opens the member picker for a `CUSTOM` audience. Returns whether the person confirmed a selection.
  Future<bool> _chooseCustomAudience() async {
    final picked = await showCustomAudienceSheet(
      context,
      selected: _customAudience,
    );
    if (picked == null || !mounted) return false;
    setState(() => _customAudience = picked);
    _scheduleDraftSave();
    return true;
  }

  Widget _replySettingsRow(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    return Row(
      children: [
        Icon(Icons.mode_comment_outlined, size: 16, color: colors.textMuted),
        const SizedBox(width: Space.x8),
        Expanded(
          child: Text(
            l10n.composerWhoCanReply,
            style: TextStyle(color: colors.textMuted, fontSize: 13),
          ),
        ),
        DropdownButton<ReplySettings>(
          value: _replySettings,
          underline: const SizedBox.shrink(),
          isDense: true,
          style: TextStyle(fontSize: 13, color: colors.text),
          items: [
            for (final value in ReplySettings.values)
              DropdownMenuItem(
                value: value,
                child: Text(replySettingsLabelOf(l10n, value)),
              ),
          ],
          onChanged: _submitting
              ? null
              : (value) => setState(
                  () => _replySettings = value ?? ReplySettings.everyone,
                ),
        ),
      ],
    );
  }

  Widget _pollEditor(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    return Container(
      padding: const EdgeInsets.all(Space.x12),
      decoration: BoxDecoration(
        border: Border.all(color: colors.border),
        borderRadius: BorderRadius.circular(Radii.lg),
      ),
      child: Column(
        children: [
          for (var index = 0; index < _pollOptions.length; index++)
            Padding(
              padding: const EdgeInsetsDirectional.only(bottom: Space.x8),
              child: Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _pollOptions[index],
                      maxLength: 80,
                      decoration: InputDecoration(
                        labelText: l10n.composerPollOption(index + 1),
                        counterText: '',
                        isDense: true,
                      ),
                      onChanged: (_) => setState(() {}),
                    ),
                  ),
                  if (_pollOptions.length > 2)
                    IconButton(
                      onPressed: () => setState(() {
                        _pollOptions.removeAt(index).dispose();
                      }),
                      icon: const Icon(Icons.remove_circle_outline),
                      iconSize: 18,
                      tooltip: l10n.composerPollRemoveOption,
                    ),
                ],
              ),
            ),
          if (_pollOptions.length < _config.pollOptionsMax)
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: TextButton.icon(
                onPressed: () =>
                    setState(() => _pollOptions.add(TextEditingController())),
                icon: const Icon(Icons.add, size: 16),
                label: Text(l10n.composerPollAddOption),
              ),
            ),
        ],
      ),
    );
  }

  static String _contentTypeFor(String name, String? mimeType) {
    if (mimeType != null && mimeType.isNotEmpty) return mimeType;
    final lower = name.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.gif')) return 'image/gif';
    return 'image/jpeg';
  }
}

class _AttachmentRow extends StatelessWidget {
  const _AttachmentRow({
    required this.attachment,
    required this.position,
    required this.count,
    required this.onRemove,
    required this.onRetry,
    required this.onAltText,
    this.dragHandle,
    this.onMoveEarlier,
    this.onMoveLater,
  });

  final _Attachment attachment;

  /// 1-based place in the tray, and the tray's size — announced with the thumbnail.
  final int position;
  final int count;
  final VoidCallback onRemove;

  /// Null when there is nothing to send again (a restored draft attachment has no bytes on this device).
  final VoidCallback? onRetry;
  final VoidCallback onAltText;

  /// The drag handle, when the tray has more than one item.
  final Widget? dragHandle;

  /// The accessible equivalents of dragging; null at the ends of the tray or with a single item.
  final VoidCallback? onMoveEarlier;
  final VoidCallback? onMoveLater;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    final label = switch (attachment.phase) {
      UploadPhase.requestingTicket => l10n.composerUploading,
      UploadPhase.uploading => l10n.composerUploading,
      UploadPhase.finalising => l10n.composerProcessing,
      UploadPhase.processing => l10n.composerProcessing,
      UploadPhase.ready =>
        attachment.name.isEmpty
            ? (attachment.isGif
                  ? l10n.composerGifBadge
                  : l10n.composerAttachmentPosition(position, count))
            : attachment.name,
      UploadPhase.failed => l10n.composerUploadFailed,
      UploadPhase.cancelled => l10n.composerUploadCancelled,
    };

    final Widget placeholder = Container(
      width: 44,
      height: 44,
      color: colors.surfaceSunken,
      child: Icon(
        attachment.isVideo ? Icons.movie_outlined : Icons.image_outlined,
        color: colors.textMuted,
      ),
    );
    final remote = attachment.previewUrl;
    final Widget thumbnail = attachment.isVideo
        ? placeholder
        : attachment.bytes.isNotEmpty
        ? Image.memory(
            attachment.bytes,
            width: 44,
            height: 44,
            fit: BoxFit.cover,
            // The bytes are already in memory from the picker, so this is a local decode rather
            // than a fetch — and it means the thumbnail is visible before the upload finishes.
            gaplessPlayback: true,
          )
        : remote != null
        ? CachedNetworkImage(
            imageUrl: remote,
            width: 44,
            height: 44,
            fit: BoxFit.cover,
            errorWidget: (context, url, error) => placeholder,
          )
        : placeholder;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            ?dragHandle,
            Semantics(
              label: attachment.isVideo
                  ? l10n.composerVideoLabel
                  : l10n.composerAttachmentPosition(position, count),
              image: true,
              child: ClipRRect(
                borderRadius: BorderRadius.circular(Radii.md),
                child: ExcludeSemantics(child: thumbnail),
              ),
            ),
            if (attachment.isGif)
              Padding(
                padding: const EdgeInsetsDirectional.only(start: Space.x6),
                child: Pill(label: l10n.composerGifBadge),
              ),
            const SizedBox(width: Space.x8),
            Expanded(
              child: UploadProgressRow(
                label: label,
                fraction: attachment.fraction,
                error: attachment.draftVerificationPending
                    ? l10n.composerDraftAttachmentUnconfirmed
                    : attachment.error,
                onRetry:
                    attachment.draftVerificationPending ||
                        attachment.error != null
                    ? onRetry
                    : null,
                onCancel: attachment.draftVerificationPending ? null : onRemove,
              ),
            ),
          ],
        ),
        Padding(
          padding: EdgeInsetsDirectional.only(
            start: dragHandle == null ? 52 : 52 + kTapTarget,
            top: Space.x4,
          ),
          child: Wrap(
            spacing: Space.x4,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              if (attachment.draftVerificationPending)
                TextButton(
                  key: Key('composer-remove-unverified-$position'),
                  onPressed: onRemove,
                  child: Text(l10n.actionRemove),
                ),
              if (attachment.isDone)
                TextButton.icon(
                  onPressed: onAltText,
                  icon: Icon(
                    attachment.altText.isEmpty
                        ? Icons.add_comment_outlined
                        : Icons.check,
                    size: 14,
                  ),
                  label: Text(
                    attachment.altText.isEmpty
                        ? l10n.composerAddAltText
                        : l10n.composerAltTextAdded,
                    style: const TextStyle(fontSize: 12),
                  ),
                  style: TextButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    minimumSize: const Size(0, 32),
                    foregroundColor: attachment.altText.isEmpty
                        ? colors.warning
                        : colors.success,
                  ),
                ),
              if (dragHandle != null) ...[
                IconButton(
                  key: Key('composer-move-earlier-$position'),
                  onPressed: onMoveEarlier,
                  icon: const Icon(Icons.arrow_upward, size: 18),
                  tooltip: l10n.composerAttachmentMoveEarlier,
                ),
                IconButton(
                  key: Key('composer-move-later-$position'),
                  onPressed: onMoveLater,
                  icon: const Icon(Icons.arrow_downward, size: 18),
                  tooltip: l10n.composerAttachmentMoveLater,
                ),
              ],
            ],
          ),
        ),
      ],
    );
  }
}

/// Suggestions for the `@name` or `#tag` under the cursor, directly beneath the text.
///
/// A list inside the scroll view rather than an overlay: an overlay has to be positioned against the
/// caret, which moves with the keyboard and the text, and gets clipped by the app bar at exactly the
/// moment it is needed. A list the keyboard pushes along with the field is always where the eye is.
class _SuggestionList extends StatelessWidget {
  const _SuggestionList({
    required this.kind,
    required this.results,
    required this.onSelected,
  });

  final ComposeTokenKind kind;
  final List<SearchResult> results;
  final ValueChanged<SearchResult> onSelected;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final mention = kind == ComposeTokenKind.mention;
    return Semantics(
      container: true,
      label: mention
          ? l10n.composerMentionSuggestions
          : l10n.composerHashtagSuggestions,
      child: Padding(
        key: const Key('composer-suggestions'),
        padding: const EdgeInsetsDirectional.only(bottom: Space.x8),
        // A Material rather than a decorated box, so the tiles' ink splashes are visible on it.
        child: Material(
          color: colors.surfaceRaised,
          clipBehavior: Clip.antiAlias,
          shape: RoundedRectangleBorder(
            side: BorderSide(color: colors.border),
            borderRadius: BorderRadius.circular(Radii.lg),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              for (final result in results)
                if (!mention || (result.handle?.isNotEmpty ?? false))
                  ListTile(
                    dense: true,
                    minTileHeight: 48,
                    leading: mention
                        ? Avatar(label: result.title, seed: result.id, size: 32)
                        : Icon(Icons.tag, color: colors.textMuted),
                    title: Text(
                      mention
                          ? result.title
                          : '#${result.title.replaceFirst(RegExp(r'^#'), '')}',
                      overflow: TextOverflow.ellipsis,
                    ),
                    subtitle: mention
                        ? Text('@${result.handle}')
                        : (result.subtitle == null
                              ? null
                              : Text(result.subtitle!)),
                    onTap: () => onSelected(result),
                  ),
            ],
          ),
        ),
      ),
    );
  }
}
