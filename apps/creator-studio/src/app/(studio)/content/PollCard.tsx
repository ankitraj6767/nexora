import type { PollRead } from './poll-read';
/** Studio is a read-only overview. Native disclosure remains authoritative. */
export function PollCard({ poll }: { poll: PollRead }) {
  if (poll.status === 'unavailable')
    return <p className="mt-8 text-sm text-text-muted">Poll details could not be confirmed.</p>;
  const { summary: p } = poll;
  return (
    <section
      aria-label="Poll overview"
      className="mt-8 space-y-8 rounded-md border border-border p-12"
    >
      <p className="text-xs font-medium text-text-muted">
        Poll · {p.multipleChoice ? 'Multiple choices' : 'Single choice'}
      </p>
      {p.question ? <p className="break-words font-medium text-text">{p.question}</p> : null}
      <ul className="space-y-4" aria-label="Poll options">
        {p.options.map((option, index) => (
          <li
            key={index}
            className="flex items-center justify-between gap-8 rounded border border-border px-8 py-4"
          >
            <span className="break-words text-sm">{option.label}</span>
            {p.resultsVisible && option.count !== undefined ? (
              <span className="shrink-0 text-sm text-text-muted">
                {option.count.toLocaleString('en')} {option.count === 1 ? 'vote' : 'votes'}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {!p.resultsVisible ? (
        <p className="text-xs text-text-muted">
          Option vote counts are withheld until you vote or voting closes.
        </p>
      ) : null}
      <p className="text-sm text-text-muted">
        {p.totalVotes.toLocaleString('en')} {p.totalVotes === 1 ? 'voter' : 'voters'} ·{' '}
        {p.closed ? 'Closed when read' : 'Open when read'}
      </p>
      <p className="text-xs text-text-muted">
        {p.closed ? 'Closed at' : 'Closes at'}{' '}
        <time dateTime={p.closesAt}>{p.closesAt.slice(0, 16).replace('T', ' ')} UTC</time>
      </p>
    </section>
  );
}
