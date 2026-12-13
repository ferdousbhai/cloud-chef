import { useEffect, useState } from 'react';
import * as z from 'zod/mini';
import { Button } from '@ui/Button';
import { lazyToast } from '~/lib/lazy-toast';
import { getJson, messageOf, postJson } from '~/lib/json-request';
import { REPORT_REASON_LABELS, REPORT_REASONS, timeAgo } from '~/lib/showcase';

const itemSchema = z.object({
  postId: z.string(),
  commentId: z.nullable(z.string()),
  reports: z.array(
    z.object({
      id: z.string(),
      reason: z.enum(REPORT_REASONS),
      note: z.nullable(z.string()),
      automatic: z.boolean(),
      createdAt: z.number(),
    }),
  ),
  post: z.object({
    title: z.string(),
    path: z.nullable(z.string()),
    siteUrl: z.string(),
    status: z.string(),
    hiddenReason: z.nullable(z.string()),
    description: z.nullable(z.string()),
    author: z.object({
      id: z.string(),
      username: z.nullable(z.string()),
      name: z.string(),
      email: z.string(),
      paused: z.boolean(),
    }),
  }),
  comment: z.nullable(
    z.object({
      body: z.string(),
      status: z.string(),
      author: z.object({ username: z.nullable(z.string()), name: z.string() }),
    }),
  ),
});
type ReportedItem = z.infer<typeof itemSchema>;

/** `/reports`, for CloudChef's operators only: public projects and comments with open reports. */
export function Reports() {
  const [items, setItems] = useState<ReportedItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    getJson('/api/showcase/reports', z.object({ items: z.array(itemSchema) }), undefined, controller.signal)
      .then((answer) => setItems(answer.items))
      .catch((cause) => !controller.signal.aborted && setError(messageOf(cause, 'Reports couldn’t be loaded.')));
    return () => controller.abort();
  }, [attempt]);

  const decide = (item: ReportedItem, decision: 'dismiss' | 'remove' | 'pause_author') => {
    const key = `${item.postId}:${item.commentId ?? ''}`;
    setBusy(key);
    postJson('/api/showcase/reports/decide', { postId: item.postId, commentId: item.commentId, decision }, z.unknown())
      .then(() => {
        lazyToast.success(
          decision === 'dismiss' ? 'Dismissed.' : decision === 'remove' ? 'Taken down.' : 'Profile paused.',
        );
        setAttempt((count) => count + 1);
      })
      .catch((cause) => lazyToast.error(messageOf(cause, 'That didn’t go through.')))
      .finally(() => setBusy(null));
  };

  return (
    <main className="mx-auto grid w-full max-w-4xl gap-4 px-4 pb-16 pt-6 sm:pt-10">
      <div className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight text-content-primary">Reports</h1>
        <p className="text-sm text-content-secondary">
          Public projects and comments people reported. Three reports hold an item until an operator decides.
        </p>
      </div>
      {error ? <p className="text-sm text-content-error">{error}</p> : null}
      {items === null && !error ? (
        <p className="text-sm text-content-tertiary" role="status">
          Loading…
        </p>
      ) : null}
      {items?.length === 0 ? (
        <p className="py-12 text-center text-sm text-content-secondary">Nothing to look at.</p>
      ) : null}
      <ul className="grid gap-3">
        {items?.map((item) => {
          const key = `${item.postId}:${item.commentId ?? ''}`;
          return (
            <li key={key} className="showcase-card grid gap-2 p-4 text-sm">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-semibold text-content-primary">
                  {item.comment ? 'A comment on ' : ''}
                  {item.post.path ? <a href={item.post.path}>{item.post.title}</a> : item.post.title}
                </span>
                <span className="text-xs text-content-tertiary">
                  by {item.post.author.name} ({item.post.author.username ?? 'no username'}, {item.post.author.email})
                  {item.post.author.paused ? ' · profile paused' : ''}
                </span>
              </div>
              <p className="text-xs text-content-secondary">
                {item.post.status === 'hidden' && item.post.hiddenReason === 'reported' ? 'Held now. ' : ''}
                {item.comment?.status === 'held' ? 'Comment held now. ' : ''}
                {item.post.siteUrl ? (
                  <>
                    Live site:{' '}
                    <a href={item.post.siteUrl} target="_blank" rel="noopener noreferrer nofollow">
                      {item.post.siteUrl}
                    </a>
                  </>
                ) : (
                  'Stored as code'
                )}
              </p>
              {item.comment ? (
                <blockquote className="border-l-2 border-bolt-elements-borderColor pl-2 text-content-primary wrap-anywhere">
                  {item.comment.author.name}: {item.comment.body}
                </blockquote>
              ) : item.post.description ? (
                <blockquote className="border-l-2 border-bolt-elements-borderColor pl-2 text-content-secondary wrap-anywhere">
                  {item.post.description}
                </blockquote>
              ) : null}
              <ul className="grid gap-1 text-xs text-content-secondary">
                {item.reports.map((report) => (
                  <li key={report.id}>
                    <span className="font-medium text-content-primary">{REPORT_REASON_LABELS[report.reason]}</span>
                    {' · '}
                    {timeAgo(report.createdAt)}
                    {report.note ? <span className="wrap-anywhere">: {report.note}</span> : null}
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2 pt-1">
                <Button size="sm" variant="neutral" disabled={busy === key} onClick={() => decide(item, 'dismiss')}>
                  Dismiss
                </Button>
                <Button size="sm" variant="danger" disabled={busy === key} onClick={() => decide(item, 'remove')}>
                  {item.comment ? 'Remove comment' : 'Hide from public profile'}
                </Button>
                {item.post.author.paused ? null : (
                  <Button
                    size="sm"
                    variant="neutral"
                    disabled={busy === key}
                    onClick={() => decide(item, 'pause_author')}
                  >
                    Pause profile
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </main>
  );
}
