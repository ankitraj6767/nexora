package com.nexora.auth.domain;

import org.junit.jupiter.api.Test;

import java.util.UUID;

import static com.nexora.auth.domain.DeviceChallengeIssuer.decide;
import static org.assertj.core.api.Assertions.assertThat;

/** The new-device verification policy ({@link DeviceChallengeIssuer#decide}). */
class DeviceChallengePolicyTest {

    private static final int THRESHOLD = 40;

    @Test
    void staffAreAlwaysChallengedOnAnUnrecognisedDevice() {
        assertThat(decide(true, "pwd", false, false, true, null, THRESHOLD))
                .isEqualTo(DeviceChallengeIssuer.Reason.STAFF_NEW_DEVICE);
        assertThat(decide(true, "pwd", false, false, true, 0, 101))
                .as("the user threshold does not apply to staff")
                .isEqualTo(DeviceChallengeIssuer.Reason.STAFF_NEW_DEVICE);
    }

    @Test
    void usersAreChallengedAtOrAboveTheThreshold() {
        assertThat(decide(true, "pwd", false, false, false, 39, THRESHOLD)).isNull();
        assertThat(decide(true, "pwd", false, false, false, 40, THRESHOLD))
                .isEqualTo(DeviceChallengeIssuer.Reason.RISK_NEW_DEVICE);
        assertThat(decide(true, "pwd", false, false, false, null, THRESHOLD))
                .as("no assessment is not evidence")
                .isNull();
    }

    @Test
    void aZeroThresholdChallengesEveryNewDeviceAndOneHundredAndOneNone() {
        assertThat(decide(true, "pwd", false, false, false, null, 0))
                .isEqualTo(DeviceChallengeIssuer.Reason.POLICY_NEW_DEVICE);
        assertThat(decide(true, "pwd", false, false, false, 100, 101)).isNull();
    }

    @Test
    void neverChallengesARecognisedDevice() {
        assertThat(decide(true, "pwd", false, true, true, 100, 0)).isNull();
    }

    @Test
    void mfaIsTheStrongerCheckAndReplacesThisOne() {
        assertThat(decide(true, "pwd", true, false, true, 100, 0)).isNull();
    }

    @Test
    void onlyPasswordSignInsAreChallenged() {
        assertThat(decide(true, "sms", false, false, true, 100, 0)).isNull();
        assertThat(decide(true, "oauth", false, false, true, 100, 0)).isNull();
    }

    @Test
    void theSwitchTurnsItOffForEverybody() {
        assertThat(decide(false, "pwd", false, false, true, 100, 0)).isNull();
    }

    @Test
    void codeHashesAreSaltedPerChallenge() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        assertThat(DeviceChallengeIssuer.codeHash(a, "123456")).isEqualTo(DeviceChallengeIssuer.codeHash(a, "123456"));
        assertThat(DeviceChallengeIssuer.codeHash(a, "123456")).isNotEqualTo(DeviceChallengeIssuer.codeHash(b, "123456"));
        assertThat(DeviceChallengeIssuer.codeHash(a, "123456")).isNotEqualTo(DeviceChallengeIssuer.codeHash(a, "123457"));
    }
}
