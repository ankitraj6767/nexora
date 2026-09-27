package com.nexora.identity.api;

import com.nexora.platform.error.NexoraException;

import java.util.regex.Pattern;

/**
 * A phone number in E.164 form ({@code +<country><number>}, at most 15 digits).
 *
 * <p>The one normalisation rule for phone numbers, owned by {@code identity} for the same reason the email folding
 * rule is: {@code auth} hashes the number to key a one-time code and {@code identity} hashes it to look up the
 * account, and two copies of the rule would drift until a code sent to one form could not be redeemed for the other.
 *
 * <p>Deliberately strict. Spaces, hyphens, dots and brackets are removed and a leading {@code 00} becomes {@code +};
 * anything else — no country code, letters, an extension — is refused rather than guessed at. Guessing a country
 * code is how a code gets texted to a stranger in a different country.
 */
public record PhoneNumber(String e164) {

    private static final Pattern E164 = Pattern.compile("^\\+[1-9][0-9]{6,14}$");
    private static final Pattern DECORATION = Pattern.compile("[\\s\\-().\\u00A0]");

    public PhoneNumber {
        if (e164 == null || !E164.matcher(e164).matches()) {
            throw new IllegalArgumentException("not E.164");
        }
    }

    /**
     * @throws NexoraException {@code VALIDATION_FAILED} on {@code field} when the input is not a full international
     *         number
     */
    public static PhoneNumber parse(String raw, String field) {
        String value = raw == null ? "" : DECORATION.matcher(raw.strip()).replaceAll("");
        if (value.startsWith("00")) {
            value = "+" + value.substring(2);
        }
        if (!E164.matcher(value).matches()) {
            throw NexoraException.validation(field, "INVALID_PHONE",
                    "Enter the full number with the country code, like +91 98765 43210.");
        }
        return new PhoneNumber(value);
    }

    /** The last {@code count} digits, for "the number ending in 10". */
    public String lastDigits(int count) {
        return e164.substring(Math.max(1, e164.length() - count));
    }

    /** {@code +91••••••3210}: enough for the owner to recognise it, not a number a shoulder-surfer can dial. */
    public String masked() {
        int visibleTail = 4;
        int visibleHead = Math.min(3, e164.length() - visibleTail);
        return e164.substring(0, visibleHead)
                + "•".repeat(Math.max(0, e164.length() - visibleHead - visibleTail))
                + e164.substring(e164.length() - visibleTail);
    }

    /** Never prints the number. */
    @Override
    public String toString() {
        return "PhoneNumber[" + masked() + "]";
    }
}
