package com.nexora.architecture;

import com.tngtech.archunit.core.domain.JavaClass;
import com.tngtech.archunit.core.domain.JavaClasses;
import com.tngtech.archunit.core.domain.JavaMethod;
import com.tngtech.archunit.core.domain.JavaMethodCall;
import com.tngtech.archunit.core.importer.ClassFileImporter;
import com.tngtech.archunit.core.importer.ImportOption;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.util.Set;
import java.util.TreeSet;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The one Spring mistake this codebase has actually made three times: an inert {@code @Transactional}.
 *
 * <h2>Why this test exists</h2>
 * Spring's declarative transactions are implemented by a proxy that wraps the bean. A call from outside the bean
 * goes through the proxy and opens a transaction; a call from <em>inside</em> the same bean is a plain Java method
 * call on {@code this} and never touches the proxy at all. So {@code @Transactional} on a method that is only ever
 * reached by self-invocation does nothing whatsoever, silently.
 *
 * <p>It had gone wrong in four places. {@code OutboxDrainWorker} found it the good way — its claim query takes a
 * pessimistic lock, which throws without a transaction, so it failed loudly on the first run and the fix is
 * recorded in a comment there. The other three failed in the three worse ways:
 *
 * <ul>
 *   <li>{@code EventScheduleWorker.fireDueReminders} publishes to the outbox, and {@code DomainEventPublisher}
 *       refuses to append outside a transaction. It threw once a minute, {@code run}'s own {@code catch} swallowed
 *       it into a WARN, and <b>no event reminder had ever been delivered</b>. Discovered by reading the API log,
 *       not by any test.</li>
 *   <li>{@code StoryExpiryWorker.announceExpired} failed identically, so no {@code StoryRemoved(EXPIRED)} had ever
 *       been published; and {@code archiveOld}'s detach-then-flag ordering had no transaction to be atomic in.</li>
 *   <li>{@code TrendingWorker.compute} was the worst, because nothing failed at all. It deletes the published
 *       trending list and re-inserts it, and its own comment says the two are one transaction precisely so readers
 *       never see an empty table. As separate auto-commits, that window was real.</li>
 * </ul>
 *
 * <p>Three of the four were caught by a human reading a log line that looked transient. That is not a control. This
 * is.
 *
 * <h2>What is and is not a violation</h2>
 * A self-call to a {@code @Transactional} method is <b>fine</b> when the entry point is itself transactional or is
 * always invoked inside a transaction — the inner annotation would only have joined the outer transaction anyway
 * ({@code REQUIRED} propagation), so nothing is lost. There are around fifty such calls in this codebase and every
 * one is harmless: {@code PageAuthority.resolve} calling {@code attach}, {@code ProfileService.own} calling
 * {@code byId}, and so on.
 *
 * <p>The violation is narrower and mechanical: a {@code @Scheduled} method that is not itself transactional,
 * self-calling a method that is annotated {@code @Transactional}. There is provably no transaction at that point —
 * the scheduler invokes the bean directly — so the annotation is provably inert.
 */
@DisplayName("transaction boundaries")
class TransactionBoundaryArchTest {

    private static final String TRANSACTIONAL = "org.springframework.transaction.annotation.Transactional";
    private static final String SCHEDULED = "org.springframework.scheduling.annotation.Scheduled";

    private static JavaClasses production;

    @BeforeAll
    static void importProductionClasses() {
        production = new ClassFileImporter()
                .withImportOption(ImportOption.Predefined.DO_NOT_INCLUDE_TESTS)
                .importPackages("com.nexora");
    }

    @Nested
    @DisplayName("a scheduled entry point cannot rely on an annotation it bypasses")
    class ScheduledSelfInvocation {

