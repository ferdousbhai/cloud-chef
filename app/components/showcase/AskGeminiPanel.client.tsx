import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircledIcon,
  Cross2Icon,
  ExclamationTriangleIcon,
  ExternalLinkIcon,
  MagicWandIcon,
  RocketIcon,
} from '@radix-ui/react-icons';
import { Button } from '@ui/Button';
import { Spinner } from '@ui/Spinner';
import { TextInput } from '@ui/TextInput';
import {
  aiProviderLabel,
  completeOpenRouterPkceIfPresent,
  maskApiKey,
  startOpenRouterPkce,
  useBrowserAiConnection,
} from '~/lib/ai-connection.client';
import {
  discardProjectAiEdit,
  loadProjectAiEdit,
  publishProjectAiEdit,
  startProjectAiEdit,
  type ProjectAiEdit,
} from '~/lib/cloudflare/projects.client';
import { messageOf } from '~/lib/json-request';
import { lazyToast } from '~/lib/lazy-toast';

const POLL_MS = 2_500;

/**
 * Sara's "Ask Gemini" experience right on her app page:
 * - Connects her own Gemini 4 Neon account via 1-click OpenRouter OAuth PKCE or a Google AI Studio key, kept
 *   strictly in this browser (CloudChef never stores API keys).
 * - Lets her describe any change in plain English, streams live plain-English progress, renders an interactive
 *   live preview when ready, and lets her Publish live, Ask for a tweak, or Discard with one click.
 */
