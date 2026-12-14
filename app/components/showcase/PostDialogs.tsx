import { useState, type FormEvent } from 'react';
import { Button } from '@ui/Button';
import { Modal } from '@ui/Modal';
import { messageOf } from '~/lib/json-request';
import { reportProject } from '~/lib/showcase-api';
import { REPORT_REASON_LABELS, REPORT_REASONS, type ReportReason } from '~/lib/showcase';

const TEXTAREA_CLASS =
  'w-full resize-y rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-2.5 text-sm text-content-primary placeholder:text-content-tertiary focus:border-(--cc-accent) focus:outline-hidden';

function ErrorLine({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="text-sm text-content-error wrap-anywhere">
      {error}
    </p>
  ) : null;
}

/** "Report": flags an abusive public project or comment for CloudChef's operators. */
export function ReportDialog({
  projectId,
  commentId = null,
  onClose,
}: {
  projectId: string;
  commentId?: string | null;
  onClose: () => void;
}) {
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const what = commentId ? 'comment' : 'project';
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!reason) {
      return;
    }
    setSending(true);
    setError(null);
    try {
      await reportProject({ projectId, commentId, reason, note });
      setSent(true);
    } catch (cause) {
      setError(messageOf(cause, 'The report could not be sent. Try again.'));
    } finally {
      setSending(false);
    }
  };
  if (sent) {
    return (
      <Modal onClose={onClose} title="Thanks for telling us">
        <p className="text-sm text-content-secondary">
          GhostBuild looks at every report. If this {what} breaks the rules, it comes down and its owner is told.
        </p>
        <div className="mt-4 flex justify-end">
          <Button onClick={onClose}>Done</Button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal onClose={onClose} title={`Report this ${what}`}>
      <form className="grid gap-3" onSubmit={(event) => void submit(event)}>
        <fieldset className="grid gap-1">
          <legend className="mb-1.5 text-sm text-content-secondary">What’s wrong with it?</legend>
          {REPORT_REASONS.map((option) => (
            <label
              key={option}
              className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-2 text-sm text-content-primary hover:bg-bolt-elements-background-depth-2"
            >
              <input
                type="radio"
                name="reason"
                value={option}
                checked={reason === option}
                onChange={() => setReason(option)}
                className="accent-(--cc-accent)"
              />
              {REPORT_REASON_LABELS[option]}
            </label>
          ))}
        </fieldset>
        <label className="grid gap-1.5 text-sm">
          <span className="text-content-secondary">Anything else we should know? (optional)</span>
          <textarea
            className={TEXTAREA_CLASS}
            rows={3}
            maxLength={1000}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        <ErrorLine error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="neutral" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" loading={sending} disabled={!reason}>
            Report
          </Button>
        </div>
      </form>
    </Modal>
  );
}
