package com.nexora.profiles.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.cache.CacheKey;
import com.nexora.platform.cache.CacheNamespace;
import com.nexora.platform.cache.CachePort;
import com.nexora.platform.cache.InMemoryCache;
import com.nexora.platform.cache.RedisCache;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.profiles.api.ProfileSummary;
import com.nexora.profiles.api.ProfileView;
import com.nexora.profiles.infrastructure.ProfileRepository;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The profile hot cache through {@link ProfileService}: hits and misses on {@code PROFILE} and {@code HANDLE_TO_ID},
 * the privacy gate running on every read regardless, eviction on a profile write, and a Redis outage failing open.
 */
@DisplayName("profiles: viewer-independent profile cache")
class ProfileCacheTest {

    private static final UUID OWNER = Uuid7.generate();
    private static final UUID OTHER = Uuid7.generate();
    private static final Clock CLOCK = Clock.fixed(PropertiesFixture.fixedNow(), ZoneOffset.UTC);

    private final ProfileRepository profiles = Mockito.mock(ProfileRepository.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final SocialGraph socialGraph = Mockito.mock(SocialGraph.class);
    private final InMemoryCache store = new InMemoryCache(new ObjectMapper(), CLOCK);

    private ProfileService service(CachePort port) {
        return new ProfileService(profiles, accounts, privacy, socialGraph,
                Mockito.mock(com.nexora.media.api.MediaAccess.class), CLOCK,
                Mockito.mock(com.nexora.platform.event.DomainEventPublisher.class), new ProfileCache(port));
    }

    @BeforeEach
    void setUp() {
        when(accounts.findByHandle("asha")).thenReturn(Optional.of(account(OWNER, "asha")));
        when(accounts.findById(OWNER)).thenReturn(Optional.of(account(OWNER, "asha")));
        when(accounts.findById(OTHER)).thenReturn(Optional.of(account(OTHER, "priya")));
        when(accounts.changeDisplayName(any(), anyString())).thenReturn(account(OWNER, "asha"));
        when(privacy.canViewProfile(any(), any())).thenReturn(PrivacyDecision.allow());
        when(privacy.relationshipFor(any(), any())).thenReturn(Relationship.ownAccount(OWNER));
        when(privacy.settingsOf(any(UUID.class))).thenAnswer(inv -> PrivacySettings.defaults(inv.getArgument(0), false));
        when(socialGraph.counts(any())).thenReturn(new SocialGraph.Counts(0, 0, 0));
        when(profiles.findById(OWNER)).thenReturn(Optional.of(row(OWNER, "old bio")));
    }

    @Nested
    @DisplayName("GET /users/{handle}")
    class ByHandle {

        @Test
        @DisplayName("the second read is served from the cache, and the privacy gate runs both times")
        void hitAfterMiss() {
            ProfileService service = service(store);

            assertThat(service.byHandle(viewer(OWNER), "asha").bio()).isEqualTo("old bio");
            assertThat(service.byHandle(viewer(OWNER), "Asha ").bio()).isEqualTo("old bio");

            verify(accounts, times(1)).findByHandle(anyString());
            verify(accounts, times(1)).findById(OWNER);
            verify(profiles, times(1)).findById(OWNER);
            verify(privacy, times(2)).canViewProfile(any(), eq(OWNER));
            assertThat(store.get(CacheNamespace.HANDLE_TO_ID, CacheKey.of("asha"), UUID.class)).contains(OWNER);
            assertThat(store.get(CacheNamespace.PROFILE, CacheKey.of(OWNER), ProfileProjection.class)).isPresent();
        }

        @Test
        @DisplayName("a cached projection does not bypass a denial for a different viewer")
        void cachedDoesNotMeanVisible() {
            ProfileService service = service(store);
            service.byHandle(viewer(OWNER), "asha");

            NexoraPrincipal stranger = viewer(OTHER);
            when(privacy.canViewProfile(stranger, OWNER)).thenReturn(PrivacyDecision.denyNotFound(
                    ErrorCode.USER_NOT_FOUND, PrivacyDecision.Rule.BLOCK, "blocked"));

            assertThatThrownBy(() -> service.byHandle(stranger, "asha"))
                    .isInstanceOf(NexoraException.class);
            verify(profiles, times(1)).findById(OWNER);
        }

        @Test
        @DisplayName("a stale handle mapping is detected and redone against identity")
        void staleMapping() {
            // As if the eviction on a handle change had been lost: "asha" still points at OTHER, whose projection
            // now says "priya".
            store.put(CacheNamespace.HANDLE_TO_ID, CacheKey.of("asha"), OTHER);

            ProfileView view = service(store).byHandle(viewer(OWNER), "asha");

            assertThat(view.userId()).isEqualTo(OWNER);
            assertThat(store.get(CacheNamespace.HANDLE_TO_ID, CacheKey.of("asha"), UUID.class)).contains(OWNER);
        }

        @Test
        @DisplayName("an unknown handle is not cached, so it resolves as soon as it is registered")
        void absenceNotCached() {
            when(accounts.findByHandle("newbie")).thenReturn(Optional.empty());
            ProfileService service = service(store);

            assertThatThrownBy(() -> service.byHandle(viewer(OWNER), "newbie"))
                    .isInstanceOf(NexoraException.class);
            assertThat(store.get(CacheNamespace.HANDLE_TO_ID, CacheKey.of("newbie"), UUID.class)).isEmpty();
        }

        @Test
        @DisplayName("a Redis outage fails open: the profile is read from PostgreSQL")
        void failOpen() {
            StringRedisTemplate redis = Mockito.mock(StringRedisTemplate.class);
            when(redis.opsForValue()).thenThrow(new RedisConnectionFailureException("down"));
            RedisCache broken = new RedisCache(redis, new ObjectMapper(), new SimpleMeterRegistry());

            assertThat(service(broken).byHandle(viewer(OWNER), "asha").bio()).isEqualTo("old bio");
            verify(profiles, times(1)).findById(OWNER);
        }
    }

    @Nested
    @DisplayName("GET /users/summaries")
    class Summaries {

        @BeforeEach
        void batch() {
            when(privacy.canViewProfileBatch(any(), anyCollection())).thenAnswer(inv -> {
                Collection<UUID> ids = inv.getArgument(1);
                Map<UUID, PrivacyDecision> decisions = new java.util.HashMap<>();
                ids.forEach(id -> decisions.put(id, id.equals(OTHER)
                        ? PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND, PrivacyDecision.Rule.BLOCK, "b")
                        : PrivacyDecision.allow()));
                return decisions;
            });
            when(accounts.findAllById(anyCollection())).thenAnswer(inv -> {
                Collection<UUID> ids = inv.getArgument(0);
                return ids.stream().map(id -> account(id, id.equals(OWNER) ? "asha" : "priya")).toList();
            });
            when(profiles.findAllById(any())).thenReturn(List.of(row(OWNER, "old bio")));
        }

        @Test
        @DisplayName("misses load in one batch; the next batch is all hits; a denied id is never looked up")
        void batchHitMiss() {
            ProfileService service = service(store);

            List<ProfileSummary> first = service.summaries(viewer(OWNER), List.of(OWNER, OTHER));
            List<ProfileSummary> second = service.summaries(viewer(OWNER), List.of(OWNER, OTHER));

            assertThat(first).extracting(ProfileSummary::userId).containsExactly(OWNER);
            assertThat(second).isEqualTo(first);
            @SuppressWarnings("unchecked")
            ArgumentCaptor<Collection<UUID>> loaded = ArgumentCaptor.forClass(Collection.class);
            verify(accounts, times(1)).findAllById(loaded.capture());
            assertThat(loaded.getValue()).containsExactly(OWNER);
        }

        @Test
        @DisplayName("an id denied now is omitted even when its projection is cached")
        void deniedEvenWhenCached() {
            store.put(CacheNamespace.PROFILE, CacheKey.of(OTHER),
                    ProfileProjection.of(account(OTHER, "priya"), null));

            assertThat(service(store).summaries(viewer(OWNER), List.of(OTHER))).isEmpty();
        }
    }

