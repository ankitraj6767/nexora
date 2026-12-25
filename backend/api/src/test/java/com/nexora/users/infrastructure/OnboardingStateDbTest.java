package com.nexora.users.infrastructure;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.testing.ThrowawayPostgres;
import com.nexora.users.domain.OnboardingService;
import com.nexora.users.domain.OnboardingState;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.transaction.support.TransactionTemplate;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import static org.assertj.core.api.Assertions.*;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class OnboardingStateDbTest {
    @Test void explicitStartAndIdempotentReceiptsRemainAccountScoped() {
        var jdbc = ThrowawayPostgres.jdbc();
        var tx = new TransactionTemplate(ThrowawayPostgres.transactions());
        var service = new OnboardingService(new OnboardingStore(jdbc));
        UUID owner = UUID.randomUUID(), other = UUID.randomUUID();
        try {
            assertThat(tx.<OnboardingState>execute(status -> service.read(owner))).isEqualTo(OnboardingState.notStarted());
            assertThat(jdbc.queryForObject("SELECT count(*) FROM users_onboarding_state WHERE user_id=?", Long.class, owner)).isZero();
            var started = tx.execute(status -> service.start(owner));
            assertThat(started.status()).isEqualTo(OnboardingState.Status.IN_PROGRESS);
            assertThat(started.startedAt()).isNotNull();
            assertThat(tx.<OnboardingState>execute(status -> service.start(owner))).isEqualTo(started);
            assertThat(tx.<OnboardingState>execute(status -> service.read(other))).isEqualTo(OnboardingState.notStarted());

            // Mobile/web may visit the same canonical steps in a different order.
            var language = tx.execute(status -> service.record(owner, 9, false));
            assertThat(language.completedSteps()).containsExactly(9);
            assertThat(language.currentStep()).isEqualTo(1);
            var welcome = tx.execute(status -> service.record(owner, 1, false));
            assertThat(welcome.currentStep()).isEqualTo(4);
            var skipped = tx.execute(status -> service.record(owner, 6, true));
            assertThat(skipped.skippedSteps()).containsExactly(6);
            assertThat(tx.<OnboardingState>execute(status -> service.record(owner, 6, true))).isEqualTo(skipped);
            var photo = tx.execute(status -> service.record(owner, 6, false));
            assertThat(photo.completedSteps()).containsExactly(1, 6, 9);
            assertThat(photo.skippedSteps()).isEmpty();
            assertThat(tx.<OnboardingState>execute(status -> service.record(owner, 6, true))).isEqualTo(photo);
            assertThatThrownBy(() -> tx.execute(status -> service.record(owner, 3, false)))
                    .isInstanceOfSatisfying(NexoraException.class,
                            ex -> assertThat(ex.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            assertThatThrownBy(() -> tx.execute(status -> service.record(owner, 16, false)))
                    .isInstanceOf(NexoraException.class);

            var done = tx.execute(status -> service.complete(owner));
            assertThat(done.newlyCompleted()).isTrue();
            assertThat(done.state().status()).isEqualTo(OnboardingState.Status.COMPLETED);
            assertThat(done.state().completedSteps()).containsExactly(1, 6, 9);
            assertThat(done.state().skippedSteps()).isEmpty(); // no fabricated receipts
            var again = tx.execute(status -> service.complete(owner));
            assertThat(again.newlyCompleted()).isFalse();
            assertThat(again.state()).isEqualTo(done.state());
            assertThat(tx.<OnboardingState>execute(status -> service.record(owner, 15, false))).isEqualTo(done.state());
            assertThat(tx.<OnboardingState>execute(status -> service.start(owner))).isEqualTo(done.state());
            assertThat(tx.<OnboardingState>execute(status -> service.read(other))).isEqualTo(OnboardingState.notStarted());
        } finally {
            jdbc.update("DELETE FROM users_onboarding_state WHERE user_id IN (?, ?)", owner, other);
        }
    }

    @Test void concurrentFirstWritersMergeAndCompletionHasOneReceipt() throws Exception {
        var jdbc = ThrowawayPostgres.jdbc();
        var tx = new TransactionTemplate(ThrowawayPostgres.transactions());
        var service = new OnboardingService(new OnboardingStore(jdbc));
        UUID owner = UUID.randomUUID();
        try (var pool = Executors.newFixedThreadPool(2)) {
            CountDownLatch start = new CountDownLatch(1);
            var first = pool.submit(after(start, () -> tx.execute(s -> service.record(owner, 9, false))));
            var second = pool.submit(after(start, () -> tx.execute(s -> service.record(owner, 6, true))));
            start.countDown();
            first.get(10, TimeUnit.SECONDS);
            second.get(10, TimeUnit.SECONDS);
            var merged = tx.execute(s -> service.read(owner));
            assertThat(merged.completedSteps()).containsExactly(9);
            assertThat(merged.skippedSteps()).containsExactly(6);

            CountDownLatch finish = new CountDownLatch(1);
            var a = pool.submit(after(finish, () -> tx.execute(s -> service.complete(owner))));
            var b = pool.submit(after(finish, () -> tx.execute(s -> service.complete(owner))));
            finish.countDown();
            var completedA = a.get(10, TimeUnit.SECONDS);
            var completedB = b.get(10, TimeUnit.SECONDS);
            assertThat(completedA.newlyCompleted()).isNotEqualTo(completedB.newlyCompleted());
            assertThat(completedA.state()).isEqualTo(completedB.state());
            assertThat(completedA.state().completedSteps()).containsExactly(9);
            assertThat(completedA.state().skippedSteps()).containsExactly(6);
            assertThat(jdbc.queryForObject("SELECT count(*) FROM users_onboarding_state WHERE user_id=?", Long.class, owner)).isOne();
        } finally {
            jdbc.update("DELETE FROM users_onboarding_state WHERE user_id=?", owner);
        }
    }

    @Test void completionAfterAnotherDeviceStartsUsesActualCompletionTime() {
        var jdbc = ThrowawayPostgres.jdbc();
        var tx = new TransactionTemplate(ThrowawayPostgres.transactions());
        var service = new OnboardingService(new OnboardingStore(jdbc));
        UUID owner = UUID.randomUUID();
        try (var pool = Executors.newSingleThreadExecutor()) {
            tx.executeWithoutResult(status -> {
                // PostgreSQL now() is fixed at transaction start. A second device begins and commits
                // later, before this older transaction acquires its completion lock.
                var transactionStart = jdbc.queryForObject("SELECT now()", java.sql.Timestamp.class).toInstant();
                try {
                    var started = pool.submit(() -> tx.execute(other -> service.start(owner))).get(10, TimeUnit.SECONDS);
                    assertThat(started.startedAt()).isAfterOrEqualTo(transactionStart);
                    var completion = service.complete(owner);
                    assertThat(completion.newlyCompleted()).isTrue();
                    assertThat(completion.state().completedAt()).isAfterOrEqualTo(started.startedAt());
                } catch (Exception ex) {
                    throw new AssertionError(ex);
                }
            });
        } finally {
            jdbc.update("DELETE FROM users_onboarding_state WHERE user_id=?", owner);
        }
    }

    private static <T> Callable<T> after(CountDownLatch gate, Callable<T> task) {
        return () -> { if (!gate.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("fixture gate"); return task.call(); };
    }
}
