package com.nexora.events.infrastructure;

import com.nexora.events.domain.EventEntity;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Current event-row serialization for an already authorized attendance mutation. */
@Repository
public class EventMutationStore {
    private final EntityManager entityManager;

    public EventMutationStore(EntityManagerFactory factory) {
        this.entityManager = SharedEntityManagerCreator.createSharedEntityManager(factory);
    }

    /**
     * Lock this exact event without conflicting with legitimate attendee foreign-key key shares,
     * then explicitly refresh the preflight's managed entity. A second repository read alone may
     * return the stale first-level instance after another transaction rescheduled or closed it.
     * The caller must already have passed the normal visibility gate and recheck it after refresh.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean lockAndRefresh(EventEntity event) {
        boolean locked = !entityManager.createNativeQuery("""
                SELECT id FROM events_event WHERE id = :id FOR NO KEY UPDATE
                """).setParameter("id", event.getId()).getResultList().isEmpty();
        if (locked) {
            entityManager.refresh(event);
        }
        return locked;
    }
}
