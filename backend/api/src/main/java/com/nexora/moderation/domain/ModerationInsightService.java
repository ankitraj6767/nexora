package com.nexora.moderation.domain;

import com.nexora.moderation.api.ReportReason;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.posts.api.DuplicateClusters;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Two read-only console views that sit beside the queues: near-duplicate clusters and the policy in force.
 *
 * <h2>Duplicate clusters</h2>
 * {@code DUPLICATE_CONTENT} signals are per author; a coordinated campaign is many authors sharing one body. This
 * groups recent posts by SimHash so the reviewer sees the campaign as one row, then drills into its members and
 * opens a case on any of them through the ordinary staff-case route. Ids, counts and times only: reading a member's
 * body goes through the justified, audited content lookup. Every listing is itself audited, like the report browser.
 *
 * <h2>Policy</h2>
 * The taxonomy each reason routes by (severity, SLA, containment, escalation) and the triage weights, for the version
 * in force and any named version. Reviewers are judged against this document, so they are entitled to read it;
 * writing it stays with {@code moderation:policy:write}, which has no HTTP route yet — a new version is an insert,
 * reviewed like a migration.
 */
@Service
public class ModerationInsightService {

    static final int DEFAULT_WINDOW_HOURS = 24;
    static final int DEFAULT_MIN_AUTHORS = 3;
    static final int MAX_CLUSTERS = 100;
    static final int MAX_MEMBERS = 200;

    private final DuplicateClusters duplicates;
    private final PolicyCatalogue policies;
    private final AuditRecorder audit;
    private final Clock clock;

    public ModerationInsightService(DuplicateClusters duplicates, PolicyCatalogue policies, AuditRecorder audit,
                                    Clock clock) {
        this.duplicates = duplicates;
        this.policies = policies;
        this.audit = audit;
        this.clock = clock;
    }

    @Transactional
    public ClusterPage clusters(NexoraPrincipal viewer, Integer windowHours, Integer minAuthors, Integer limit) {
        int hours = window(windowHours);
        int authors = minAuthors == null ? DEFAULT_MIN_AUTHORS : minAuthors;
        if (authors < 2 || authors > 1000) {
            throw NexoraException.validation("minAuthors", "OUT_OF_RANGE",
                    "minAuthors is between 2 and 1000: a cluster of one account is not a cluster.");
        }
        int capped = limit == null ? 50 : Math.clamp(limit, 1, MAX_CLUSTERS);
        Instant since = clock.instant().minus(Duration.ofHours(hours));
        List<DuplicateClusters.Cluster> clusters = duplicates.clusters(since, authors, capped);
        record(viewer, "moderation.duplicates.listed", Map.of(
                "windowHours", hours, "minAuthors", authors, "returned", clusters.size()));
        return new ClusterPage(since, hours, authors, clusters);
    }

    @Transactional
    public MemberPage members(NexoraPrincipal viewer, String simhash, Integer windowHours, Integer limit) {
        long hash;
        try {
            hash = Long.parseLong(simhash);
        } catch (NumberFormatException e) {
            throw NexoraException.validation("simhash", "INVALID", "simhash is the decimal value from the cluster list.");
        }
        int hours = window(windowHours);
        int capped = limit == null ? 100 : Math.clamp(limit, 1, MAX_MEMBERS);
        Instant since = clock.instant().minus(Duration.ofHours(hours));
        List<DuplicateClusters.Member> members = duplicates.members(hash, since, capped);
        record(viewer, "moderation.duplicates.members.listed", Map.of(
                "simhash", simhash, "windowHours", hours, "returned", members.size()));
        return new MemberPage(simhash, since, members,
                (int) members.stream().map(DuplicateClusters.Member::authorId).distinct().count());
    }

    @Transactional(readOnly = true)
    public PolicyView policy(Integer version) {
        PolicyCatalogue.Policy policy;
        try {
            policy = version == null ? policies.inForce() : policies.version(version);
        } catch (IllegalStateException e) {
            // PolicyCatalogue.version throws for a version that does not exist; for a browse that is a 404.
            throw NexoraException.notFound(com.nexora.platform.error.ErrorCode.NOT_FOUND);
        }
        List<ReasonView> reasons = new ArrayList<>();
        for (ReportReason reason : ReportReason.values()) {
            PolicyCatalogue.ReasonPolicy rule = policy.of(reason);
            reasons.add(new ReasonView(reason.name(), rule.severity(), rule.sla().toMinutes(), rule.autoAction(),
                    rule.escalation(), rule.queueName()));
        }
        reasons.sort(Comparator.comparingInt(ReasonView::severity).reversed()
                .thenComparing(ReasonView::reason));
        return new PolicyView(policy.version(), policy.effectiveFrom(), policy.effectiveTo(), reasons,
                new LinkedHashMap<>(policy.triageWeights()));
    }

    private static int window(Integer windowHours) {
        int hours = windowHours == null ? DEFAULT_WINDOW_HOURS : windowHours;
        if (hours < 1 || hours > DuplicateClusters.MAX_WINDOW_HOURS) {
            throw NexoraException.validation("windowHours", "OUT_OF_RANGE",
                    "windowHours is between 1 and %d.".formatted(DuplicateClusters.MAX_WINDOW_HOURS));
        }
        return hours;
    }

    private void record(NexoraPrincipal viewer, String action, Map<String, Object> after) {
        audit.record(AuditRecorder.Entry.write(viewer, action, null, null, null, null, Map.of(),
                new LinkedHashMap<>(after)));
    }

    public record ClusterPage(Instant since, int windowHours, int minAuthors,
                              List<DuplicateClusters.Cluster> clusters) {
    }

    public record MemberPage(String simhash, Instant since, List<DuplicateClusters.Member> members,
                             int distinctAuthors) {
    }

    /** @param queue the queue a report with this reason is routed to under this version */
    public record ReasonView(String reason, int severity, long slaMinutes, String autoAction, String escalation,
                             String queue) {
    }

    public record PolicyView(int version, Instant effectiveFrom, Instant effectiveTo, List<ReasonView> reasons,
                             Map<String, Integer> triageWeights) {
    }
}
