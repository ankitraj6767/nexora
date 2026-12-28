package com.nexora.posts.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.infrastructure.HashtagStore;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.socialgraph.api.InteractionLimits;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

/** Ordinary synthetic multilingual post extraction, registry and own follow on actual PostgreSQL. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class MultilingualHashtagDbTest {
    private static final Instant NOW=Instant.parse("2026-12-29T10:00:00Z");

    @Test
    void extractedMultilingualWordRegistersAndFollowsTheSameFullTag() {
        var jdbc=ThrowawayPostgres.jdbc();
        var tx=new TransactionTemplate(ThrowawayPostgres.transactions());
        var actor=actor();
        var store=new HashtagStore(jdbc);
        var service=service(store);
        String base="fixture_"+UUID.randomUUID().toString().replace("-","")+"_";
        tx.executeWithoutResult(status->{
            for(String word: java.util.List.of("दिवाली","தமிழ்","عَرَبِيّ","Cafe\u0301")) {
                String raw=base+word;
                String normalised=raw.toLowerCase(java.util.Locale.ROOT);
                UUID post=UUID.randomUUID();
                jdbc.update("INSERT INTO posts_post(id,author_id,kind,body,audience,state) VALUES(?,?,'TEXT',?,'PUBLIC','PUBLISHED')",post,actor.userId(),"Hello #"+raw);
                persistExtracted(post,actor,"Hello #"+raw);
                assertThat(store.registerUsage(post,NOW)).isOne();
                assertThat(store.postCount(normalised)).contains(1L);
                assertThat(service.follow(actor,raw).tag()).isEqualTo(normalised);
                assertThat(service.summary(actor,raw).following()).isTrue();
                assertThat(service.summary(actor,raw).postCount()).isOne();
                assertThat(service.unfollow(actor,raw).following()).isFalse();
            }
            status.setRollbackOnly();
        });
    }

    @Test
    void existingSeparatePrefixIsNotRekeyedByNewMultilingualPublication() {
        var jdbc=ThrowawayPostgres.jdbc();
        var tx=new TransactionTemplate(ThrowawayPostgres.transactions());
        var actor=actor();
        var store=new HashtagStore(jdbc);
        var service=service(store);
        String base="fixture_"+UUID.randomUUID().toString().replace("-","")+"_";
        String prefix=base+"द", full=base+"दिवाली";
        tx.executeWithoutResult(status->{
            jdbc.update("INSERT INTO posts_hashtag(tag,post_count) VALUES(?,7)",prefix);
            service.follow(actor,prefix);
            UUID post=UUID.randomUUID();
            jdbc.update("INSERT INTO posts_post(id,author_id,kind,body,audience,state) VALUES(?,?,'TEXT',?,'PUBLIC','PUBLISHED')",post,actor.userId(),"#"+full);
            persistExtracted(post,actor,"#"+full);
            assertThat(store.registerUsage(post,NOW)).isOne();
            assertThat(store.postCount(prefix)).contains(7L);
            assertThat(store.postCount(full)).contains(1L);
            assertThat(service.summary(actor,prefix).following()).isTrue();
            assertThat(service.summary(actor,full).following()).isFalse();
            status.setRollbackOnly();
        });
    }

    private static void persistExtracted(UUID post,NexoraPrincipal actor,String body) {
        var extractor=new PostEntityExtractor(mock(AccountDirectory.class),mock(PrivacyDecisionService.class),mock(InteractionLimits.class));
        var spans=extractor.extract(post,body,actor).spans();
        assertThat(spans).hasSize(1);
        var span=spans.getFirst();
        ThrowawayPostgres.jdbc().update("""
                INSERT INTO posts_entity(id,post_id,kind,offset_start,offset_end,hashtag,resolved)
                VALUES(?,?,'HASHTAG',?,?,?,?)
                """,span.getId(),post,span.getOffsetStart(),span.getOffsetEnd(),span.getHashtag(),span.isResolved());
    }

    private static HashtagFollowService service(HashtagStore store) {
        var clock=Clock.fixed(NOW,ZoneOffset.UTC);
        return new HashtagFollowService(store,mock(RateLimiter.class),new SignedCursor(PropertiesFixture.defaults(),clock),clock);
    }

    private static NexoraPrincipal actor() {
        return new NexoraPrincipal(UUID.randomUUID(),UUID.randomUUID(),Set.of(),Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");
    }
}
