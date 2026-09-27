package com.nexora.security.domain;

import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.LinkReputation;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class LinkReputationServiceTest {

    @Test
    void aBlockedParentDomainBlocksEverySubdomain() {
        LinkReputation.Assessment result = LinkReputationService.decide(List.of("a.b.evil.test"),
                Map.of("evil.test", "BLOCKED"));
        assertThat(result.isBlocked()).isTrue();
        assertThat(result.blocked()).containsExactly("evil.test");
    }

    @Test
    void theMostSpecificEntryWins() {
        Map<String, String> list = Map.of("host.test", "BLOCKED", "docs.host.test", "ALLOWED");
        assertThat(LinkReputationService.decide(List.of("docs.host.test"), list).isBlocked()).isFalse();
        assertThat(LinkReputationService.decide(List.of("other.host.test"), list).isBlocked()).isTrue();
    }

    @Test
    void suspiciousIsReportedOnlyWhenNothingIsBlocked() {
        Map<String, String> list = Map.of("watch.test", "SUSPICIOUS", "bad.test", "BLOCKED");
        LinkReputation.Assessment onlySuspicious = LinkReputationService.decide(List.of("x.watch.test"), list);
        assertThat(onlySuspicious.isBlocked()).isFalse();
        assertThat(onlySuspicious.isSuspicious()).isTrue();

        LinkReputation.Assessment both = LinkReputationService.decide(List.of("watch.test", "bad.test"), list);
        assertThat(both.isBlocked()).isTrue();
        assertThat(both.isSuspicious()).as("the refusal is the whole answer").isFalse();
    }

    @Test
    void unlistedHostsAreClean() {
        assertThat(LinkReputationService.decide(List.of("fine.example"), Map.of("evil.test", "BLOCKED")))
                .isEqualTo(LinkReputation.Assessment.CLEAN);
    }

    @Test
    void staffEntriesAreStoredInTheSameCanonicalFormTheWritePathChecks() {
        assertThat(LinkReputationService.canonicalDomain("https://WWW.Evil.Test/path")).isEqualTo("evil.test");
        assertThat(LinkReputationService.canonicalDomain("Bücher.Example")).isEqualTo("xn--bcher-kva.example");
    }

    @Test
    void aBareSuffixIsRefused() {
        assertThatThrownBy(() -> LinkReputationService.canonicalDomain("com")).isInstanceOf(NexoraException.class);
        assertThatThrownBy(() -> LinkReputationService.canonicalDomain("")).isInstanceOf(NexoraException.class);
    }
}
