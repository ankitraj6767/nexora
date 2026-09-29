import '../theme/brand.dart';

/// Server-published operational configuration — the API's answer to `GET /meta/config`.
///
/// Fetched at startup rather than hardcoded, because every one of these is a product setting the
/// operator may change without shipping an app (brief §55). Hardcoding `postBodyMaxChars` produces a
/// composer that either refuses text the server would accept or accepts text the server rejects, and the
/// second is worse: the user finds out after writing it.
///
/// The defaults below exist only so the app is usable before the first successful fetch and after a
/// failed one. They are deliberately conservative — a limit lower than the server's causes a needless
/// refusal, whereas a limit higher than the server's causes a lost draft.
class AppConfig {
  const AppConfig({
    required this.productName,
    required this.postBodyMaxChars,
    required this.commentBodyMaxChars,
    required this.messageBodyMaxChars,
    required this.bioMaxChars,
    required this.displayNameMaxChars,
    required this.altTextMaxChars,
    required this.mediaPerPostMax,
    required this.pollOptionsMax,
    required this.maxImageBytes,
    required this.maxVideoBytes,
    required this.maxVideoSeconds,
    required this.allowedImageTypes,
    required this.allowedVideoTypes,
    required this.storyDurationSeconds,
    required this.commentMaxDepth,
    required this.postEditWindowSeconds,
    required this.commentEditWindowSeconds,
    required this.messageDeleteWindowSeconds,
    required this.pageSizeDefault,
    required this.pageSizeMax,
    required this.supportedLocales,
    required this.capabilities,
    this.allowedAudioTypes = const [],
    this.maxAudioBytes = 0,
    this.maxAudioSeconds = 0,
    this.gifProvider,
    this.translationProvider,
  });

  final String productName;
  final int postBodyMaxChars;
  final int commentBodyMaxChars;
  final int messageBodyMaxChars;
  final int bioMaxChars;
  final int displayNameMaxChars;
  final int altTextMaxChars;
  final int mediaPerPostMax;
  final int pollOptionsMax;
  final int maxImageBytes;
  final int maxVideoBytes;
  final int maxVideoSeconds;
  final List<String> allowedImageTypes;

  /// Empty when the deployment cannot accept video at all.
  ///
  /// This is the honest signal for a capability the server currently refuses: the media service answers
  /// `501` for a video ticket because there is no transcoder. The client reads this list rather than
  /// offering a "record a reel" button that always fails — brief §69, no affordance that cannot work.
  final List<String> allowedVideoTypes;
  final int storyDurationSeconds;
  final int commentMaxDepth;
  final int postEditWindowSeconds;
  final int commentEditWindowSeconds;
  final int messageDeleteWindowSeconds;
  final int pageSizeDefault;
  final int pageSizeMax;
  final List<String> supportedLocales;

  /// Named capability flags the server derives from its own configuration, e.g. `videoUpload`.
  final Map<String, bool> capabilities;

  /// Voice-note types a message may carry (`attachments.allowedAudioTypes`). Empty on a server that predates
  /// them, which hides the record control rather than offering one that would be refused.
  final List<String> allowedAudioTypes;
  final int maxAudioBytes;
  final int maxAudioSeconds;

  /// The recorder writes AAC in an MP4 container, which the pipeline accepts as `audio/mp4`.
  static const voiceNoteContentType = 'audio/mp4';

  bool get voiceNotesAvailable => allowedAudioTypes.contains(voiceNoteContentType);

  /// Whether this deployment can accept a video upload at all.
  ///
  /// Both halves: the server's `videoUpload` capability (a transcoder is running) and a non-empty type
  /// list. Accepting the bytes without a transcoder would leave the video processing for ever.
  bool get videoUploadAvailable => capability('videoUpload') && allowedVideoTypes.isNotEmpty;

  /// Whether passkey / security-key ceremonies can run on this server (`capabilities.webauthn`): true exactly
  /// when it has a relying-party id and an origin. The same derivation `GET /auth/mfa` reports as
  /// `webauthnAvailable`. False on a server that predates the flag, which hides enrolment rather than
  /// offering a ceremony that would be refused.
  bool get webauthnAvailable => capability('webauthn');

  /// Whether the server offers passwordless "Sign in with a passkey" (`capabilities.passkeySignIn`:
  /// `POST /auth/webauthn/login`). False on a server that only knows passkeys as a second factor.
  bool get passkeySignInAvailable => capability('passkeySignIn');

  /// `tenor` or `giphy` when GIF search is configured (`gifProvider`), for the attribution the provider
  /// requires; null otherwise.
  final String? gifProvider;

  /// Whether the GIF picker can search a provider (`capabilities.gifSearch`): `nexora.gif.provider` is set with
  /// its key. False means the picker offers a GIF file from the gallery only — never a search box that can only
  /// come back empty.
  bool get gifSearchAvailable => capability('gifSearch');

  /// `libretranslate`, `deepl` or `google` when machine translation is configured (`translationProvider`), for
  /// the "Translated by" label; null otherwise.
  final String? translationProvider;

  /// Whether "See translation" works here (`capabilities.translation`: `nexora.translation.provider` has what it
  /// needs). False means no translation control is shown anywhere — never one that could only fail.
  bool get translationAvailable => capability('translation');

  bool capability(String key) => capabilities[key] ?? false;

