package com.nexora.search.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.api.ContentSafety;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.posts.api.PostAccess;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.profiles.api.ProfileDirectory;
import com.nexora.search.api.PeopleSearchPage;
import com.nexora.search.api.PeopleSearchPage.Continuation;
import com.nexora.search.api.SearchResults;
import com.nexora.search.infrastructure.*;
import com.nexora.search.web.PeopleSearchPageController;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.data.redis.connection.RedisStandaloneConfiguration;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Ordinary public search results, real disposable index queries and acknowledged loopback Redis state. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class PeopleSearchContinuationDbTest {
    private static final Instant NOW = Instant.parse("2027-01-02T08:00:00Z");

    @Test void defaultDisabledAndEmptyPageReceipt() throws Exception {
        try (var f = new Fixture()) {
            assertThat(f.service(false, f.store).available()).isFalse();
            assertError(() -> f.read(f.service(false, f.store), f.viewer, f.term, 2, null, null, false, null),
                    ErrorCode.DEPENDENCY_UNAVAILABLE);
            var empty = f.read(null, 2);
            assertThat(empty.results()).isEmpty();
            assertThat(empty.continuation()).isEqualTo(Continuation.EXHAUSTED);
            assertThat(f.mapper.readTree(f.mapper.writeValueAsString(empty)).path("nextCursor").isNull()).isTrue();
        }
    }

    @Test void exactLegacyFirstPageAndImmutableRankDespiteOrdinaryPopularityChanges() {
        try (var f = new Fixture()) {
            f.seed(12);
            var first = f.read(null, 2);
            assertThat(ids(first)).containsExactlyElementsOf(f.legacy(2));
            var ordered = new ArrayList<>(f.ids);
            Collections.reverse(ordered);
            assertThat(ids(first)).containsExactlyElementsOf(ordered.subList(0, 2));
            f.jdbc.update("UPDATE search_document SET popularity=999 WHERE entity_type='USER' AND entity_id=?", f.ids.getFirst());
            f.add(f.term + "new", f.term + " new", 1000, null, false);
            assertThat(f.drain(first, 2)).containsExactlyElementsOf(ordered).doesNotHaveDuplicates();
            assertThat(ids(f.read(null, 2))).containsExactly(f.ids.getLast(), f.ids.getFirst());
        }
    }

    @Test void currentMatchAndFilterRecheckProducesSparseRetryWithSameSuccessor() {
        try (var f = new Fixture()) {
            for(int i=0;i<8;i++)f.add(f.term+i, f.term+" person", i, "CREATOR", true);
            var first=f.read(f.service,f.viewer,f.term,2,true,"creator",true,null);
            var second=f.read(f.service,f.viewer,f.term,2,true,"creator",true,first.nextCursor());
            for(UUID id:ids(second)){
                f.jdbc.update("UPDATE search_document SET verified=false WHERE entity_type='USER' AND entity_id=?",id);
            }
            var retry=f.read(f.service,f.viewer,f.term,2,true,"creator",true,first.nextCursor());
            assertThat(retry.results()).isEmpty();
            assertThat(retry.continuation()).isEqualTo(Continuation.MORE);
            assertThat(retry.nextCursor()).isEqualTo(second.nextCursor());
            var next=f.read(f.service,f.viewer,f.term,2,true,"creator",true,retry.nextCursor());
            assertThat(next.results()).hasSize(2);
            assertThat(ids(next)).doesNotContainAnyElementsOf(ids(second));
            var terminal=f.read(f.service,f.viewer,f.term,2,true,"creator",true,next.nextCursor());
            assertThat(terminal.continuation()).isEqualTo(Continuation.EXHAUSTED);
        }
    }

    @Test void completeTiesAndOrdinaryRenameDoNotReorderOrRepeatTheChain(){
        try(var f=new Fixture()){
            for(int i=0;i<9;i++)f.add(f.term+i,f.term+" person",1,null,false);
            var expected=f.jdbc.queryForList("SELECT entity_id FROM search_document WHERE entity_type='USER' AND handle LIKE ? ORDER BY entity_id DESC",UUID.class,f.term+"%");
            var first=f.read(null,2);
            assertThat(ids(first)).containsExactlyElementsOf(expected.subList(0,2));
            var second=f.read(first.nextCursor(),2);UUID renamed=ids(second).getFirst();
            f.jdbc.update("UPDATE search_document SET handle='ordinarynewhandle', title='Ordinary new name' WHERE entity_type='USER' AND entity_id=?",renamed);
            f.accounts.put(renamed,new AccountDirectory.Account(renamed,"ordinarynewhandle","Ordinary new name",
                    NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.AgeBand.ADULT_18_PLUS,"en","Asia/Kolkata","IN","IN",false,false));
            var retry=f.read(first.nextCursor(),2);
            assertThat(ids(retry)).containsExactly(ids(second).getLast());
            assertThat(retry.nextCursor()).isEqualTo(second.nextCursor());
            assertThat(f.drain(first,2)).containsExactlyElementsOf(expected.stream().filter(id->!id.equals(renamed)).toList());
        }
    }

    @Test void exactIdentityAndFuzzyFallbackKeepTheirLegacyMode() {
        try (var f = new Fixture()) {
            String query="monorail staton";
            for(int i=0;i<6;i++)f.add(f.term+i,"monorail station", i,null,false);
            var legacy=f.legacy(query,2);
            assertThat(legacy).hasSize(2);
            var first=f.read(f.service,f.viewer,query,2,null,null,false,null);
            assertThat(ids(first)).isEqualTo(legacy);
            assertThat(f.store.read(f.viewer.userId()).state().sessions().getFirst().fuzzy()).isTrue();
            assertThat(f.drain(first,2,query)).hasSize(6).doesNotHaveDuplicates();
        }
    }

    @Test void explicitRetainedLimitAndWorstCaseStorageAtPageSizeOne() {
        try (var f = new Fixture()) {
            f.seed(501);
            var first=f.read(null,100);
            assertThat(f.drain(first,100)).containsExactlyElementsOf(f.ids.reversed().subList(0,500));
            var last=first;
            while(last.nextCursor()!=null)last=f.read(last.nextCursor(),100);
            assertThat(last.continuation()).isEqualTo(Continuation.RETAINED_LIMIT);
            f.clock.now=NOW.plusSeconds(121);
            assertThat(f.read(null,1).continuation()).isEqualTo(Continuation.MORE);
            assertThat(f.read(null,1).continuation()).isEqualTo(Continuation.MORE);
            assertThat(f.read(null,1).continuation()).isEqualTo(Continuation.MORE);
            var stored=f.store.read(f.viewer.userId());
            assertThat(stored.state().sessions()).hasSize(3).allSatisfy(session->assertThat(session.limit()).isOne());
            assertThat(stored.raw().getBytes(StandardCharsets.UTF_8).length).isLessThan(150_000);
            assertThat(stored.raw()).doesNotContain(f.term);
        }
    }

    @Test void expiryAndFreshQueryScopeHaveExplicitRestart() {
        try(var f=new Fixture()){
            f.seed(10);
            var first=f.read(null,2);
            assertError(()->f.read(f.service,f.viewer,f.term,3,null,null,false,first.nextCursor()),ErrorCode.INVALID_CURSOR);
            assertError(()->f.read(f.service,f.viewer,f.term+" other",2,null,null,false,first.nextCursor()),ErrorCode.INVALID_CURSOR);
            assertError(()->f.read(f.service,f.other,f.term,2,null,null,false,first.nextCursor()),ErrorCode.INVALID_CURSOR);
            f.clock.now=NOW.plus(PeopleSearchState.LIFETIME);
            assertError(()->f.read(first.nextCursor(),2),ErrorCode.INVALID_CURSOR);
            assertThat(f.read(null,2).continuation()).isEqualTo(Continuation.MORE);
        }
    }

    @Test void simultaneousRetryReturnsExactImmutablePageAndCursor() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.seed(10);
            var first=f.read(null,2);
            var barrier=new CyclicBarrier(2);
            var a=pool.submit(()->{barrier.await(10,TimeUnit.SECONDS);return f.read(first.nextCursor(),2);});
            var b=pool.submit(()->{barrier.await(10,TimeUnit.SECONDS);return f.read(first.nextCursor(),2);});
            var left=a.get(30,TimeUnit.SECONDS);var right=b.get(30,TimeUnit.SECONDS);
            assertThat(ids(left)).isEqualTo(ids(right));
            assertThat(left.nextCursor()).isEqualTo(right.nextCursor());
            assertThat(f.drain(first,2)).hasSize(10).doesNotHaveDuplicates();
        }
    }

    @Test void activeSessionsProtectedAndFirstOnlyRefreshCanEvict() {
        try(var f=new Fixture()){
            f.seed(10);
            var a=f.read(null,2);
            var b=f.read(null,2);
            var c=f.read(null,2);
            f.read(a.nextCursor(),2);f.read(b.nextCursor(),2);f.read(c.nextCursor(),2);
            assertError(()->f.read(null,2),ErrorCode.RATE_LIMITED);
            f.clock.now=NOW.plusSeconds(121);
            assertThat(f.read(null,2).continuation()).isEqualTo(Continuation.MORE);
            assertThat(f.store.read(f.viewer.userId()).state().sessions()).hasSize(3);
        }
    }

    @Test void unavailableStoreIsNotAnEmptySearch() {
        try(var f=new Fixture()){
            var failed=mock(PeopleSearchContinuationStore.class);
            when(failed.read(f.viewer.userId())).thenThrow(new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE));
            assertError(()->f.read(f.service(true,failed),f.viewer,f.term,2,null,null,false,null),
                    ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
    }

    @Test void actualUnavailableLoopbackRedisIsNotAnEmptySearch() throws Exception {
        try(var f=new Fixture();var socket=new java.net.ServerSocket(0,1,java.net.InetAddress.getLoopbackAddress())){
            f.seed(5);
            var config=org.springframework.data.redis.connection.lettuce.LettuceClientConfiguration.builder()
                    .commandTimeout(Duration.ofMillis(500)).shutdownTimeout(Duration.ZERO).build();
            var connection=new LettuceConnectionFactory(
                    new RedisStandaloneConfiguration("127.0.0.1",socket.getLocalPort()),config);
            connection.afterPropertiesSet();
            try{
                var unavailable=new StringRedisTemplate(connection);unavailable.afterPropertiesSet();
                var broken=new PeopleSearchContinuationStore(unavailable,f.mapper);
                assertError(()->f.read(f.service(true,broken),f.viewer,f.term,2,null,null,false,null),
                        ErrorCode.DEPENDENCY_UNAVAILABLE);
            }finally{connection.destroy();}
        }
    }

    private static List<UUID> ids(PeopleSearchPage page){return page.results().stream().map(SearchResults.Hit::id).toList();}
    private static void assertError(org.assertj.core.api.ThrowableAssert.ThrowingCallable call,ErrorCode code){
        assertThatThrownBy(call).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(code));
    }
    private static NexoraPrincipal principal(){
        return new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(Role.USER), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"),null,null,"en","IN");
    }
    private static final class MutableClock extends Clock {
        volatile Instant now=NOW;
        public Instant instant(){return now;}
        public ZoneId getZone(){return ZoneOffset.UTC;}
        public Clock withZone(ZoneId zone){return Clock.fixed(now,zone);}
    }

    private static final class Fixture implements AutoCloseable {
        final NexoraPrincipal viewer=principal(), other=principal();
        final String term="w"+UUID.randomUUID().toString().replace("-","").substring(0,12);
        final MutableClock clock=new MutableClock();
        final JdbcTemplate jdbc;
        final org.hibernate.SessionFactory emf;
        final TransactionTemplate tx;
        final StringRedisTemplate redis;
        final LettuceConnectionFactory redisFactory;
        final com.fasterxml.jackson.databind.ObjectMapper mapper=new PlatformConfiguration().nexoraObjectMapper();
        final PeopleSearchContinuationStore store;
        final SearchService search;
        final PeopleSearchContinuationService service;
        final List<UUID> ids=new ArrayList<>();
        final Map<UUID,AccountDirectory.Account> accounts=new ConcurrentHashMap<>();

        Fixture(){
            String port=System.getenv("NEXORA_TEST_RANKED_HOME_REDIS_PORT");
            if(port==null||!port.matches("[0-9]{1,5}"))throw new IllegalStateException("Dedicated disposable Redis port required.");
            redisFactory=new LettuceConnectionFactory(new RedisStandaloneConfiguration("127.0.0.1",Integer.parseInt(port)));
            redisFactory.afterPropertiesSet();redis=new StringRedisTemplate(redisFactory);redis.afterPropertiesSet();
            store=new PeopleSearchContinuationStore(redis,mapper);
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(SearchDocumentEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);
            manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            var documents=factory.getRepository(SearchDocumentRepository.class);
            var directory=mock(AccountDirectory.class);
            when(directory.findAllById(any())).thenAnswer(call->{
                Collection<UUID> requested=call.getArgument(0);
                return requested.stream().map(accounts::get).filter(Objects::nonNull).toList();
            });
            var privacy=mock(PrivacyDecisionService.class);
            when(privacy.settingsOf(anyCollection())).thenAnswer(call->{
                Collection<UUID> requested=call.getArgument(0);var result=new HashMap<UUID,PrivacySettings>();
                requested.forEach(id->result.put(id,PrivacySettings.defaults(id,false)));return result;
            });
            var social=mock(SocialGraph.class);
            when(social.relationships(any(),any())).thenAnswer(call->{
                UUID user=call.getArgument(0);Collection<UUID> requested=call.getArgument(1);var result=new HashMap<UUID,Relationship>();
                requested.forEach(id->result.put(id,Relationship.none(user,id)));return result;
            });
            search=new SearchService(documents,mock(RecentQueryRepository.class),mock(QueryLogRepository.class),
                    mock(TrendingRepository.class),privacy,new VisibilityEvaluator(),directory,social,mock(ContentSafety.class),
                    mock(PostAccess.class),mock(ProfileDirectory.class),mock(RateLimiter.class),clock,PropertiesFixture.defaults(),
                    mock(SignedCursor.class));
            service=service(true,store);
        }
        PeopleSearchContinuationService service(boolean enabled,PeopleSearchContinuationStore selectedStore){
            return new PeopleSearchContinuationService(search,selectedStore,clock,enabled);
        }
        void seed(int count){for(int i=0;i<count;i++)add(term+i,term+" person",i,null,false);}
        void add(String handle,String title,int popularity,String kind,boolean verified){
            UUID id=UUID.randomUUID();ids.add(id);
            jdbc.update("""
                    INSERT INTO search_document(entity_type,entity_id,owner_id,title,handle,popularity,created_at,indexed_at,account_kind,verified)
                    VALUES ('USER',?,?,?,?,?,?,?,?,?)
                    """,id,id,title,handle,popularity,Timestamp.from(NOW),Timestamp.from(NOW),kind,verified);
            accounts.put(id,new AccountDirectory.Account(id,handle,title,NexoraPrincipal.AccountState.ACTIVE,
                    NexoraPrincipal.AgeBand.ADULT_18_PLUS,"en","Asia/Kolkata","IN","IN",false,false));
        }
        List<UUID> legacy(int limit){return legacy(term,limit);}
        List<UUID> legacy(String query,int limit){
            return tx.execute(s->search.searchUsers(viewer,query,limit).results().stream().map(SearchResults.Hit::id).toList());
        }
        PeopleSearchPage read(String cursor,int limit){return read(service,viewer,term,limit,null,null,false,cursor);}
        PeopleSearchPage read(PeopleSearchContinuationService selected,NexoraPrincipal actor,String query,int limit,
                              Boolean verified,String kind,boolean creators,String cursor){
            return tx.execute(s->{
                CurrentPrincipal.set(actor);
                try{
                    var controller=new PeopleSearchPageController(selected);
                    return creators?controller.creatorSearchPage(query,limit,verified,kind,cursor)
                            :controller.peopleSearchPage(query,limit,verified,kind,cursor);
                }finally{CurrentPrincipal.clear();}
            });
        }
        List<UUID> drain(PeopleSearchPage first,int limit){return drain(first,limit,term);}
        List<UUID> drain(PeopleSearchPage first,int limit,String query){
            var all=new ArrayList<>(ids(first));var page=first;int count=0;
            while(page.nextCursor()!=null){
                if(++count>500)throw new AssertionError("Unexpected continuation cycle");
                page=read(service,viewer,query,limit,null,null,false,page.nextCursor());all.addAll(ids(page));
            }
            return all;
        }
        @Override public void close(){
            redis.delete("nexora:v1:people-search:"+viewer.userId());
            redis.delete("nexora:v1:people-search:"+other.userId());redisFactory.destroy();
            jdbc.batchUpdate("DELETE FROM search_document WHERE entity_type='USER' AND entity_id=?",ids.stream().map(id->new Object[]{id}).toList());
            emf.close();
        }
    }
}
