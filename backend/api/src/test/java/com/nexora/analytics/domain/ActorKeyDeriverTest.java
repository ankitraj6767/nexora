package com.nexora.analytics.domain;

import com.nexora.analytics.infrastructure.ActorKeyLinkStore;
import com.nexora.platform.config.SecretString;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.id.Uuid7;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("analytics: versioned actor-key derivation and linkage")
class ActorKeyDeriverTest {

    private static final String LEGACY = "unit_test_only_analytics_salt_32_bytes__";
    private static final String V2 = "unit_test_only_analytics_salt_v2_32_bytes_";
    private static final String V3 = "unit_test_only_analytics_salt_v3_32_bytes_";

    private static AnalyticsSaltProperties salts(Integer active, AnalyticsSaltProperties.Salt... extra) {
        return new AnalyticsSaltProperties(List.of(extra), active);
    }

    private static AnalyticsSaltProperties.Salt salt(int version, String value) {
        return new AnalyticsSaltProperties.Salt(version, SecretString.of(value));
    }

    @Test
    @DisplayName("the single-salt deployment is version 1 and derives exactly what it always did")
    void legacyIsVersionOne() {
        ActorKeyDeriver deriver = new ActorKeyDeriver(PropertiesFixture.defaults());
        UUID user = Uuid7.generate();

        assertThat(deriver.activeVersion()).isEqualTo(1);
        assertThat(deriver.transitionVersions()).isEmpty();
        assertThat(deriver.deriveFor(user)).isEqualTo(Hashing.hmacSha256(LEGACY, user.toString()));
    }

    @Test
    @DisplayName("with version 2 active, new keys use it and version 1 is in transition")
    void rotated() {
        ActorKeyDeriver deriver = new ActorKeyDeriver(PropertiesFixture.defaults(), salts(2, salt(2, V2)));
        UUID user = Uuid7.generate();

        assertThat(deriver.derive(user).version()).isEqualTo(2);
        assertThat(deriver.derive(user).key()).isEqualTo(Hashing.hmacSha256(V2, user.toString()));
        assertThat(deriver.transitionVersions()).containsExactly(1);
        assertThat(deriver.allKeysFor(user)).extracting(ActorKeyDeriver.ActorKey::version).containsExactly(1, 2);
        assertThat(deriver.deriveUnder(1, user).key()).isNotEqualTo(deriver.deriveUnder(2, user).key());
    }

    @Test
    @DisplayName("configuration mistakes fail at startup, not at the first event")
    void refusesBadConfiguration() {
        var props = PropertiesFixture.defaults();
        assertThatThrownBy(() -> new ActorKeyDeriver(props, salts(3, salt(2, V2))))
                .hasMessageContaining("active-version is 3");
        assertThatThrownBy(() -> new ActorKeyDeriver(props, salts(2, salt(2, LEGACY))))
                .hasMessageContaining("share one salt");
        assertThatThrownBy(() -> new ActorKeyDeriver(props, salts(1, salt(1, V2))))
                .hasMessageContaining("two different salts");
        assertThatThrownBy(() -> new ActorKeyDeriver(props, salts(2, salt(2, " "))))
                .hasMessageContaining("has no salt");
        assertThatThrownBy(() -> new ActorKeyDeriver(props, salts(1, salt(0, V2))))
                .hasMessageContaining("out of range");
    }

    @Test
    @DisplayName("listing version 1 with the legacy salt is accepted, not a conflict")
    void explicitLegacyEntry() {
        ActorKeyDeriver deriver = new ActorKeyDeriver(PropertiesFixture.defaults(),
                salts(2, salt(1, LEGACY), salt(2, V2)));
        assertThat(deriver.transitionVersions()).containsExactly(1);
    }

    @Test
    @DisplayName("the actor key's toString never carries the key")
    void noKeyInToString() {
        var key = new ActorKeyDeriver(PropertiesFixture.defaults()).derive(Uuid7.generate());
        assertThat(key.toString()).isEqualTo("ActorKey[version=1]");
    }

    @Test
    @DisplayName("linker: nothing outside a window; one link per transition version; cached after that")
    void linker() {
        ActorKeyLinkStore store = Mockito.mock(ActorKeyLinkStore.class);
        when(store.link(anyInt(), any(), anyInt(), any())).thenReturn(true);
        UUID user = Uuid7.generate();

        assertThat(new ActorKeyLinker(new ActorKeyDeriver(PropertiesFixture.defaults()), store)
                .ensureLinked(user)).isZero();
        verify(store, never()).link(anyInt(), any(), anyInt(), any());

        ActorKeyDeriver threeVersions = new ActorKeyDeriver(PropertiesFixture.defaults(),
                salts(3, salt(2, V2), salt(3, V3)));
        ActorKeyLinker linker = new ActorKeyLinker(threeVersions, store);
        assertThat(linker.ensureLinked(user)).isEqualTo(2);
        assertThat(linker.ensureLinked(user)).isZero();

        verify(store, times(1)).link(eq(1), eq(threeVersions.deriveUnder(1, user).key()),
                eq(3), eq(threeVersions.deriveUnder(3, user).key()));
        verify(store, times(1)).link(eq(2), eq(threeVersions.deriveUnder(2, user).key()),
                eq(3), eq(threeVersions.deriveUnder(3, user).key()));
    }
}