  static const AppConfig fallback = AppConfig(
    productName: Brand.name,
    postBodyMaxChars: 5000,
    commentBodyMaxChars: 2000,
    messageBodyMaxChars: 4000,
    bioMaxChars: 300,
    displayNameMaxChars: 50,
    altTextMaxChars: 1000,
    mediaPerPostMax: 10,
    pollOptionsMax: 4,
    maxImageBytes: 10 * 1024 * 1024,
    maxVideoBytes: 0,
    maxVideoSeconds: 0,
    allowedImageTypes: ['image/jpeg', 'image/png', 'image/webp'],
    // Empty rather than a guess: claiming video is allowed when the server refuses it produces an
    // upload that fails after the user has waited for it.
    allowedVideoTypes: [],
    storyDurationSeconds: 86400,
    commentMaxDepth: 3,
    postEditWindowSeconds: 900,
    commentEditWindowSeconds: 300,
    messageDeleteWindowSeconds: 3600,
    pageSizeDefault: 20,
    pageSizeMax: 100,
    supportedLocales: ['en', 'hi'],
    capabilities: {},
  );

  factory AppConfig.fromJson(Map<String, dynamic> json) {
    List<String> strings(String key) => (json[key] as List<dynamic>? ?? const [])
        .whereType<String>()
        .toList(growable: false);
    int number(String key, int fallbackValue) =>
        (json[key] as num?)?.toInt() ?? fallbackValue;

    final attachments = json['attachments'] is Map<String, dynamic>
        ? json['attachments'] as Map<String, dynamic>
        : const <String, dynamic>{};

    final capabilities = <String, bool>{};
    final rawCapabilities = json['capabilities'];
    if (rawCapabilities is Map<String, dynamic>) {
      rawCapabilities.forEach((key, value) {
        if (value is bool) capabilities[key] = value;
      });
    }

    return AppConfig(
      productName: json['productName'] as String? ?? fallback.productName,
      postBodyMaxChars: number('postBodyMaxChars', fallback.postBodyMaxChars),
      commentBodyMaxChars: number('commentBodyMaxChars', fallback.commentBodyMaxChars),
      messageBodyMaxChars: number('messageBodyMaxChars', fallback.messageBodyMaxChars),
      bioMaxChars: number('bioMaxChars', fallback.bioMaxChars),
      displayNameMaxChars: number('displayNameMaxChars', fallback.displayNameMaxChars),
      altTextMaxChars: number('altTextMaxChars', fallback.altTextMaxChars),
      mediaPerPostMax: number('mediaPerPostMax', fallback.mediaPerPostMax),
      pollOptionsMax: number('pollOptionsMax', fallback.pollOptionsMax),
      maxImageBytes: number('maxImageBytes', fallback.maxImageBytes),
      maxVideoBytes: number('maxVideoBytes', fallback.maxVideoBytes),
      maxVideoSeconds: number('maxVideoSeconds', fallback.maxVideoSeconds),
      allowedImageTypes: strings('allowedImageTypes').isEmpty
          ? fallback.allowedImageTypes
          : strings('allowedImageTypes'),
      allowedVideoTypes: strings('allowedVideoTypes'),
      storyDurationSeconds: number('storyDurationSeconds', fallback.storyDurationSeconds),
      commentMaxDepth: number('commentMaxDepth', fallback.commentMaxDepth),
      postEditWindowSeconds: number('postEditWindowSeconds', fallback.postEditWindowSeconds),
      commentEditWindowSeconds:
          number('commentEditWindowSeconds', fallback.commentEditWindowSeconds),
      messageDeleteWindowSeconds:
          number('messageDeleteWindowSeconds', fallback.messageDeleteWindowSeconds),
      pageSizeDefault: number('pageSizeDefault', fallback.pageSizeDefault),
      pageSizeMax: number('pageSizeMax', fallback.pageSizeMax),
      supportedLocales: strings('supportedLocales').isEmpty
          ? fallback.supportedLocales
          : strings('supportedLocales'),
      capabilities: capabilities,
      allowedAudioTypes: (attachments['allowedAudioTypes'] as List<dynamic>? ?? const [])
          .whereType<String>()
          .map((type) => type.toLowerCase())
          .toList(growable: false),
      maxAudioBytes: (attachments['maxAudioBytes'] as num?)?.toInt() ?? 0,
      maxAudioSeconds: (attachments['maxAudioSeconds'] as num?)?.toInt() ?? 0,
      gifProvider: json['gifProvider'] as String?,
      translationProvider: json['translationProvider'] as String?,
    );
  }
}

/// The audience values a post may carry. Six, matching the server's `Audience` enum.
///
/// `CUSTOM` carries a per-post member list (`customAudienceUserIds`), which the composer's member picker
/// fills. Surfaces without such a picker (onboarding's default, story audiences) list their values explicitly
/// rather than iterating [values], so they never offer an option they cannot complete.
enum Audience {
  public('PUBLIC', 'Public', 'Anyone on ${Brand.name}'),
  followers('FOLLOWERS', 'Followers', 'People who follow you'),
  friends('FRIENDS', 'Friends', 'Your friends only'),
  closeFriends('CLOSE_FRIENDS', 'Close friends', 'Your close friends list'),
  private('PRIVATE', 'Only me', 'Nobody else can see this'),
  custom('CUSTOM', 'Custom', 'Specific people you choose');

  const Audience(this.wire, this.label, this.description);

  final String wire;
  final String label;
  final String description;

  static Audience fromWire(String? wire) => Audience.values.firstWhere(
        (value) => value.wire == wire,
        orElse: () => Audience.public,
      );
}

/// Who may reply to a post.
enum ReplySettings {
  everyone('EVERYONE', 'Everyone'),
  followers('FOLLOWERS', 'People who follow you'),
  friends('FRIENDS', 'Your friends'),
  mentioned('MENTIONED', 'Only people you mention'),
  nobody('NOBODY', 'Nobody');

  const ReplySettings(this.wire, this.label);

  final String wire;
  final String label;
}
