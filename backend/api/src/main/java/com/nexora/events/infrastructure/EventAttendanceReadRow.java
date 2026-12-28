package com.nexora.events.infrastructure;

import java.util.UUID;

/** Scalar snapshot of current event counters and the viewer's answer (null means no answer). */
public record EventAttendanceReadRow(UUID eventId, int goingCount, int interestedCount, String status) {
}
