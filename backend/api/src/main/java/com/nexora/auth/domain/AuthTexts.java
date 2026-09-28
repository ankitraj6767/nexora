package com.nexora.auth.domain;

import com.nexora.platform.outbound.SmsSender;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.util.Map;

/**
 * The two texts authentication sends. Each carries a code and nothing about the account — no handle, no name —
 * because a text is readable on a lock screen by whoever is holding the phone.
 */
@Component
public class AuthTexts {

    private final SmsSender sms;

    public AuthTexts(SmsSender sms) {
        this.sms = sms;
    }

    public boolean available() {
        return sms.available();
    }

    public String providerName() {
        return sms.providerName();
    }

    /** The code that proves a number belongs to the person adding it. */
    public void sendPhoneVerificationCode(String e164, String code, Duration validFor, String locale) {
        sms.send(new SmsSender.SmsMessage(e164, "auth.phone-verification",
                Map.of("code", code, "validForMinutes", String.valueOf(validFor.toMinutes())), locale));
    }

    /** The code that signs somebody in. */
    public void sendSignInCode(String e164, String code, Duration validFor, String locale) {
        sms.send(new SmsSender.SmsMessage(e164, "auth.phone-sign-in",
                Map.of("code", code, "validForMinutes", String.valueOf(validFor.toMinutes())), locale));
    }

    /** The new-device sign-in code, for an account with no email address to send it to. */
    /**
     * The code that proves a number during phone-first registration. Template {@code auth.phone-registration}, which
     * ships with the auth module ({@code backend/api/src/main/resources/sms/}) rather than in platform.
     */
    public void sendRegistrationCode(String e164, String code, Duration validFor, String locale) {
        sms.send(new SmsSender.SmsMessage(e164, "auth.phone-registration",
                Map.of("code", code, "validForMinutes", String.valueOf(validFor.toMinutes())), locale));
    }

    /** The code that resets a password by phone. Template {@code auth.phone-password-reset}, alongside the above. */
    public void sendPasswordResetCode(String e164, String code, Duration validFor, String locale) {
        sms.send(new SmsSender.SmsMessage(e164, "auth.phone-password-reset",
                Map.of("code", code, "validForMinutes", String.valueOf(validFor.toMinutes())), locale));
    }

    public void sendDeviceVerificationCode(String e164, String code, Duration validFor, String locale) {
        sms.send(new SmsSender.SmsMessage(e164, "auth.device-verification",
                Map.of("code", code, "validForMinutes", String.valueOf(validFor.toMinutes())), locale));
    }
}
