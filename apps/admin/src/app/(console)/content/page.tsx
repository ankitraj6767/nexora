import type { Metadata } from 'next';
import Link from 'next/link';
import { humanise, severityPill, shortId, timestamp } from '@/lib/format';
import { BROWSE_PARAMS, browseFromParams } from '@/lib/content-browse';
import { callerPermissions } from '@/lib/permissions';
import { param, read } from '@/lib/read';
import { isUuid } from '@/lib/validate';
import {
  CASE_TARGET_TYPES,
  LOOKUP_TARGET_TYPES,
  LIST_TARGET_TYPES,
  type LookupTargetType,
  type ReasonOption,
} from '@/lib/types';
import { Empty, ErrorState, NoAccess, Panel, ReadFailure } from '../Panel';
import { readCaseBrowse, TARGET_CASE_BROWSE_LIMIT } from '../cases/case-browse-read';
import { ContentBrowser } from './ContentBrowser';
import { ContentLookup } from './ContentLookup';
import { OpenCaseForm } from './OpenCaseForm';

export const metadata: Metadata = { title: 'Content lookup' };

/** `PROFILE` is what cases and labels store for an account; the server also accepts `USER`. */
function typeLabel(type: LookupTargetType): string {
  return type === 'PROFILE' ? 'Account (profile)' : humanise(type);
}

function isLookupType(value: string | undefined): value is LookupTargetType {
  return value !== undefined && (LOOKUP_TARGET_TYPES as readonly string[]).includes(value);
}

/**
 * Content lookup: one piece of content or one account, outside any case — and, with no target chosen,
 * the content browser (`ContentBrowser`, `GET /moderation/content/{type}`), whose rows link back here.
 *
 * <h2>Three independently-permissioned parts</h2>
 *   - The snapshot (`GET /moderation/content/{type}/{id}`, `posts:post:read:case` plus a justification
 *     header) is read on request by `ContentLookup`, never on page load — see that component.
 *   - Cases about the target (`GET /moderation/cases?targetType=&targetId=`, `moderation:case:read`) are
 *     server-rendered here and cursor-paged, because they need no justification and the id in the URL is
 *     not sensitive: it is what the reviewer pasted.
 *   - Opening a staff-raised case (`moderation:case:create`) is offered only to a caller whose roles confer
 *     it, derived by `callerPermissions`. The server still refuses anybody else.
 */
