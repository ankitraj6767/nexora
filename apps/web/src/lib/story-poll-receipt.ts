import type { StoryPollResults } from './types';

/** The server's story poll vocabulary: two to four distinct, nonblank answers in fixed order. */
export function validStoryPollOptions(options: unknown): options is string[] {
  return (
    Array.isArray(options) &&
    options.length >= 2 &&
    options.length <= 4 &&
    options.every((option: unknown) => typeof option === 'string' && option.trim() !== '') &&
    new Set(options).size === options.length
  );
}

/** Never invent a zero tally or render a tally the current viewer is not entitled to see. */
export function readStoryPoll(
  value: StoryPollResults | null | undefined,
  expectedOptions: unknown,
  isAuthor: boolean,
): StoryPollResults | null {
  if (
    !value ||
    !validStoryPollOptions(expectedOptions) ||
    !validStoryPollOptions(value.options) ||
    value.options.length !== expectedOptions.length ||
    value.options.some((option, index) => option !== expectedOptions[index]) ||
    typeof value.canVote !== 'boolean'
  )
    return null;
  const vote = value.viewerVote ?? null;
  if (vote !== null && (!Number.isInteger(vote) || vote < 0 || vote >= value.options.length))
    return null;
  if ((isAuthor && vote !== null) || (value.canVote && (isAuthor || vote !== null))) return null;
  const disclosed = isAuthor || vote !== null;
  if (!disclosed) {
    if (value.counts != null || value.totalVotes != null) return null;
    return {
      options: value.options,
      canVote: value.canVote,
      viewerVote: null,
      counts: null,
      totalVotes: null,
    };
  }
  if (
    !Array.isArray(value.counts) ||
    value.counts.length !== value.options.length ||
    value.counts.some((count) => !Number.isSafeInteger(count) || count < 0) ||
    typeof value.totalVotes !== 'number' ||
    !Number.isSafeInteger(value.totalVotes) ||
    value.totalVotes < 0 ||
    value.counts.reduce((sum, count) => sum + count, 0) !== value.totalVotes ||
    (vote !== null && (value.counts[vote] ?? 0) < 1)
  )
    return null;
  return {
    options: value.options,
    counts: value.counts,
    totalVotes: value.totalVotes,
    viewerVote: vote,
    canVote: false,
  };
}

/** A vote is acknowledged only when the requested answer is the actual caller's returned vote. */
export function confirmedStoryPollVote(
  value: StoryPollResults | null | undefined,
  expectedOptions: unknown,
  optionIndex: number,
): StoryPollResults | null {
  const read = readStoryPoll(value, expectedOptions, false);
  return read?.viewerVote === optionIndex && !read.canVote && read.counts && read.totalVotes != null
    ? read
    : null;
}
