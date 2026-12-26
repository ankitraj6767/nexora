-- Preserve the highest allocated citation from this migration forward. Deleted
-- historical positions cannot be reconstructed; retain all surviving IDs/order.
ALTER TABLE communities_community
    ADD COLUMN rule_number_high_water integer NOT NULL DEFAULT 0,
    ADD CONSTRAINT communities_rule_highwater_valid
        CHECK (rule_number_high_water BETWEEN 0 AND 32767);

UPDATE communities_community c
   SET rule_number_high_water = maxima.highest
  FROM (SELECT community_id, MAX(sort_order)::integer AS highest
          FROM communities_rule
         WHERE sort_order > 0
         GROUP BY community_id) maxima
 WHERE c.id = maxima.community_id;
