package com.nexora.users.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.testing.InMemoryObjectStorage;
import com.nexora.testing.PropertiesFixture;
import com.nexora.users.api.AccountSecurity;
import com.nexora.users.infrastructure.DataRequestRepository;
import com.nexora.users.infrastructure.ExportPartStore;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.when;

/**
 * {@code POST /users/me/export/{id}/download?part=N}: one URL per part, and the single-part contract unchanged.
 */
@DisplayName("export part download")
class ExportPartDownloadTest {

    private static final Instant NOW = Instant.parse("2026-09-18T10:00:00Z");
    private static final UUID USER = Uuid7.generate();

    private final DataRequestRepository requests = Mockito.mock(DataRequestRepository.class);
    private final AccountSecurity security = Mockito.mock(AccountSecurity.class);
    private final ExportPartStore parts = Mockito.mock(ExportPartStore.class);
    private final AccountLifecycleService lifecycle = new AccountLifecycleService(requests,
            Mockito.mock(AccountDirectory.class), security, new InMemoryObjectStorage(), PropertiesFixture.defaults(),
            Clock.fixed(NOW, ZoneOffset.UTC), Mockito.mock(RateLimiter.class), parts,
            Mockito.mock(com.nexora.platform.event.DomainEventPublisher.class));

    private final DataRequestEntity request = DataRequestEntity.export(Uuid7.generate(), USER, NOW);
    private final NexoraPrincipal actor = new NexoraPrincipal(USER, Uuid7.generate(), Set.of(), Set.of(),
            NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T0, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
            Set.of("pwd"), null, null, "en", "IN");

    ExportPartDownloadTest() {
        when(security.confirmsPassword(USER, "pw")).thenReturn(true);
        when(requests.findOwnExport(request.getId(), USER)).thenReturn(Optional.of(request));
    }

    @Test
    @DisplayName("each part gets its own URL for its own object, and says how many parts there are")
    void perPartUrls() {
        String p1 = USER + "/" + request.getId() + "/export-part-001.zip";
        String p2 = USER + "/" + request.getId() + "/export-part-002.zip";
        request.recordExport(p1, new byte[]{1}, NOW.plus(Duration.ofDays(7)));
        when(parts.list(request.getId())).thenReturn(List.of(
                new ExportPartStore.StoredPart(1, p1, new byte[]{1}, 10),
                new ExportPartStore.StoredPart(2, p2, new byte[]{2}, 20)));

        AccountLifecycleService.ExportDownload second = lifecycle.downloadExport(actor, request.getId(), "pw", 2);

        assertThat(second.url()).contains(p2);
        assertThat(second.part()).isEqualTo(2);
        assertThat(second.partCount()).isEqualTo(2);
        assertThat(second.partBytes()).isEqualTo(20L);
        assertThat(second.manifestSha256()).isEqualTo("02");
    }

    @Test
    @DisplayName("without a part it is part 1, which for a pre-parts export is the whole archive")
    void singlePartContract() {
        String key = USER + "/" + request.getId() + "/export.zip";
        request.recordExport(key, new byte[]{9}, NOW.plus(Duration.ofDays(7)));
        when(parts.list(request.getId())).thenReturn(List.of());

        AccountLifecycleService.ExportDownload download = lifecycle.downloadExport(actor, request.getId(), "pw");

        assertThat(download.url()).contains(key);
        assertThat(download.part()).isEqualTo(1);
        assertThat(download.partCount()).isEqualTo(1);
        assertThat(download.manifestSha256()).isEqualTo("09");
    }

    @Test
    @DisplayName("a part the export does not have is NOT_FOUND")
    void unknownPart() {
        request.recordExport("k", new byte[]{1}, NOW.plus(Duration.ofDays(7)));
        when(parts.list(request.getId())).thenReturn(List.of());

        assertThatThrownBy(() -> lifecycle.downloadExport(actor, request.getId(), "pw", 2))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.NOT_FOUND));
    }

    @Test
    @DisplayName("the password is still checked for every part")
    void passwordPerPart() {
        assertThatThrownBy(() -> lifecycle.downloadExport(actor, request.getId(), "wrong", 1))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CREDENTIALS));
    }
}
