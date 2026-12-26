package com.nexora.moderation.domain;

import com.nexora.comments.api.CommentCaseSnapshots;
import com.nexora.communities.api.CommunityAccess;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.media.api.MediaCaseSnapshots;
import com.nexora.media.api.MediaView;
import com.nexora.pages.api.PageAccess;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import com.nexora.posts.api.PostCaseSnapshots;
import com.nexora.shortvideo.api.ShortVideoAccess;
import com.nexora.stories.api.StoryCaseSnapshots;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** The staff lookup's new types, context and media gating. */
@DisplayName("staff target resolver")
class StaffTargetResolverTest {

    private static final Instant NOW = Instant.parse("2026-09-18T14:00:00Z");

    private final PostCaseSnapshots posts = Mockito.mock(PostCaseSnapshots.class);
    private final CommentCaseSnapshots comments = Mockito.mock(CommentCaseSnapshots.class);
    private final ShortVideoAccess shortVideos = Mockito.mock(ShortVideoAccess.class);
    private final MediaCaseSnapshots mediaSnapshots = Mockito.mock(MediaCaseSnapshots.class);
    private final MediaAccess media = Mockito.mock(MediaAccess.class);

    private final StaffTargetResolver resolver = new StaffTargetResolver(posts, comments,
            Mockito.mock(StoryCaseSnapshots.class), Mockito.mock(PageAccess.class),
            Mockito.mock(CommunityAccess.class), Mockito.mock(AccountDirectory.class), shortVideos, mediaSnapshots,
            media);

