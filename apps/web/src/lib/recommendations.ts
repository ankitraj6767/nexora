import type { RecommendationView } from './types';

/**
 * Turning a recommendation's reason code into a sentence.
 *
 * <h2>An unrecognised code renders as nothing, never as itself</h2>
 * The server publishes a closed set (`RecommendationView.EXPLAINABLE_CODES`) and says explicitly that a client
 * receiving anything else must render no explanation. So the `default` branch here returns `undefined` rather
 * than a neutral phrase — and that is a different choice from `lib/communities.ts`, where an unknown visibility
 * becomes "Limited".
 *
 * The difference is worth stating because the two look inconsistent. A visibility badge with no text is a hole in
 * the layout where a fact belongs; a suggestion with no explanation is just a suggestion. Inventing a reason is
 * worse than omitting one, because the reason is the thing a person uses to decide whether the suggestion is
 * worth acting on — and a wrong reason teaches them to distrust all of them.
 *
 * <h2>`FALLBACK_POPULAR` is answered honestly</h2>
 * It means "nothing better was available". Dressing that up as "Popular right now" would be a small lie that
 * makes the whole surface less trustworthy, and the server went to the trouble of distinguishing it from
 * `TRENDING_NOW` precisely so a client could tell the truth here.
 */
export function reasonSentence(recommendation: RecommendationView): string | undefined {
  const detail = recommendation.reasonDetail;

  switch (recommendation.reasonCode) {
    case 'MUTUAL_FRIENDS':
      if (detail === undefined) {
        // The code arrived without the number it needs. Degraded rather than dropped: "You have friends in
        // common" is still true and still useful, and it is better than silence for a reason that is genuinely
        // the strongest signal on the page.
        return 'You have friends in common';
      }
      return detail === 1 ? '1 mutual friend' : `${detail} mutual friends`;
    case 'FOLLOWS_YOU':
      return 'Follows you';
    case 'SHARED_COMMUNITIES':
      if (detail === undefined) {
        return 'In communities you are in';
      }
      return detail === 1 ? 'In 1 community you are in' : `In ${detail} communities you are in`;
    case 'FRIENDS_ARE_MEMBERS':
      if (detail === undefined) {
        return 'People you follow are members';
      }
      return detail === 1
        ? '1 person you follow is a member'
        : `${detail} people you follow are members`;
    case 'MATCHES_INTEREST':
      return 'Matches your interests';
    case 'POPULAR_IN_CATEGORY':
      return 'Popular in this category';
    case 'ENGAGED_BY_FOLLOWING':
      if (detail === undefined) {
        return 'People you follow engaged with this';
      }
      return detail === 1
        ? '1 person you follow engaged with this'
        : `${detail} people you follow engaged with this`;
    case 'TRENDING_NOW':
      return 'Rising quickly right now';
    case 'FALLBACK_POPULAR':
      // Named as a fallback, deliberately. See the note above.
      return 'Popular, but not tailored to you';
    default:
      return undefined;
  }
}

/**
 * Whether a set of suggestions is worth rendering as a section.
 *
 * `FALLBACK_POPULAR` means the recommender had nothing better, so a section made entirely of fallbacks is a
 * section with no signal in it. Hiding it is not hiding a failure — it is the difference between an honest empty
 * Discover page and one padded with arbitrary suggestions, which is the reason the server distinguishes that code
 * at all.
 *
 * A *mixed* set is kept whole. Dropping the fallbacks out of it would reorder the list against the server's
 * ranking, and the fallbacks are labelled as such anyway.
 */
export function worthShowing(
  recommendations: readonly Pick<RecommendationView, 'reasonCode'>[],
): boolean {
  if (recommendations.length === 0) {
    return false;
  }
  return recommendations.some((recommendation) => recommendation.reasonCode !== 'FALLBACK_POPULAR');
}

/** Global posts and trends neither create nor replace viewer-specific graph suggestions. */
export function hasConfirmedEmptyGraphSuggestions(
  people: readonly Pick<RecommendationView, 'reasonCode'>[] | null,
  creators: readonly Pick<RecommendationView, 'reasonCode'>[] | null,
  communities: readonly Pick<RecommendationView, 'reasonCode'>[] | null,
): boolean {
  // An unavailable section is not evidence of an empty graph.
  return [people, creators, communities].every((list) => list !== null && !worthShowing(list));
}
