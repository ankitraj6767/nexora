import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/models/app_config.dart';
import 'package:nexora_mobile/src/models/comment.dart';
import 'package:nexora_mobile/src/models/community.dart';
import 'package:nexora_mobile/src/models/conversation.dart';
import 'package:nexora_mobile/src/models/cursor_page.dart';
import 'package:nexora_mobile/src/models/event.dart';
import 'package:nexora_mobile/src/models/media.dart';
import 'package:nexora_mobile/src/models/message.dart';
import 'package:nexora_mobile/src/models/post.dart';
import 'package:nexora_mobile/src/models/profile.dart';
import 'package:nexora_mobile/src/models/settings.dart';
import 'package:nexora_mobile/src/models/user_summary.dart';

/// Parsing tests.
///
/// These matter more than they look. Every one of these models is decoded from a server response the client
/// does not control, and the failure mode of a wrong assumption is not an exception — it is a screen that
/// renders a plausible lie. So the assertions here are mostly about **absence**: a hidden count is not zero,
/// an unresolved mention is not a link, a withheld link is not present.
void main() {
  group('CursorPage', () {
    test('a null cursor is the only end-of-list signal', () {
      final page = CursorPage.fromJson<int>(
        {'items': [], 'nextCursor': 'abc'},
        (_) => 0,
      );
      // A page can be empty and still have more behind it: the privacy gate trims candidates during
      // hydration. Treating a short or empty page as the end is the bug this pins.
      expect(page.isEmpty, isTrue);
      expect(page.hasMore, isTrue);

      final last = CursorPage.fromJson<int>({'items': [], 'nextCursor': null}, (_) => 0);
      expect(last.hasMore, isFalse);
    });

    test('an empty-string cursor counts as absent', () {
      final page = CursorPage.fromJson<int>({'items': [], 'nextCursor': ''}, (_) => 0);
      expect(page.hasMore, isFalse);
    });

    test('merge keeps the newer cursor', () {
      final first = CursorPage<int>(items: const [1, 2], nextCursor: 'a');
      final second = CursorPage<int>(items: const [3], nextCursor: null);
      final merged = first.merge(second);
      expect(merged.items, [1, 2, 3]);
      expect(merged.hasMore, isFalse);
    });
  });

  group('Post', () {
    test('parses entities and keeps unresolved ones inert', () {
      final post = Post.fromJson({
        'id': 'p1',
        'authorId': 'u1',
        'body': 'hello @ghost and #dart',
        'entities': [
          {'kind': 'MENTION', 'start': 6, 'end': 12, 'resolved': false},
          {'kind': 'HASHTAG', 'start': 17, 'end': 22, 'resolved': true, 'hashtag': 'dart'},
        ],
      });

      expect(post.entities.length, 2);
      // An unresolved mention means the server would not confirm the account to this viewer. It must stay
      // plain text — linking it would leak the existence of an account that is hidden from the reader.
      expect(post.entities.first.resolved, isFalse);
      expect(post.entities.last.hashtag, 'dart');
    });

    test('defaults canReply to false rather than true', () {
      final post = Post.fromJson({'id': 'p1'});
      // Failing closed: a missing field must not grant a comment box the server would refuse.
      expect(post.canReply, isFalse);
    });

    test('reports pending media so the card can say so', () {
      final post = Post.fromJson({
        'id': 'p1',
        'media': [
          {'id': 'm1', 'kind': 'IMAGE', 'status': 'PROCESSING'},
        ],
      });
      expect(post.hasPendingMedia, isTrue);
      expect(post.media.single.isReady, isFalse);
    });

    test('parses a nested quoted post', () {
      final post = Post.fromJson({
        'id': 'p2',
        'kind': 'QUOTE',
        'originalPost': {'id': 'p1', 'body': 'original'},
      });
      expect(post.isRepost, isTrue);
      expect(post.originalPost?.body, 'original');
    });

    test('parses a link preview, falling back to the host for the site', () {
      final post = Post.fromJson({
        'id': 'p1',
        'linkPreview': {
          'url': 'https://example.org/article',
          'title': 'An article',
          'description': null,
          'imageUrl': 'https://example.org/og.png',
          'siteName': null,
        },
      });
      final preview = post.linkPreview!;
      expect(preview.url, 'https://example.org/article');
      expect(preview.title, 'An article');
      expect(preview.description, isNull);
      expect(preview.imageUrl, 'https://example.org/og.png');
      expect(preview.displaySite, 'example.org');
      // Survives the offline cache.
      expect(Post.fromJson(post.toCacheJson()).linkPreview?.url, preview.url);
    });

    test('a missing or url-less link preview is null, and a plain-http image is dropped', () {
      expect(Post.fromJson({'id': 'p1'}).linkPreview, isNull);
      expect(Post.fromJson({'id': 'p1', 'linkPreview': {'title': 'No url'}}).linkPreview, isNull);
      final preview = Post.fromJson({
        'id': 'p1',
        'linkPreview': {'url': 'https://a.example', 'imageUrl': 'http://a.example/i.png', 'siteName': 'A'},
      }).linkPreview!;
      expect(preview.imageUrl, isNull);
      expect(preview.displaySite, 'A');
    });

    test('a hashtag summary keeps an absent following as null', () {
      final anonymous = HashtagSummary.fromJson({'tag': 'dart', 'postCount': 12}, fallbackTag: 'x');
      expect(anonymous.following, isNull);
      expect(anonymous.postCount, 12);
      final followed = HashtagSummary.fromJson({'following': true}, fallbackTag: 'dart');
      expect(followed.tag, 'dart');
      expect(followed.following, isTrue);
      expect(followed.postCount, 0);
    });
  });

  group('MediaAsset', () {
    test('picks the smallest rendition at or above the target width', () {
      final asset = MediaAsset.fromJson({
        'id': 'm1',
        'kind': 'IMAGE',
        'status': 'READY',
        'width': 2000,
        'height': 1000,
        'renditions': [
          {'variant': 'THUMBNAIL', 'url': 't', 'width': 96},
          {'variant': 'MEDIUM', 'url': 'm', 'width': 800},
          {'variant': 'LARGE', 'url': 'l', 'width': 1600},
        ],
      });

      expect(asset.renditionFor(targetWidth: 400)?.variant, 'MEDIUM');
      expect(asset.renditionFor(targetWidth: 1000)?.variant, 'LARGE');
      // Over-sized request falls back to the largest available rather than returning nothing.
      expect(asset.renditionFor(targetWidth: 5000)?.variant, 'LARGE');
      expect(asset.aspectRatio, 2.0);
    });

    test('a video plays its HLS master and shows its poster, never a playlist as a picture', () {
      final asset = MediaAsset.fromJson({
        'id': 'v1',
        'kind': 'VIDEO',
        'status': 'READY',
        'width': 1280,
        'height': 720,
        'renditions': [
          {'variant': 'POSTER', 'url': 'poster.jpg', 'width': 1280, 'height': 720, 'contentType': 'image/jpeg'},
          {
            'variant': 'HLS_360',
            'url': 'rung360.m3u8',
            'width': 640,
            'height': 360,
            'contentType': 'application/vnd.apple.mpegurl',
            'bitrateKbps': 800,
          },
          {
            'variant': 'HLS_720',
            'url': 'rung720.m3u8',
            'width': 1280,
            'height': 720,
            'contentType': 'application/vnd.apple.mpegurl',
          },
          {
            'variant': 'HLS',
            'url': 'master.m3u8',
            'width': 1280,
            'height': 720,
            'contentType': 'application/vnd.apple.mpegurl',
          },
        ],
      });

      expect(asset.playbackUrl, 'master.m3u8');
      expect(asset.poster?.url, 'poster.jpg');
      expect(asset.thumbnail?.url, 'poster.jpg');
      expect(asset.renditionFor(targetWidth: 1080)?.url, 'poster.jpg');
      expect(asset.renditions[1].bitrateKbps, 800);
    });

    test('a video still processing has nothing to play', () {
      final asset = MediaAsset.fromJson({
        'id': 'v2',
        'kind': 'VIDEO',
        'status': 'PROCESSING',
        'renditions': <Object>[],
      });
      expect(asset.playbackUrl, isNull);
      expect(asset.renditionFor(targetWidth: 400), isNull);
    });

    test('aspect ratio degrades to 1 when the server reported no dimensions', () {
      final asset = MediaAsset.fromJson({'id': 'm', 'kind': 'IMAGE', 'status': 'READY'});
      // Used to reserve layout space, so it must never be zero or NaN — that would collapse the row.
      expect(asset.aspectRatio, 1.0);
    });
  });

  group('Profile', () {
    test('a hidden count is null, not zero', () {
      final profile = Profile.fromJson({
        'userId': 'u1',
        'handle': 'a',
        'verified': false,
        'canMessage': false,
        'isSelf': false,
      });
      // "0 followers" is a claim the server never made. The UI renders "—" for null.
      expect(profile.followerCount, isNull);
      expect(profile.friendCount, isNull);
    });

    test('round-trips through toJson for the offline cache', () {
      final original = Profile.fromJson({
        'userId': 'u1',
        'handle': 'ankit',
        'displayName': 'Ankit',
        'bio': 'hello',
        'workplace': 'Nexora',
        'followerCount': 12,
        'verified': true,
        'canMessage': true,
        'isSelf': true,
        'joinedAt': '2026-01-01T00:00:00Z',
      });

      final restored = Profile.fromJson(original.toJson());

      expect(restored.userId, original.userId);
      expect(restored.handle, original.handle);
      expect(restored.bio, original.bio);
      expect(restored.workplace, original.workplace);
      expect(restored.followerCount, 12);
      expect(restored.verified, isTrue);
      expect(restored.joinedAt, original.joinedAt);
    });

    test('canSchedulePosts is read on the own profile and absent elsewhere', () {
      final own = Profile.fromJson({'userId': 'u1', 'isSelf': true, 'canSchedulePosts': false});
      expect(own.canSchedulePosts, isFalse);
      expect(Profile.fromJson(own.toJson()).canSchedulePosts, isFalse);
      // Absent on somebody else's profile, and on an older server: unknown, not false.
      expect(Profile.fromJson({'userId': 'u2', 'isSelf': false}).canSchedulePosts, isNull);
    });
  });

  group('GraphMember', () {
    test('its cursor is the row\'s since and userId', () {
      final member = GraphMember.fromJson(
          {'userId': 'u9', 'handle': 'nine', 'displayName': null, 'since': '2026-02-01T10:00:00Z'});
      expect(member.person.handle, 'nine');
      expect(member.cursor!.toQuery(), {'before': '2026-02-01T10:00:00.000Z', 'beforeId': 'u9'});
      // A friends row carries only the id and the time.
      expect(GraphMember.fromJson({'userId': 'u1', 'since': '2026-02-01T10:00:00Z'}).person.title, 'Someone');
      expect(GraphMember.fromJson({'userId': 'u1'}).cursor, isNull);
    });
  });

  group('UserSummary', () {
    test('indexes by id, because withheld ids are absent from the response', () {
      final index = UserSummary.indexById([
        {'userId': 'a', 'displayName': 'Aay', 'verified': false},
        {'userId': 'c', 'handle': 'cee', 'verified': true},
      ]);

      // The caller asked for a, b and c; b is not visible to them. A positional match would label c as b.
      expect(index.keys, ['a', 'c']);
      expect(index['b'], isNull);
      expect(index['c']!.title, '@cee');
    });

    test('falls back through display name, handle, then a neutral stub', () {
      expect(UserSummary.fromJson({'userId': 'x'}).title, 'Someone');
      expect(UserSummary.fromJson({'userId': 'x', 'handle': 'h'}).title, '@h');
      expect(
        UserSummary.fromJson({'userId': 'x', 'handle': 'h', 'displayName': 'D'}).title,
        'D',
      );
    });
  });

  group('Comment', () {
    test('parses nested replies as a tree', () {
      final comment = Comment.fromJson({
        'id': 'c1',
        'depth': 0,
        'replies': [
          {'id': 'c2', 'depth': 1, 'replies': [{'id': 'c3', 'depth': 2}]},
        ],
      });

      expect(comment.replies.single.id, 'c2');
      expect(comment.replies.single.replies.single.id, 'c3');
      expect(comment.replies.single.replies.single.depth, 2);
    });

    test('a held comment is labelled rather than dropped', () {
      final comment = Comment.fromJson({'id': 'c', 'pendingReview': true, 'state': 'HELD'});
      // Its author must see it and see that it is not public, or they will write it again.
      expect(comment.pendingReview, isTrue);
      expect(comment.state, 'HELD');
    });
  });

  group('Message', () {
    test('an optimistic bubble is marked local and never mistaken for a server id', () {
      final message = Message.optimistic(
        clientId: 'k1',
        conversationId: 'c1',
        senderId: 'u1',
        body: 'hi',
      );
      expect(message.isOptimistic, isTrue);
      expect(message.status, MessageStatus.sending);
      // Prefixed so it cannot be sent anywhere expecting a real id.
      expect(message.id.startsWith('local:'), isTrue);
    });

    test('resolves read state from readBy, ignoring the viewer', () {
      final message = Message.fromJson({
        'id': 'm1',
        'senderId': 'me',
        'readBy': ['me'],
      });
      // The sender reading their own message is not a read receipt.
      expect(message.resolvedStatus(viewerId: 'me'), MessageStatus.sent);

      final read = Message.fromJson({
        'id': 'm2',
        'senderId': 'me',
        'readBy': ['me', 'them'],
      });
      expect(read.resolvedStatus(viewerId: 'me'), MessageStatus.read);
    });

    test('an unsent message carries no body', () {
      final message = Message.fromJson({'id': 'm', 'deletedForEveryone': true, 'body': ''});
      expect(message.deletedForEveryone, isTrue);
      expect(message.body, isEmpty);
    });
  });

  group('Conversation', () {
    test('a direct conversation label excludes the viewer', () {
      final conversation = Conversation.fromJson({
        'id': 'c1',
        'type': 'DIRECT',
        'participants': [
          {'userId': 'me', 'displayName': 'Me'},
          {'userId': 'them', 'displayName': 'Priya'},
        ],
      });
      // Otherwise every row in the inbox reads "Me, Priya".
      expect(conversation.displayTitle(viewerId: 'me'), 'Priya');
      expect(conversation.counterpart(viewerId: 'me')?.userId, 'them');
    });

    test('a capped unread count renders as 99+', () {
      final capped = Conversation.fromJson({'id': 'c', 'unreadCount': 100, 'unreadCapped': true});
      expect(capped.unreadLabel, '99+');

      final exact = Conversation.fromJson({'id': 'c', 'unreadCount': 7});
      expect(exact.unreadLabel, '7');
    });
  });

  group('Community', () {
    test('readability comes from the server, not from the visibility value', () {
      final restricted = Community.fromJson({
        'id': 'c1',
        'visibility': 'RESTRICTED',
        'canRead': false,
      });
      expect(restricted.canRead, isFalse);
      expect(restricted.isMember, isFalse);

      final member = Community.fromJson({
        'id': 'c1',
        'visibility': 'RESTRICTED',
        'canRead': true,
        'viewerRole': 'MEMBER',
      });
      expect(member.canRead, isTrue);
      expect(member.canModerate, isFalse);
    });

    test('the role ladder is strict', () {
      Community withRole(String? role) =>
          Community.fromJson({'id': 'c', 'viewerRole': role});

      expect(withRole('OWNER').canAdminister, isTrue);
      expect(withRole('ADMIN').canAdminister, isTrue);
      expect(withRole('MODERATOR').canAdminister, isFalse);
      expect(withRole('MODERATOR').canModerate, isTrue);
      expect(withRole('MEMBER').canModerate, isFalse);
      expect(withRole(null).canModerate, isFalse);
    });

    test('a non-public community always needs approval to join', () {
      expect(
        Community.fromJson({'id': 'c', 'visibility': 'PRIVATE'}).joinNeedsApproval,
        isTrue,
      );
      expect(
        Community.fromJson({'id': 'c', 'visibility': 'PUBLIC'}).joinNeedsApproval,
        isFalse,
      );
    });
  });

  group('Event', () {
    test('a withheld joining link is absent, not empty', () {
      final gated = Event.fromJson({
        'id': 'e1',
        'startsAt': '2026-09-01T18:00:00Z',
        'online': true,
        'viewerRsvp': 'INTERESTED',
      });
      // The server withholds the URL from anybody who has not answered GOING. The UI must render from
      // this, never from state it flipped itself.
      expect(gated.hasJoinLink, isFalse);

      final granted = Event.fromJson({
        'id': 'e1',
        'startsAt': '2026-09-01T18:00:00Z',
        'online': true,
        'viewerRsvp': 'GOING',
        'onlineUrl': 'https://meet.example/abc',
      });
      expect(granted.hasJoinLink, isTrue);
      expect(granted.isGoing, isTrue);
    });
  });

  group('AppConfig', () {
    test('video needs both a listed type and the videoUpload capability', () {
      expect(AppConfig.fallback.videoUploadAvailable, isFalse);

      // Types without a transcoder: the upload would sit in PROCESSING for ever.
      final typesOnly = AppConfig.fromJson({'allowedVideoTypes': ['video/mp4']});
      expect(typesOnly.videoUploadAvailable, isFalse);

      final withVideo = AppConfig.fromJson({
        'allowedVideoTypes': ['video/mp4'],
        'capabilities': {'videoUpload': true},
      });
      expect(withVideo.videoUploadAvailable, isTrue);
    });

    test('webauthn is read from capabilities and off when absent', () {
      expect(AppConfig.fallback.webauthnAvailable, isFalse);
      expect(AppConfig.fromJson({'capabilities': {'webauthn': true}}).webauthnAvailable, isTrue);
      expect(AppConfig.fromJson({'capabilities': {'webauthn': false}}).webauthnAvailable, isFalse);
      expect(AppConfig.fromJson({'capabilities': {'videoUpload': true}}).webauthnAvailable, isFalse);
    });

    test('falls back conservatively for missing limits', () {
      final config = AppConfig.fromJson(const {});
      // A limit higher than the server's loses a draft; the fallbacks must not be optimistic.
      expect(config.postBodyMaxChars, AppConfig.fallback.postBodyMaxChars);
      expect(config.allowedImageTypes, isNotEmpty);
      expect(config.allowedVideoTypes, isEmpty);
    });

    test('audience values map to the server enum', () {
      expect(Audience.fromWire('CLOSE_FRIENDS'), Audience.closeFriends);
      // An unknown value degrades to the safest *renderable* option rather than throwing mid-build.
      expect(Audience.fromWire('SOMETHING_NEW'), Audience.public);
    });
  });

  group('NotificationPreferences', () {
    test('channels default to unavailable', () {
      final preferences = NotificationPreferences.fromJson(const {});
      // Showing a push toggle in a deployment with no push provider is a control somebody would rely on
      // for a security alert.
      expect(preferences.pushAvailable, isFalse);
      expect(preferences.emailAvailable, isFalse);
    });
  });

  group('PrivacySetting', () {
    test('distinguishes an explicit choice from a default', () {
      final explicit = PrivacySetting.fromJson({
        'key': 'privacy.profile.visibility',
        'value': 'FRIENDS',
        'defaultValue': 'EVERYONE',
        'kind': 'AUDIENCE',
        'explicit': true,
      });
      expect(explicit.isDefault, isFalse);

      final implicit = PrivacySetting.fromJson({
        'key': 'privacy.profile.visibility',
        'value': 'EVERYONE',
        'defaultValue': 'EVERYONE',
        'kind': 'AUDIENCE',
      });
      // A default may change with policy; an explicit choice may not. They look identical if only `value`
      // is rendered.
      expect(implicit.isDefault, isTrue);
    });

    test('an unknown kind yields no options, so it renders read-only', () {
      final setting = PrivacySetting.fromJson({
        'key': 'privacy.new.thing',
        'value': 'X',
        'kind': 'SOMETHING_NEW',
      });
      expect(setting.options, isEmpty);
    });
  });

  group('AccountStatus', () {
    test('reports a specific capability restriction', () {
      final status = AccountStatus.fromJson({
        'inGoodStanding': false,
        'activeStrikes': 1,
        'activeStrikeWeight': 1,
        'notices': <Object>[],
        'restrictions': [
          {'capability': 'COMMENT_CREATE'},
        ],
      });
      expect(status.restricts('COMMENT_CREATE'), isTrue);
      expect(status.restricts('POST_CREATE'), isFalse);
    });

    test('absence is unavailable, not good standing', () {
      expect(() => AccountStatus.fromJson(const {}), throwsFormatException);
    });
  });
}
