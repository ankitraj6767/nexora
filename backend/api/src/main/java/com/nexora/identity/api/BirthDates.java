package com.nexora.identity.api;

import java.time.LocalDate;
import java.util.Optional;
import java.util.UUID;

/**
 * The one read of a date of birth outside {@code identity}, for the profile's birthday (V1074).
 *
 * <p>Separate from {@link AccountDirectory} on purpose: {@code Account} carries the age band — the derived fact every
 * other caller needs — and never the date. This port exists so the date is read only where a person has chosen to
 * show their birthday, and a grep for it finds every such place. The caller decides visibility
 * ({@code privacy.profile.birthday_visibility}, never for a minor); this port decides nothing.
 */
public interface BirthDates {

    /** The date given at signup; empty for an unknown account or one registered before the date was collected. */
    Optional<LocalDate> birthDateOf(UUID userId);
}
