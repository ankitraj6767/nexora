package com.nexora.shortvideo.api;

/**
 * The watch telemetry vocabulary.
 *
 * <p>Mirrors {@code shortvideo_watch_event_valid} exactly. Brief §18 lists the signals a recommendation model
 * will eventually need; these are recorded now so that when a model is justified there is real data, and so
 * that in the meantime nothing has to claim one exists.
 *
 * <h2>Quarter-marks rather than a single duration</h2>
 * A lone "watched 4200 ms" cannot distinguish a viewer who watched the first four seconds of a sixty-second
 * video from one who watched a four-second video twice. Quarter-marks make the shape of a watch legible with
 * five small rows instead of one ambiguous number, and they are what every video analytics surface in the
 * product is defined in terms of ({@code EVENT_SCHEMA.md}).
 */
public enum WatchEventType {

    /** The item entered the viewport. Not a view — see {@link #START}. */
    IMPRESSION,

    /** Playback began. This is what increments {@code view_count}. */
    START,

    P25,
    P50,
    P75,

    /** Playback reached the end. Increments {@code completion_count}. */
    COMPLETE,

    /** Playback looped. Increments {@code replay_count}, and is the strongest positive signal available. */
    REPLAY,

    /**
     * The viewer scrolled away before the end.
     *
     * <p>Recorded because it is the only negative signal the surface produces, and brief §47 requires
     * counter-metrics: a ranking change that raises watch time while doubling the skip rate is invisible
     * without it.
     */
    SKIP,

    /**
     * Playback stalled waiting for data.
     *
     * <p>A quality signal rather than an interest signal. Kept apart from {@link #SKIP} because a rebuffer
     * followed by a skip says the network failed, not that the video was bad — conflating them would teach a
     * future model to demote videos that are merely large.
     */
    REBUFFER;

    /** Whether this event advances a denormalised counter on the item. */
    public boolean isCounted() {
        return this == START || this == COMPLETE || this == REPLAY;
    }
}