export function AskGeminiPanel({
  projectId,
  projectName,
  onClose,
  onPublished,
}: {
  projectId: string;
  projectName: string;
  onClose?: () => void;
  onPublished?: () => void;
}) {
  const { connection, save, clear } = useBrowserAiConnection();
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [googleKey, setGoogleKey] = useState('');
  const [connectingPkce, setConnectingPkce] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [tweak, setTweak] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [edit, setEdit] = useState<ProjectAiEdit | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Complete an OpenRouter OAuth PKCE callback if the user just returned from authorizing OpenRouter.
  useEffect(() => {
    void completeOpenRouterPkceIfPresent().then((result) => {
      if (result.status === 'connected') {
        lazyToast.success('Connected to OpenRouter (Gemini 4 Neon) in this browser.');
      } else if (result.status === 'error') {
        setError(result.message);
      }
    });
  }, []);

  // Load any active or preview-ready edit for this project when opening the panel.
  const refreshEdit = useCallback(
    (editId?: string | null, signal?: AbortSignal) =>
      loadProjectAiEdit(projectId, editId, signal)
        .then((loaded) => {
          if (!signal?.aborted) {
            setEdit(loaded && loaded.state !== 'discarded' ? loaded : null);
          }
          return loaded;
        })
        .catch(() => null),
    [projectId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void refreshEdit(null, controller.signal);
    return () => controller.abort();
  }, [refreshEdit]);

  const polling = edit !== null && (edit.state === 'running' || edit.state === 'building_preview');
  const activeEditId = edit?.editId ?? null;
  useEffect(() => {
    if (!polling || !activeEditId) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      void refreshEdit(activeEditId);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [polling, activeEditId, refreshEdit]);

  const connectOpenRouter = async () => {
    setConnectingPkce(true);
    setError(null);
    try {
      await startOpenRouterPkce();
    } catch {
      setError('Could not open OpenRouter sign-in. Try again.');
      setConnectingPkce(false);
    }
  };

  const saveGoogleKey = (event: FormEvent) => {
    event.preventDefault();
    const cleaned = googleKey.trim();
    if (cleaned.length < 8) {
      setError('Paste a valid Google AI Studio key.');
      return;
    }
    save({ provider: 'google', apiKey: cleaned });
    setGoogleKey('');
    setShowKeyForm(false);
    setError(null);
    lazyToast.success('Saved Google AI Studio key in this browser.');
  };

  const sendEdit = async (text: string, branch?: string) => {
    if (!connection) {
      return;
    }
    const cleaned = text.trim();
    if (!cleaned) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const payload = branch
        ? { prompt: cleaned, provider: connection.provider, apiKey: connection.apiKey, branch }
        : { prompt: cleaned, provider: connection.provider, apiKey: connection.apiKey };
      const started = await startProjectAiEdit(projectId, payload);
      setEdit(started);
      setPrompt('');
      setTweak('');
    } catch (cause) {
      setError(messageOf(cause, 'Could not start Gemini. Try again.'));
    } finally {
      setSubmitting(false);
    }
  };

  const publishLive = async () => {
    if (!edit) {
      return;
    }
    setPublishing(true);
    setError(null);
    try {
      const updated = await publishProjectAiEdit(projectId, edit.editId);
      setEdit(updated);
      lazyToast.success('Publishing your changes live!');
      onPublished?.();
    } catch (cause) {
      setError(messageOf(cause, 'Could not publish this preview. Try again.'));
    } finally {
      setPublishing(false);
    }
  };

  const discardPreview = async () => {
    if (!edit) {
      return;
    }
    setDiscarding(true);
    setError(null);
    try {
      await discardProjectAiEdit(projectId, edit.editId);
      setEdit(null);
      lazyToast.success('Preview discarded.');
    } catch (cause) {
      setError(messageOf(cause, 'Could not discard this preview.'));
    } finally {
      setDiscarding(false);
    }
  };

  return (
    <section
      className="showcase-card mb-5 grid gap-4 border-(--cc-accent)/40 p-4 sm:p-5"
      aria-label={`Ask Gemini to update ${projectName}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MagicWandIcon className="size-4 text-content-primary" aria-hidden />
          <h2 className="text-sm font-semibold text-content-primary">Ask Gemini</h2>
          <span className="rounded-full bg-bolt-elements-background-depth-2 px-2 py-0.5 text-[11px] font-medium text-content-secondary">
            Gemini 4 Neon
          </span>
        </div>
        <div className="flex items-center gap-2">
          {connection ? (
            <button
              type="button"
              className="text-xs text-content-tertiary hover:text-content-primary hover:underline"
              onClick={() => {
                clear();
                setShowKeyForm(false);
              }}
            >
              Disconnect ({maskApiKey(connection.apiKey)})
            </button>
          ) : null}
          {onClose ? (
            <Button size="xs" variant="subtle" icon={<Cross2Icon />} aria-label="Close Ask Gemini" onClick={onClose} />
          ) : null}
        </div>
      </div>

      {!connection ? (
        <div className="grid gap-3 text-sm">
          <p className="text-content-secondary">
            Connect your own Gemini 4 Neon account to describe changes in plain English and preview them before going
            live.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" size="sm" loading={connectingPkce} onClick={() => void connectOpenRouter()}>
              Connect with OpenRouter
            </Button>
            <Button variant="neutral" size="sm" onClick={() => setShowKeyForm((open) => !open)}>
              {showKeyForm ? 'Hide key input' : 'Use Google AI Studio key'}
            </Button>
          </div>
          {showKeyForm ? (
            <form className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]" onSubmit={saveGoogleKey}>
              <TextInput
                type="password"
                aria-label="Google AI Studio API key"
                placeholder="Paste your Google AI Studio key (AIza…)"
                value={googleKey}
                autoComplete="off"
                className="font-mono text-xs"
                onChange={(event) => setGoogleKey(event.target.value)}
              />
              <Button type="submit" size="xs" variant="neutral" disabled={googleKey.trim().length < 8}>
                Save in browser
              </Button>
              <p className="text-xs text-content-tertiary sm:col-span-2">
                Get a paid-tier key at{' '}
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noreferrer"
                  className="text-content-link hover:underline"
                >
                  aistudio.google.com/apikey
                </a>
                .
              </p>
            </form>
          ) : null}
          <p className="text-xs text-content-tertiary">
            Your key stays only in this browser — CloudChef never saves it on our servers.
          </p>
        </div>
      ) : polling && edit ? (
        <div className="grid gap-2 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-4 text-sm">
          <p className="flex items-center gap-2 font-medium text-content-primary" role="status">
            <Spinner />
            {edit.stepLabel}
          </p>
          <p className="text-xs text-content-secondary">
            Gemini is testing your change safely in a preview — your live site won’t change until you click Publish
            live.
          </p>
        </div>
      ) : edit?.state === 'ready' ? (
        <div className="grid gap-3 text-sm">
          <div className="grid gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-3">
            <p className="flex items-center gap-1.5 font-medium text-content-primary">
              <CheckCircledIcon className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden />
              {edit.changedFiles.length > 0 ? 'Preview ready' : 'All set'}
            </p>
            {edit.summary ? <p className="text-xs text-content-secondary">{edit.summary}</p> : null}
            {edit.changedFiles.length > 0 ? (
              <p className="text-xs text-content-tertiary">
                {edit.changedFiles.length} {edit.changedFiles.length === 1 ? 'file' : 'files'} updated
              </p>
            ) : null}
          </div>

          {edit.previewUrl ? (
            <div className="grid gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-content-secondary">Live preview (only you see this)</span>
                <a
                  href={edit.previewUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-content-link hover:underline"
                >
                  Open preview
                  <ExternalLinkIcon className="size-3" aria-hidden />
                </a>
              </div>
              <div className="h-[min(52dvh,420px)] overflow-hidden rounded-lg border border-bolt-elements-borderColor bg-white">
                <iframe
                  src={edit.previewUrl}
                  title={`Preview of ${projectName}`}
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
                  className="size-full border-0"
                />
              </div>
            </div>
          ) : null}

          {edit.changedFiles.length > 0 && edit.commit ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  icon={<RocketIcon />}
                  loading={publishing}
                  disabled={discarding || submitting}
                  onClick={() => void publishLive()}
                >
                  Publish live
                </Button>
                <Button
                  variant="subtle"
                  size="sm"
                  loading={discarding}
                  disabled={publishing || submitting}
                  onClick={() => void discardPreview()}
                >
                  Discard
                </Button>
              </div>
              <form
                className="flex flex-wrap items-center gap-2 border-t border-bolt-elements-borderColor pt-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void sendEdit(tweak, edit.branch);
                }}
              >
                <TextInput
                  aria-label="Ask for a tweak"
                  placeholder="Want a tweak before publishing? Describe it here…"
                  value={tweak}
                  disabled={submitting || publishing}
                  className="min-w-[220px] flex-1 text-xs"
                  onChange={(event) => setTweak(event.target.value)}
                />
                <Button type="submit" size="xs" variant="neutral" loading={submitting} disabled={!tweak.trim()}>
                  Ask for tweak
                </Button>
              </form>
            </>
          ) : (
            <div>
              <Button size="xs" variant="neutral" onClick={() => setEdit(null)}>
                Ask something else
              </Button>
            </div>
          )}
        </div>
      ) : edit?.state === 'published' ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs">
          <p className="text-content-primary">
            <span className="font-medium">Publishing live now.</span> Your site updates in about a minute — and you can
            always undo in the Versions tab.
          </p>
          <Button size="xs" variant="neutral" onClick={() => setEdit(null)}>
            Make another change
          </Button>
        </div>
      ) : (
        <form
          className="grid gap-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            void sendEdit(prompt);
          }}
        >
          {edit?.state === 'failed' && edit.error ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-red-500/35 bg-red-500/10 p-3 text-xs text-content-primary"
            >
              <ExclamationTriangleIcon className="mt-0.5 size-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden />
              <p>{edit.error}</p>
            </div>
          ) : null}
          <textarea
            rows={3}
            maxLength={4_000}
            aria-label="Describe the change you want Gemini to make"
            placeholder="Describe what you’d like to change — e.g. “Update my headline to Spring Retreat 2027 and add a new testimonial from Emma.”"
            value={prompt}
            disabled={submitting}
            onChange={(event) => setPrompt(event.target.value)}
            className="w-full resize-y rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-2.5 text-sm text-content-primary placeholder:text-content-tertiary focus:border-(--cc-accent) focus:outline-hidden"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-content-tertiary">
              Using {aiProviderLabel(connection.provider)} · preview first, nothing goes live until you approve
            </span>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              icon={<MagicWandIcon />}
              loading={submitting}
              disabled={!prompt.trim()}
            >
              Create preview
            </Button>
          </div>
        </form>
      )}

      {error ? (
        <p role="alert" className="text-xs text-bolt-elements-icon-error">
          {error}
        </p>
      ) : null}
    </section>
  );
}
