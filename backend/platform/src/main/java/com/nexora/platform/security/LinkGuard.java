package com.nexora.platform.security;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.signal.SecuritySignals;
import com.nexora.platform.security.signal.SignalType;
import com.nexora.platform.text.LinkHosts;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * The write-time link check for posts, comments and messages.
 *
 * <p>One component so the three surfaces cannot disagree about what a link is, how its host is normalised, what a
 * {@code BLOCKED} verdict does and which signal it leaves. Each caller runs {@link #check} on the text it is about
 * to store, <b>before</b> storing it:
 *
 * <ul>
 *   <li>A {@code BLOCKED} domain refuses the write with {@code 422 LINK_BLOCKED}, naming the domain in
 *       {@code error.meta.domain} so the composer can highlight it. The refusal is recorded as a
 *       {@link SignalType#BLOCKED_LINK} signal on the author: somebody repeatedly trying to post a blocked domain is
 *       the pattern the list exists to catch.</li>
 *   <li>A {@code SUSPICIOUS} domain is allowed and recorded as {@link SignalType#SUSPICIOUS_LINK}. The returned
 *       {@link Result#suspicious()} lets a caller carry the fact further — posts use it as a feed demotion
 *       input.</li>
 * </ul>
 *
 * <h2>Failure direction</h2>
 * If no {@link LinkReputation} is present, or the lookup throws, the write is <b>allowed</b>. A reputation list is a
 * spam control, and a spam control that takes the composer down when its table is slow converts a database blip into
 * a posting outage for everybody. The failure is logged and counted by the implementation.
 *
 * <h2>What counts as a link</h2>
 * Exactly what {@code LinearScanner} renders as one: {@code http://} and {@code https://} URLs. A bare
 * {@code evil.test} in prose is not rendered as a link and is not checked; making it clickable is what the list
 * guards against.
 */
@Component
public class LinkGuard {

    private static final Logger log = LoggerFactory.getLogger(LinkGuard.class);

    /** Checked per write. Beyond this the text is a link farm and the first ones are representative. */
    private static final int MAX_HOSTS_CHECKED = 20;

    private final ObjectProvider<LinkReputation> reputation;
    private final ObjectProvider<SecuritySignals> signals;

    public LinkGuard(ObjectProvider<LinkReputation> reputation, ObjectProvider<SecuritySignals> signals) {
        this.reputation = reputation;
        this.signals = signals;
    }

    /**
     * Checks the links in {@code text}, refusing the write on a blocked domain.
     *
     * @param surface  {@code post}, {@code comment} or {@code message}; recorded on the signal
     * @param authorId the account writing the text
     * @throws NexoraException {@code LINK_BLOCKED} when any link resolves to a blocked domain
     */
    public Result check(String text, String surface, UUID authorId) {
        Set<String> hosts = LinkHosts.hostsIn(text);
        if (hosts.isEmpty()) {
            return Result.NONE;
        }
        List<String> checked = hosts.stream().limit(MAX_HOSTS_CHECKED).toList();

        LinkReputation source = reputation.getIfAvailable();
        if (source == null) {
            return new Result(false, checked);
        }
        LinkReputation.Assessment assessment;
        try {
            assessment = source.assess(checked);
        } catch (RuntimeException e) {
            log.warn("Link reputation lookup failed; allowing the {} write: {}", surface, e.getMessage());
            return new Result(false, checked);
        }

        if (assessment.isBlocked()) {
            String domain = assessment.blocked().getFirst();
            record(SignalType.BLOCKED_LINK, authorId, 0.6, surface, domain);
            throw new NexoraException(ErrorCode.LINK_BLOCKED, ErrorCode.LINK_BLOCKED.defaultMessage(),
                    List.of(), Map.of("domain", domain), null);
        }
        if (assessment.isSuspicious()) {
            record(SignalType.SUSPICIOUS_LINK, authorId, 0.3, surface, assessment.suspicious().getFirst());
            return new Result(true, checked);
        }
        return new Result(false, checked);
    }

    private void record(SignalType type, UUID authorId, double score, String surface, String domain) {
        SecuritySignals sink = signals.getIfAvailable();
        if (sink == null || authorId == null) {
            return;
        }
        // Aggregated per author, domain and day: the tenth attempt at the same blocked domain is one row with
        // occurrences = 10, which is both what triage wants to read and what keeps the table bounded.
        String day = java.time.LocalDate.now(java.time.ZoneOffset.UTC).toString();
        sink.record(SecuritySignals.Signal.about(type, authorId, score, "link-guard",
                Map.of("surface", surface, "domain", domain),
                type.name() + ":" + authorId + ":" + domain + ":" + day));
    }

    /**
     * @param suspicious whether any link matched a SUSPICIOUS entry
     * @param hosts      the canonical hosts that were checked
     */
    public record Result(boolean suspicious, List<String> hosts) {
        public static final Result NONE = new Result(false, List.of());
    }
}