    @Nested
    @DisplayName("invalidation on PATCH /users/me/profile")
    class Update {

        private final CachePort port = Mockito.mock(CachePort.class);

        @BeforeEach
        @SuppressWarnings("unchecked")
        void readThrough() {
            when(port.getOrLoad(any(), any(), any(Class.class), any())).thenAnswer(inv ->
                    ((Supplier<Optional<Object>>) inv.getArgument(3)).get());
        }

        @Test
        @DisplayName("the edit evicts prof:<userId> before its read-back")
        void evicts() {
            service(port).update(viewer(OWNER), Optional.empty(), Optional.of("new bio"), Optional.empty(),
                    Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty(),
                    ProfileService.ImageChange.KEEP, ProfileService.ImageChange.KEEP);

            verify(port).evictAll(CacheNamespace.PROFILE, List.of(CacheKey.of(OWNER)));
        }

        @Test
        @DisplayName("a stale shared projection after eviction cannot become the transaction's save receipt")
        void saveReceiptReadsTransactionRowsInsteadOfSharedProjection() {
            ProfileService service = service(port);
            NexoraPrincipal owner = viewer(OWNER);
            ProfileProjection stale = ProfileProjection.of(account(OWNER, "asha"), row(OWNER, "old bio"));
            AccountDirectory.Account renamed = new AccountDirectory.Account(OWNER, "asha", "Asha Rao",
                    NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                    "en", "Asia/Kolkata", "IN", "IN", false, false);
            when(accounts.changeDisplayName(OWNER, "Asha Rao")).thenAnswer(inv -> {
                when(accounts.findById(OWNER)).thenReturn(Optional.of(renamed));
                return renamed;
            });
            doAnswer(inv -> {
                // A concurrent reader can still see the old committed rows while this writer is open.
                doReturn(Optional.of(stale)).when(port).getOrLoad(eq(CacheNamespace.PROFILE), eq(CacheKey.of(OWNER)),
                        eq(ProfileProjection.class), any());
                return null;
            }).when(port).evictAll(CacheNamespace.PROFILE, List.of(CacheKey.of(OWNER)));

            ProfileView receipt = service.update(owner, Optional.of("Asha Rao"), Optional.of("new bio"),
                    Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty(),
                    ProfileService.ImageChange.KEEP, ProfileService.ImageChange.KEEP);

            assertThat(receipt.userId()).isEqualTo(OWNER);
            assertThat(receipt.isSelf()).isTrue();
            assertThat(receipt.displayName()).isEqualTo("Asha Rao");
            assertThat(receipt.bio()).isEqualTo("new bio");
            verify(privacy).canViewProfile(owner, OWNER);
            verify(port).evictAll(CacheNamespace.PROFILE, List.of(CacheKey.of(OWNER)));
            verify(port, never()).getOrLoad(eq(CacheNamespace.PROFILE), eq(CacheKey.of(OWNER)),
                    eq(ProfileProjection.class), any());

            NexoraPrincipal stranger = viewer(OTHER);
            when(privacy.canViewProfile(stranger, OWNER)).thenReturn(PrivacyDecision.denyNotFound(
                    ErrorCode.USER_NOT_FOUND, PrivacyDecision.Rule.BLOCK, "blocked"));
            assertThatThrownBy(() -> service.byId(stranger, OWNER)).isInstanceOf(NexoraException.class);
            assertThat(service.byId(owner, OWNER).displayName()).isEqualTo("Asha");
        }

