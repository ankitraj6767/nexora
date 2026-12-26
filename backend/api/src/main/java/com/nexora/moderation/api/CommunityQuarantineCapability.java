package com.nexora.moderation.api;

/** Availability of issuing new community quarantine decisions; existing redress is independent. */
public interface CommunityQuarantineCapability {
    boolean available();
}
