import { useEffect, useState, type FormEvent } from 'react';
import { MagicWandIcon } from '@radix-ui/react-icons';
import { Button } from '@ui/Button';
import { TextInput } from '@ui/TextInput';
import {
  aiProviderLabel,
  completeOpenRouterPkceIfPresent,
  maskApiKey,
  startOpenRouterPkce,
  useBrowserAiConnection,
} from '~/lib/ai-connection.client';
import { lazyToast } from '~/lib/lazy-toast';

/**
 * Browser-local AI connection card in Settings (`#ai`). Lets a user connect OpenRouter (1-click OAuth PKCE) or save
 * a Google AI Studio key strictly in this browser so Ask Gemini runs Gemini 4 Neon on their own account without
 * CloudChef ever storing API keys.
 */
export function AiAccountCard() {
  const { connection, save, clear } = useBrowserAiConnection();
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [googleKey, setGoogleKey] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void completeOpenRouterPkceIfPresent().then((result) => {
      if (result.status === 'connected') {
        lazyToast.success('Connected to OpenRouter (Gemini 4 Neon) in this browser.');
      } else if (result.status === 'error') {
        setError(result.message);
      }
    });
  }, []);

  const connectOpenRouter = async () => {
    setConnecting(true);
    setError(null);
    try {
      await startOpenRouterPkce(`${window.location.origin}/settings#ai`);
    } catch {
      setError('Could not open OpenRouter sign-in. Try again.');
      setConnecting(false);
    }
  };

  const saveKey = (event: FormEvent) => {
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

  return (
    <section
      id="ai"
      aria-labelledby="settings-ai-heading"
      className="grid gap-3 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-4"
    >
      <div className="flex items-center gap-2">
        <MagicWandIcon className="size-4 text-content-secondary" aria-hidden />
        <h2 id="settings-ai-heading" className="text-sm font-semibold text-content-primary">
          Gemini 4 Neon (this browser)
        </h2>
      </div>
      <p className="text-xs text-content-secondary">
        Connect Gemini 4 Neon to edit apps from CloudChef with live previews. OpenRouter lets you sign in with Google in
        one click; saved only in this browser, never on CloudChef’s servers.
      </p>

      {connection ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-3 py-2 text-xs">
          <div className="grid gap-0.5">
            <span className="font-medium text-content-primary">{aiProviderLabel(connection.provider)}</span>
            <span className="font-mono text-content-tertiary">{maskApiKey(connection.apiKey)}</span>
          </div>
          <Button
            size="xs"
            variant="neutral"
            onClick={() => {
              clear();
              lazyToast.success('Removed AI key from this browser.');
            }}
          >
            Disconnect
          </Button>
        </div>
      ) : (
        <div className="grid gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="xs" variant="primary" loading={connecting} onClick={() => void connectOpenRouter()}>
              Connect with OpenRouter
            </Button>
            <Button size="xs" variant="neutral" onClick={() => setShowKeyForm((open) => !open)}>
              {showKeyForm ? 'Hide key input' : 'Use Google AI Studio key'}
            </Button>
          </div>
          {showKeyForm ? (
            <form className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]" onSubmit={saveKey}>
              <TextInput
                type="password"
                aria-label="Google AI Studio API key"
                placeholder="AIza…"
                value={googleKey}
                autoComplete="off"
                className="font-mono text-xs"
                onChange={(event) => setGoogleKey(event.target.value)}
              />
              <Button type="submit" size="xs" variant="neutral" disabled={googleKey.trim().length < 8}>
                Save in browser
              </Button>
            </form>
          ) : null}
        </div>
      )}

      {error ? (
        <p role="alert" className="text-xs text-bolt-elements-icon-error">
          {error}
        </p>
      ) : null}
    </section>
  );
}