    @Test
    @DisplayName("the lookup accepts short videos and media; a staff-raised case does not; messages never")
    void types() {
        assertThat(StaffTargetResolver.normaliseLookupType("short_video")).isEqualTo("SHORT_VIDEO");
        assertThat(StaffTargetResolver.normaliseLookupType("media")).isEqualTo("MEDIA");
        assertThatThrownBy(() -> StaffTargetResolver.normaliseType("MEDIA"))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
        for (String message : new String[] {"MESSAGE", "conversation"}) {
            assertThatThrownBy(() -> StaffTargetResolver.normaliseLookupType(message))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.FORBIDDEN));
        }
    }

    @Test
    @DisplayName("a media asset needs media:asset:read:case on top of the route permission")
    void mediaNeedsMediaRead() {
        assertThatThrownBy(() -> StaffTargetResolver.requireTypePermission(
                principal(Set.of(Permission.POSTS_POST_READ_CASE)), "MEDIA"))
                .isInstanceOf(NexoraException.class);
        StaffTargetResolver.requireTypePermission(
                principal(Set.of(Permission.POSTS_POST_READ_CASE, Permission.MEDIA_ASSET_READ_CASE)), "MEDIA");
    }

    @Test
    @DisplayName("a short video resolves to its companion post")
    void shortVideoResolvesViaCompanionPost() {
        UUID item = Uuid7.generate();
        UUID postId = Uuid7.generate();
        UUID author = Uuid7.generate();
        when(shortVideos.summary(item)).thenReturn(Optional.of(
                new ShortVideoAccess.Summary(item, postId, author, "PUBLIC", 12_000, 40, NOW)));
        when(posts.postSnapshot(postId)).thenReturn(Optional.of(post(postId, author, null, List.of())));

        StaffTargetResolver.Resolved resolved = resolver.resolve("SHORT_VIDEO", item).orElseThrow();

        assertThat(resolved.ownerId()).isEqualTo(author);
        assertThat(resolved.content()).isInstanceOfSatisfying(StaffTargetResolver.ShortVideoFacts.class,
                facts -> assertThat(facts.companionPost().postId()).isEqualTo(postId));
    }

    @Test
    @DisplayName("a reply comes with its post, its parent and its depth, and each is an audited field")
    void commentContext() {
        UUID postId = Uuid7.generate();
        UUID top = Uuid7.generate();
        UUID middle = Uuid7.generate();
        UUID reply = Uuid7.generate();
        when(posts.postSnapshot(postId)).thenReturn(Optional.of(post(postId, Uuid7.generate(), null, List.of())));
        when(comments.commentSnapshot(middle)).thenReturn(Optional.of(comment(middle, postId, top)));
        when(comments.commentSnapshot(top)).thenReturn(Optional.of(comment(top, postId, null)));

        StaffTargetResolver.Details details = resolver.describe(principal(Set.of()),
                new StaffTargetResolver.Resolved("COMMENT", reply, Uuid7.generate(), comment(reply, postId, middle),
                        List.of("body")));

        assertThat(details.context().parentPost().postId()).isEqualTo(postId);
        assertThat(details.context().parentComment().commentId()).isEqualTo(middle);
        assertThat(details.context().threadDepth()).isEqualTo(2);
        assertThat(details.context().threadDepthCapped()).isFalse();
        assertThat(details.fieldsAccessed()).contains("context.parentPost.body", "context.parentComment.body");
    }

    @Test
    @DisplayName("media is rendered only with media:asset:read:case, and otherwise said to be withheld")
    void mediaGate() {
        UUID postId = Uuid7.generate();
        UUID asset = Uuid7.generate();
        StaffTargetResolver.Resolved resolved = new StaffTargetResolver.Resolved("POST", postId, Uuid7.generate(),
                post(postId, Uuid7.generate(), null, List.of(asset)), List.of("body"));

        StaffTargetResolver.Details withheld = resolver.describe(principal(Set.of()), resolved);
        assertThat(withheld.mediaWithheld()).isTrue();
        assertThat(withheld.media()).isEmpty();
        verify(media, never()).renderAll(any());

        MediaView view = new MediaView(asset, "IMAGE", "READY", "image/jpeg", 10, 10, null, null, null, List.of(),
                null);
        when(media.renderAll(List.of(asset))).thenReturn(Map.of(asset, view));
        StaffTargetResolver.Details shown = resolver.describe(
                principal(Set.of(Permission.MEDIA_ASSET_READ_CASE)), resolved);
        assertThat(shown.mediaWithheld()).isFalse();
        assertThat(shown.media()).containsExactly(view);
        assertThat(shown.fieldsAccessed()).contains("media");
    }

    @Test
    void commentGifIsInternalAndRenderedOnlyForExactCasePermissionAndAttachment() throws Exception {
        UUID comment = Uuid7.generate(), owner = Uuid7.generate(), asset = Uuid7.generate();
        var snapshot = new CommentCaseSnapshots.Snapshot(comment, Uuid7.generate(), owner, null,
                "", "PUBLISHED", NOW, null, null, asset);
        var resolved = new StaffTargetResolver.Resolved("COMMENT", comment, owner, snapshot, List.of("body"));
        var json = new com.nexora.platform.PlatformConfiguration().nexoraObjectMapper().writeValueAsString(snapshot);
        assertThat(json).doesNotContain(asset.toString(), "gifMediaId");
        assertThat(resolver.describe(principal(Set.of()), resolved).mediaWithheld()).isTrue();
        verify(media, never()).renderReadyCommentGifs(any());
        verify(media, never()).renderAll(any());

        var expected = new MediaAccess.CommentGifRef(comment,owner,asset);
        var view = new MediaView(asset,"GIF","READY","image/gif",10,10,null,null,null,List.of(),null);
        when(media.renderReadyCommentGifs(List.of(expected))).thenReturn(Map.of(comment,view));
        var shown = resolver.describe(principal(Set.of(Permission.MEDIA_ASSET_READ_CASE)),resolved);
        assertThat(shown.media()).containsExactly(view);
        assertThat(shown.fieldsAccessed()).contains("media");
        verify(media, never()).renderAll(any());

        when(media.renderReadyCommentGifs(List.of(expected))).thenReturn(Map.of());
        assertThat(resolver.describe(principal(Set.of(Permission.MEDIA_ASSET_READ_CASE)),resolved).media()).isEmpty();
    }

    private static PostCaseSnapshots.Snapshot post(UUID id, UUID author, UUID original, List<UUID> media) {
        return new PostCaseSnapshots.Snapshot(id, author, "TEXT", "post body", "PUBLIC", "PUBLISHED", NOW, null,
                null, original, media);
    }

    private static CommentCaseSnapshots.Snapshot comment(UUID id, UUID postId, UUID parent) {
        return new CommentCaseSnapshots.Snapshot(id, postId, Uuid7.generate(), parent, "comment body", "PUBLISHED",
                NOW, null, null);
    }

    private static NexoraPrincipal principal(Set<String> permissions) {
        return new NexoraPrincipal(Uuid7.generate(), Uuid7.generate(), Set.of(Role.MODERATOR), permissions,
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("password", "totp"), null, null, "en", null);
    }
}