        @Test
        @DisplayName("the own write receipt still fails when the normal profile gate denies it")
        void samePrivacyGateAppliesToWriteReceipt() {
            NexoraPrincipal owner = viewer(OWNER);
            when(privacy.canViewProfile(owner, OWNER)).thenReturn(PrivacyDecision.denyNotFound(
                    ErrorCode.USER_NOT_FOUND, PrivacyDecision.Rule.BLOCK, "withheld"));

            assertThatThrownBy(() -> service(port).update(owner, Optional.empty(), Optional.of("new bio"),
                    Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty(),
                    ProfileService.ImageChange.KEEP, ProfileService.ImageChange.KEEP))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.USER_NOT_FOUND));
            verify(privacy).canViewProfile(owner, OWNER);
        }

        @Test
        @DisplayName("an eviction that cannot be confirmed fails the edit")
        void evictionFailureFailsTheWrite() {
            doThrow(new CachePort.CacheEvictionFailedException("down", null))
                    .when(port).evictAll(eq(CacheNamespace.PROFILE), any());

            assertThatThrownBy(() -> service(port).update(viewer(OWNER), Optional.empty(), Optional.of("new bio"),
                    Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty(),
                    ProfileService.ImageChange.KEEP, ProfileService.ImageChange.KEEP))
                    .isInstanceOf(CachePort.CacheEvictionFailedException.class);
        }
    }

    @Test
    @DisplayName("the projection carries no viewer-dependent field and prints nothing personal")
    void projectionShape() {
        ProfileProjection projection = ProfileProjection.of(account(OWNER, "asha"), row(OWNER, "secret bio"));
        assertThat(projection.toString()).doesNotContain("secret bio", "asha");
        assertThat(ProfileProjection.class.getRecordComponents())
                .extracting(java.lang.reflect.RecordComponent::getName)
                .doesNotContain("relationship", "followers", "canMessage", "isSelf", "avatar", "cover");
    }

    private static ProfileEntity row(UUID userId, String bio) {
        ProfileEntity entity = new ProfileEntity(userId, Instant.parse("2026-01-01T00:00:00Z"));
        entity.apply(Optional.of(bio), Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty(),
                Optional.empty());
        return entity;
    }

    private static AccountDirectory.Account account(UUID userId, String handle) {
        return new AccountDirectory.Account(userId, handle, "Asha", NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "Asia/Kolkata", "IN", "IN", false, false);
    }

    private static NexoraPrincipal viewer(UUID userId) {
        return new NexoraPrincipal(userId, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
    }
}