export default async function ContentPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const rawType = param(raw.targetType);
  const targetType = rawType === 'USER' ? 'PROFILE' : rawType;
  const targetId = param(raw.targetId);
  const cursor = param(raw.cursor);
  // The browser's tab and filters (never its reason or cursor); see `BROWSE_PARAMS`.
  const browse = browseFromParams(
    Object.fromEntries(Object.values(BROWSE_PARAMS).map((name) => [name, param(raw[name])])),
  );

  const typeInvalid = targetType !== undefined && !isLookupType(targetType);
  const idInvalid = targetId !== undefined && !isUuid(targetId);
  const target =
    isLookupType(targetType) && targetId !== undefined && isUuid(targetId)
      ? { type: targetType, id: targetId }
      : null;

  const caseListSupported =
    target !== null && (LIST_TARGET_TYPES as readonly string[]).includes(target.type);
  const caseCreationSupported =
    target !== null && (CASE_TARGET_TYPES as readonly string[]).includes(target.type);
  const [cases, permissions, reasons] = await Promise.all([
    target && caseListSupported
      ? readCaseBrowse(
          { targetType: target.type, targetId: target.id },
          cursor,
          TARGET_CASE_BROWSE_LIMIT,
        )
      : Promise.resolve(null),
    caseCreationSupported ? callerPermissions() : Promise.resolve(null),
    caseCreationSupported ? read<ReasonOption[]>('/api/v1/reports/reasons') : Promise.resolve(null),
  ]);

  return (
    <>
      <h1 className="mb-16 text-xl">Content lookup</h1>
      <Panel
        title="Find content"
        description="A post, comment, story, short video, media asset, page, community or account by id. Messages are never readable here."
      >
        <form method="GET" className="flex flex-wrap items-end gap-8 p-16">
          <div>
            <label htmlFor="targetType" className="nx-label">
              Target type
            </label>
            <select
              id="targetType"
              name="targetType"
              className="nx-input"
              defaultValue={isLookupType(targetType) ? targetType : ''}
              required
              aria-invalid={typeInvalid}
              aria-describedby={typeInvalid ? 'targetType-error' : undefined}
            >
              <option value="" disabled>
                Choose a type
              </option>
              {LOOKUP_TARGET_TYPES.map((value) => (
                <option key={value} value={value}>
                  {typeLabel(value)}
                </option>
              ))}
            </select>
            {typeInvalid ? (
              <p id="targetType-error" className="mt-4 text-xs text-danger">
                That type cannot be looked up here.
              </p>
            ) : null}
          </div>
          <div className="min-w-0 flex-1">
            <label htmlFor="targetId" className="nx-label">
              Target id
            </label>
            <input
              id="targetId"
              name="targetId"
              className="nx-input font-mono"
              defaultValue={targetId ?? ''}
              required
              aria-invalid={idInvalid}
              aria-describedby={idInvalid ? 'targetId-error' : undefined}
            />
            {idInvalid ? (
              <p id="targetId-error" className="mt-4 text-xs text-danger">
                That is not a valid id. Target ids are UUIDs.
              </p>
            ) : null}
          </div>
          <button type="submit" className="nx-btn-secondary">
            Look up
          </button>
        </form>
      </Panel>

      {target ? (
        <>
          <Panel
            title="Content"
            description={`${typeLabel(target.type)} ${target.id}. Read on request, with a reason; each read is audited.`}
          >
            {/* Keyed on the target, so a new lookup drops the previous snapshot from state. */}
            <ContentLookup
              key={`${target.type}/${target.id}`}
              targetType={target.type}
              targetId={target.id}
            />
          </Panel>

          <Panel
            title="Cases about this target"
            description="Available case metadata for this exact target, every status, newest first. Opening a case has separate current access checks. Reading this list is recorded in the audit trail."
          >
            {cases === null ? (
              <Empty>
                Media assets are lookup-only; no native case list exists for this target type. Use
                the associated content target for its cases.
              </Empty>
            ) : cases.status !== 'ok' ? (
              <ReadFailure result={cases} permission="moderation:case:read" />
            ) : cases.data.items.length === 0 ? (
              <Empty hint="Cases in specialist queues your roles do not admit, or in categories you have opted out of, are excluded by the server.">
                No visible cases about this target on this page.
              </Empty>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="nx-table">
                    <caption className="sr-only">Cases about this target</caption>
                    <thead>
                      <tr>
                        <th scope="col">Case</th>
                        <th scope="col">Reason</th>
                        <th scope="col">Severity</th>
                        <th scope="col">Status</th>
                        <th scope="col">Queue</th>
                        <th scope="col">SLA</th>
                        <th scope="col">Opened</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cases.data.items.map((summary) => {
                        const open = ['OPEN', 'IN_REVIEW', 'REOPENED'].includes(summary.status);
                        return (
                          <tr key={summary.caseId}>
                            <td>
                              <Link
                                href={`/cases/${summary.caseId}`}
                                prefetch={false}
                                className="nx-focusable rounded-sm text-accent-text underline"
                                title={summary.caseId}
                              >
                                {shortId(summary.caseId)}
                              </Link>
                            </td>
                            <td>{humanise(summary.reason)}</td>
                            <td>
                              <span className={severityPill(summary.severity)}>
                                {summary.severity}
                              </span>
                            </td>
                            <td>
                              {humanise(summary.status)}
                              {summary.escalated ? (
                                <span className="ml-4 text-xs text-text-subtle">escalated</span>
                              ) : null}
                            </td>
                            <td className="text-xs">{summary.queueName}</td>
                            <td
                              className={`text-xs ${open && summary.overdue ? 'text-danger' : ''}`}
                            >
                              {open
                                ? `${summary.overdue ? 'Overdue' : 'Due'} · ${timestamp(summary.slaDeadline)}`
                                : '—'}
                            </td>
                            <td className="text-xs">{timestamp(summary.createdAt)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            {cases !== null && cases.status !== 'forbidden' ? (
              <TargetCasePager
                type={target.type}
                id={target.id}
                cursor={cursor}
                next={cases.status === 'ok' ? cases.data.nextCursor : null}
              />
            ) : null}
          </Panel>

          <Panel
            title="Open a case"
            description="Raise this target for review without a user report. An existing open case is returned and your note is added to it."
          >
            {!(CASE_TARGET_TYPES as readonly string[]).includes(target.type) ? (
              <Empty hint="Short videos and media assets are looked up here, but a case is opened on the post they belong to — which is also what users report.">
                A case cannot be opened directly on a {humanise(target.type).toLowerCase()}.
              </Empty>
            ) : permissions === null ? (
              <Empty hint="Checking needs admin:user:read (your own role grants) and admin:permission:read (what each role confers).">
                Could not determine whether your roles include moderation:case:create, so the form
                is not offered.
              </Empty>
            ) : !permissions.has('moderation:case:create') ? (
              <NoAccess permission="moderation:case:create" />
            ) : reasons === null ? null : reasons.status !== 'ok' ? (
              <ErrorState
                message={
                  reasons.status === 'error'
                    ? reasons.message
                    : 'The reason list could not be loaded, so a case cannot be opened.'
                }
                requestId={reasons.status === 'error' ? reasons.requestId : undefined}
              />
            ) : (
              <OpenCaseForm
                key={`${target.type}/${target.id}`}
                targetType={target.type}
                targetId={target.id}
                reasons={[...reasons.data].sort(
                  (a, b) => Number(a.isCatchAll) - Number(b.isCatchAll),
                )}
              />
            )}
          </Panel>
        </>
      ) : (
        <>
          <Empty hint="Report and case rows link here with the target filled in.">
            Choose a type and paste an id to look something up, or browse below.
          </Empty>
          <Panel
            title="Browse content"
            description="Posts, comments, short videos, stories, pages and groups, newest first, in every audience and state. Metadata only: open a row to read it."
          >
            <ContentBrowser
              key={JSON.stringify([browse.type, browse.filters, browse.problem])}
              initialType={browse.type}
              initialFilters={browse.filters}
              initialUrlProblem={browse.problem}
            />
          </Panel>
        </>
      )}
    </>
  );
}

function TargetCasePager({
  type,
  id,
  cursor,
  next,
}: {
  type: string;
  id: string;
  cursor?: string;
  next: string | null;
}) {
  if (!cursor && !next) return null;
  const fields = (
    <>
      <input name="targetType" type="hidden" value={type} />
      <input name="targetId" type="hidden" value={id} />
    </>
  );
  return (
    <nav
      aria-label="Target case pagination"
      className="flex flex-wrap items-center gap-8 border-t border-border px-16 py-12"
    >
      {cursor ? (
        <form action="/content" method="get">
          {fields}
          <button type="submit" className="nx-btn-ghost">
            Back to the first page
          </button>
        </form>
      ) : null}
      {next ? (
        <form action="/content" method="get">
          {fields}
          <input type="hidden" name="cursor" value={next} />
          <button type="submit" className="nx-btn-secondary ml-auto">
            Next page
          </button>
        </form>
      ) : null}
    </nav>
  );
}
