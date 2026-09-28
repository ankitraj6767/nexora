package com.nexora.auth.domain;

import com.nexora.identity.api.PhoneNumber;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.outbound.SmsProperties;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * The controls in front of every text this module sends to a number somebody typed in: phone sign-in, phone-first
 * registration and phone password recovery.
 *
 * <p>One place, so the three flows cannot disagree about which countries are reachable
 * ({@code NEXORA_SMS_ALLOWED_PREFIXES}), how a send is metered, or how a number is keyed in the limiter. Every text is
 * billed, so the meters fail closed.
 */
@Component
public class SmsGate {

    private final AuthTexts texts;
    private final SmsProperties sms;
    private final RateLimiter rateLimiter;

    public SmsGate(AuthTexts texts, SmsProperties sms, RateLimiter rateLimiter) {
        this.texts = texts;
        this.sms = sms;
        this.rateLimiter = rateLimiter;
    }

    /** {@code NOT_IMPLEMENTED} when no SMS provider is configured, so the client can hide the phone options. */
    public void requireAvailable() {
        if (!texts.available()) {
            throw new NexoraException(ErrorCode.NOT_IMPLEMENTED, "Text messages aren't available here.");
        }
    }

    /** Refuses a number outside the configured prefix allow-list before anything is written or metered. */
    public PhoneNumber sendable(PhoneNumber phone) {
        if (!sms.allows(phone.e164())) {
            throw new NexoraException(ErrorCode.CONTACT_NOT_ACCEPTED,
                    "We can't send texts to numbers in that country yet.");
        }
        return phone;
    }

    /** Meters one text: per number and per IP, plus per account when one is known. */
    public void meterSend(PhoneNumber phone, ClientContext client, UUID userId) {
        List<RateLimiter.Bucket> buckets = new ArrayList<>(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.SMS_SEND_PER_NUMBER, RateLimiter.accountKey(numberKey(phone))),
                RateLimiter.Bucket.of(RateLimitPolicy.SMS_SEND_PER_IP, RateLimiter.ipKey(client.ipAddress()))));
        if (userId != null) {
            buckets.add(RateLimiter.Bucket.of(RateLimitPolicy.OTP_SEND, RateLimiter.accountKey(userId.toString())));
        }
        rateLimiter.consumeAllOrThrow(buckets);
    }

    /** Meters one code redemption against a number: per number and per IP. */
    public void meterVerify(PhoneNumber phone, ClientContext client) {
        rateLimiter.consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.OTP_VERIFY, RateLimiter.accountKey(numberKey(phone))),
                RateLimiter.Bucket.of(RateLimitPolicy.OTP_VERIFY, RateLimiter.ipKey(client.ipAddress()))));
    }

    /** The limiter key for a number: a digest, so Redis holds no phone numbers. */
    public static String numberKey(PhoneNumber phone) {
        return "tel:" + Hashing.toHex(Hashing.sha256(phone.e164())).substring(0, 32);
    }
}
