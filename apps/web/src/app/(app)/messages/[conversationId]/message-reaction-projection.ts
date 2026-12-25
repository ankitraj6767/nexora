export type ReactionProjection = { count: number; own: string | null };
export type ReactionSnapshot = {
  previous: ReactionProjection[];
  receipt: ReactionProjection;
};

function same(a: ReactionProjection, b: ReactionProjection) {
  return a.count === b.count && a.own === b.own;
}

/** Known pre-mutation and intermediate confirmed projections may arrive late in Flight.
 * Retire on acknowledgment or genuine changed authorized source; never revive a retired receipt. */
export function resolveReactionProjection(
  source: ReactionProjection,
  snapshot: ReactionSnapshot | null,
): { shown: ReactionProjection; retire: boolean } {
  if (!snapshot) return { shown: source, retire: false };
  if (
    same(source, snapshot.receipt) ||
    !snapshot.previous.some((previous) => same(source, previous))
  ) {
    return { shown: source, retire: true };
  }
  return { shown: snapshot.receipt, retire: false };
}