        /**
         * The rule, stated as the fix rather than as the prohibition: a scheduled method that needs a transaction
         * must open one explicitly, with a {@code TransactionTemplate}, because it cannot get one from an
         * annotation on a method it calls on itself.
         */
        @Test
        @DisplayName("no @Scheduled method self-calls a @Transactional method")
        void scheduledMethodsDoNotSelfCallTransactionalMethods() {
            Set<String> violations = new TreeSet<>();

            for (JavaClass clazz : production) {
                if (!clazz.getPackageName().startsWith("com.nexora")) {
                    continue;
                }
                for (JavaMethod scheduled : clazz.getMethods()) {
                    if (!scheduled.isAnnotatedWith(SCHEDULED)) {
                        continue;
                    }
                    // A @Scheduled method that is itself @Transactional is fine: the scheduler calls it through
                    // the proxy, so the transaction is real and anything it calls joins it.
                    if (scheduled.isAnnotatedWith(TRANSACTIONAL)) {
                        continue;
                    }

                    for (JavaMethodCall call : scheduled.getMethodCallsFromSelf()) {
                        JavaClass target = call.getTargetOwner();
                        if (!target.getFullName().equals(clazz.getFullName())) {
                            // A call to another bean goes through that bean's proxy, which is exactly how a
                            // transaction is supposed to be started.
                            continue;
                        }
                        target.tryGetMethod(call.getTarget().getName(),
                                        call.getTarget().getRawParameterTypes().stream()
                                                .map(JavaClass::getName)
                                                .toArray(String[]::new))
                                .filter(callee -> callee.isAnnotatedWith(TRANSACTIONAL))
                                .ifPresent(callee -> violations.add(
                                        "%s.%s() self-calls @Transactional %s()".formatted(
                                                clazz.getSimpleName(), scheduled.getName(), callee.getName())));
                    }
                }
            }

            assertThat(violations)
                    .as("""
                        A @Scheduled method is invoked on the bean directly, so there is no transaction open. \
                        Calling a @Transactional method on `this` from there does NOT start one — the annotation \
                        is inert and the work runs in auto-commit, or throws if anything requires a transaction. \
                        Open one explicitly instead:

                            private final TransactionTemplate passTransaction;   // REQUIRES_NEW
                            ...
                            passTransaction.executeWithoutResult(status -> doThePass());

                        See OutboxDrainWorker, which records the same fix, and EventScheduleWorker, \
                        StoryExpiryWorker and TrendingWorker, which each shipped broken because of this.""")
                    .isEmpty();
        }

        /**
         * The other half of the same property, and the reason this is two tests rather than one.
         *
         * <p>The test above would also pass if somebody "fixed" a violation by deleting the {@code @Transactional}
         * annotation and leaving the work running in auto-commit. This asserts the workers that were broken now
         * hold a {@link org.springframework.transaction.support.TransactionTemplate}, so the fix cannot regress
         * into a deletion.
         */
        @Test
        @DisplayName("the workers that need a transaction hold a TransactionTemplate to open one with")
        void workersThatNeedATransactionOwnATemplate() {
            Set<String> missing = new TreeSet<>();
            Set<String> mustOpenTransactions = Set.of(
                    "com.nexora.events.domain.EventScheduleWorker",
                    "com.nexora.stories.domain.StoryExpiryWorker",
                    "com.nexora.search.domain.TrendingWorker",
                    "com.nexora.platform.event.OutboxDrainWorker");

            for (String name : mustOpenTransactions) {
                JavaClass clazz = production.get(name);
                boolean holdsTemplate = clazz.getFields().stream()
                        .anyMatch(field -> field.getRawType().getName()
                                .equals("org.springframework.transaction.support.TransactionTemplate"));
                if (!holdsTemplate) {
                    missing.add(name);
                }
            }

            assertThat(missing)
                    .as("Each of these writes from a @Scheduled pass and therefore needs a transaction it opens "
                        + "itself. A missing template means the work is running in auto-commit — which is how "
                        + "TrendingWorker's 'replaced in one transaction' comment came to be false.")
                    .isEmpty();
        }
    }
}
