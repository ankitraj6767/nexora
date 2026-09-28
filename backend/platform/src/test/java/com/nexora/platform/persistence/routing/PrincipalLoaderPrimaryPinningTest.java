package com.nexora.platform.persistence.routing;

import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.PrincipalLoader;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.EnableTransactionManagement;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.SimpleTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

@DisplayName("PrincipalLoader reads on the primary")
class PrincipalLoaderPrimaryPinningTest {

    /** Records what the routing policy would see while the loader runs. */
    static class RecordingLoader implements PrincipalLoader {
        final AtomicBoolean forcedDuringLoad = new AtomicBoolean();
        final AtomicBoolean transactionDuringLoad = new AtomicBoolean();
        final AtomicBoolean readOnlyDuringLoad = new AtomicBoolean();
        UUID invalidated;

        @Override
        @Transactional(readOnly = true)
        public Optional<NexoraPrincipal> load(UUID userId, UUID sessionId) {
            forcedDuringLoad.set(DatabaseRouting.isPrimaryForced());
            transactionDuringLoad.set(TransactionSynchronizationManager.isActualTransactionActive());
            readOnlyDuringLoad.set(TransactionSynchronizationManager.isCurrentTransactionReadOnly());
            return Optional.empty();
        }

        @Override
        public void invalidate(UUID userId) {
            invalidated = userId;
        }
    }

    @Configuration
    @EnableTransactionManagement
    static class Wiring {
        @Bean
        RecordingLoader principalLoaderImpl() {
            return new RecordingLoader();
        }

        @Bean
        static PrincipalLoaderPrimaryPinning principalLoaderPrimaryPinning() {
            return new PrincipalLoaderPrimaryPinning();
        }

        @Bean
        PlatformTransactionManager transactionManager() {
            PlatformTransactionManager manager = Mockito.mock(PlatformTransactionManager.class);
            when(manager.getTransaction(any())).thenAnswer(invocation -> {
                // Mark the synchronization as a real transaction so the loader can observe it.
                TransactionSynchronizationManager.setActualTransactionActive(true);
                TransactionSynchronizationManager.setCurrentTransactionReadOnly(true);
                return new SimpleTransactionStatus(true);
            });
            Mockito.doAnswer(invocation -> {
                TransactionSynchronizationManager.setActualTransactionActive(false);
                TransactionSynchronizationManager.setCurrentTransactionReadOnly(false);
                return null;
            }).when(manager).commit(any());
            return manager;
        }
    }

    @Test
    @DisplayName("the wrapper forces the primary for the load and restores the thread afterwards")
    void wrapperForcesThePrimary() {
        RecordingLoader inner = new RecordingLoader();
        PrincipalLoader wrapped = new PrincipalLoaderPrimaryPinning.PrimaryPinnedPrincipalLoader(inner);

        assertThat(DatabaseRouting.isPrimaryForced()).isFalse();
        wrapped.load(UUID.randomUUID(), UUID.randomUUID());

        assertThat(inner.forcedDuringLoad).isTrue();
        assertThat(DatabaseRouting.isPrimaryForced()).as("the flag does not leak to the next request").isFalse();

        UUID user = UUID.randomUUID();
        wrapped.invalidate(user);
        assertThat(inner.invalidated).isEqualTo(user);
    }

    @Test
    @DisplayName("in a container, the wrapper sits outside the transactional proxy: forced before the transaction")
    void containerWrapsOutsideTheTransaction() {
        try (AnnotationConfigApplicationContext context = new AnnotationConfigApplicationContext(Wiring.class)) {
            PrincipalLoader loader = context.getBean(PrincipalLoader.class);
            assertThat(loader).isInstanceOf(PrincipalLoaderPrimaryPinning.PrimaryPinnedPrincipalLoader.class);

            loader.load(UUID.randomUUID(), UUID.randomUUID());

            PrincipalLoader delegate = ((PrincipalLoaderPrimaryPinning.PrimaryPinnedPrincipalLoader) loader).delegate();
            RecordingLoader inner = (RecordingLoader) org.springframework.aop.framework.AopProxyUtils
                    .getSingletonTarget(delegate);
            assertThat(inner).as("the transactional proxy is kept inside the wrapper").isNotNull();
            assertThat(inner.forcedDuringLoad).isTrue();
            assertThat(inner.transactionDuringLoad).as("the implementation's @Transactional still applies").isTrue();
            assertThat(inner.readOnlyDuringLoad).isTrue();
        }
    }

    @Test
    @DisplayName("wrapping is idempotent and leaves other beans alone")
    void idempotent() {
        PrincipalLoaderPrimaryPinning processor = new PrincipalLoaderPrimaryPinning();
        Object once = processor.postProcessAfterInitialization(new RecordingLoader(), "loader");
        assertThat(processor.postProcessAfterInitialization(once, "loader")).isSameAs(once);
        Object other = new Object();
        assertThat(processor.postProcessAfterInitialization(other, "other")).isSameAs(other);
    }
}
