import {
  lazy,
  memo,
  Suspense,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEventHandler,
  type KeyboardEventHandler,
} from 'react';
import { ArrowRightIcon, StopIcon } from '~/components/ui/inline-icons';
import { Button } from '@ui/Button';
import { KeyboardShortcut } from '@ui/KeyboardShortcut';
import { Spinner } from '@ui/Spinner';
import { authClient } from '~/lib/auth-client';
import { classNames } from '~/utils/classNames';
import { MAX_USER_MESSAGE_CHARACTERS } from 'cloudchef-agent/context-limits';
import { getMessageInputPrimaryActionLabel, useMessageInputController } from './useMessageInputController';
import { PromptPrefillContext } from './prompt-prefill';
import { adoptEarlyPrompt, PROMPT_TEXTAREA_CLASS } from './early-prompt';

const SessionCheckError = lazy(() =>
  import('~/components/SignInPrompt').then((module) => ({ default: module.SessionCheckError })),
);
const SignInDialog = lazy(() =>
  import('~/components/SignInPrompt').then((module) => ({ default: module.SignInDialog })),
);
const BuilderModelSelector = lazy(() =>
  import('./BuilderModelSelector.client').then((module) => ({ default: module.BuilderModelSelector })),
);
const NewModelsNotice = lazy(() =>
  import('./NewModelsNotice.client').then((module) => ({ default: module.NewModelsNotice })),
);
const ProjectChangesNotice = lazy(() =>
  import('./ProjectChangesNotice.client').then((module) => ({ default: module.ProjectChangesNotice })),
);

interface MessageInputProps {
  chatStarted: boolean;
  isStreaming: boolean;
  sendMessageInProgress: boolean;
  onStop: () => void;
  onSend: (message: string, onAccepted?: () => void) => Promise<boolean>;
  disabled: boolean;
  /** Whether a started chat has messages yet, which its placeholder follows. */
  hasMessages: boolean;
  /** What an empty, unstarted composer asks for, when the project already says what it is. */
  placeholder?: string;
}

export const MessageInput = memo(function MessageInput({
  chatStarted,
  isStreaming,
  sendMessageInProgress,
  onStop,
  onSend,
  disabled,
  hasMessages,
  placeholder: unstartedPlaceholder = 'Describe your app…',
}: MessageInputProps) {
  const prefillAllowed = useContext(PromptPrefillContext);
  const controller = useMessageInputController({
    isStreaming,
    onStop,
    onSend,
    prefillEnabled: !chatStarted && prefillAllowed,
    disabled,
  });
  const { authKind, input, primaryAction } = controller;
  const { data: session, error: sessionError } = authClient.useSession();
  const primaryActionLabel =
    primaryAction === 'sign-in' && session
      ? 'Choose where to build'
      : getMessageInputPrimaryActionLabel(primaryAction, isStreaming);
  const hasActiveSession = authKind === 'fullyLoggedIn';
  // The opening turn writes most of the application, so the model is chosen before it, not only once a chat
  // exists; a signed-out visitor has no model to run.
  const modelSelector = hasActiveSession && (
    <Suspense fallback={null}>
      <BuilderModelSelector disabled={disabled || isStreaming || sendMessageInProgress} />
    </Suspense>
  );
  const placeholder = chatStarted
    ? isStreaming
      ? 'Add guidance while CloudChef works…'
      : hasMessages
        ? 'What would you like to do next?'
        : 'Start this chat with a prompt…'
    : unstartedPlaceholder;
  const inputStatus = input.length > 3 ? <NewLineShortcut /> : null;
  const actions = (
    <>
      {chatStarted && authKind === 'unauthenticated' && (
        <Button variant="neutral" onClick={() => controller.signIn()} size="xs" className="text-xs font-normal">
          <span>{session ? 'Choose where to build' : 'Sign in'}</span>
        </Button>
      )}
      <Button
        // A closed composer still stops a running turn: only sending waits for it to open.
        disabled={
          (!isStreaming && (input.trim().length === 0 || disabled)) || authKind === 'loading' || sendMessageInProgress
        }
        tip={
          authKind === 'unauthenticated' ? (session ? 'Choose where to build first' : 'Sign in to continue') : undefined
        }
        onClick={controller.runPrimaryAction}
        size="xs"
        className={classNames('ml-1 h-8 min-w-8 rounded', !chatStarted ? 'cloudchef-message-input__send' : '')}
        aria-label={primaryActionLabel}
        // The icon follows the action: guidance typed while a turn runs is sent, not a stop.
        icon={
          sendMessageInProgress ? (
            <Spinner className="text-white" />
          ) : primaryAction === 'stop' ? (
            <StopIcon />
          ) : (
            <ArrowRightIcon />
          )
        }
      />
    </>
  );

  return (
    <>
      <div
        className={classNames(
          'relative z-20 mx-auto w-full transition-all',
          chatStarted ? 'max-w-none' : 'cloudchef-message-input--home max-w-none',
        )}
      >
        {/* In a chat the box sits at the bottom, so a notice above it moves nothing; on the home it goes below. */}
        {modelSelector && chatStarted ? (
          <Suspense fallback={null}>
            <NewModelsNotice />
          </Suspense>
        ) : null}
        {chatStarted ? (
          <Suspense fallback={null}>
            <ProjectChangesNotice />
          </Suspense>
        ) : null}
        <div
          className={classNames(
            'cloudchef-message-input__surface rounded-lg bg-bolt-elements-background-depth-1 shadow-panel',
            !chatStarted ? 'p-2' : '',
          )}
        >
          <div
            className={classNames(
              'cloudchef-message-input__editor relative border border-bolt-elements-borderColor transition-all has-[textarea:focus]:border-border-selected',
            )}
          >
            <PromptTextarea
              onKeyDown={controller.handleKeyDown}
              onChange={controller.handleChange}
              value={input}
              minHeight={44}
              maxHeight={chatStarted ? 200 : 160}
              placeholder={placeholder}
              disabled={disabled}
              onEarlyPrompt={controller.takeEarlyPrompt}
            />
            <div className="cloudchef-message-input__toolbar flex items-center gap-2 px-2 pb-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {modelSelector}
                <div className="hidden min-w-0 sm:block">{inputStatus}</div>
              </div>
              <div className="ml-auto flex items-center gap-1">{actions}</div>
            </div>
          </div>
        </div>
      </div>
      {modelSelector && !chatStarted ? (
        <Suspense fallback={null}>
          <NewModelsNotice placement="below" />
        </Suspense>
      ) : null}
      {authKind === 'unauthenticated' && !session && sessionError ? (
        <Suspense fallback={null}>
          <SessionCheckError className="mt-4 text-center" />
        </Suspense>
      ) : authKind === 'unauthenticated' ? (
        // Describing an app asks you to sign in on the way; this signs in without one.
        <div className="mt-4 flex justify-center">
          <Button variant="neutral" size="sm" onClick={() => controller.signIn()}>
            {session ? 'Choose where to build' : 'Sign in'}
          </Button>
        </div>
      ) : !chatStarted && authKind === 'loading' ? (
        <div className="mt-4 h-9" aria-hidden />
      ) : null}
      {controller.signInRequest ? (
        <Suspense fallback={null}>
          <SignInDialog continuePrompt={controller.signInRequest.continuePrompt} onClose={controller.closeSignIn} />
        </Suspense>
      ) : null}
    </>
  );
});

function PromptTextarea({
  onKeyDown,
  onChange,
  value,
  minHeight,
  maxHeight,
  placeholder,
  disabled,
  onEarlyPrompt,
}: {
  onKeyDown: KeyboardEventHandler<HTMLTextAreaElement>;
  onChange: ChangeEventHandler<HTMLTextAreaElement>;
  value: string;
  minHeight: number;
  maxHeight: number;
  placeholder: string;
  disabled: boolean;
  /** Given what was typed into the home's early box, which this box takes over with its caret and focus. */
  onEarlyPrompt?: (typed: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // Only as the box mounts: the early box was removed in this same commit.
  const onEarlyPromptRef = useRef(onEarlyPrompt);
  useLayoutEffect(() => {
    const typed = ref.current && onEarlyPromptRef.current ? adoptEarlyPrompt(ref.current) : null;
    if (typed) {
      onEarlyPromptRef.current?.(typed);
    }
  }, []);
  // The textarea grows with its text, so only the box around it ever scrolls, and only once the text is
  // taller than the box: an empty composer never shows a scrollbar. Sized in the commit, not after paint: sized
  // after paint, keys that arrived faster than the page drew them met a render still pending from this effect,
  // and React put the box back to the text from before the latest key, so a character was lost now and then.
  const [overflowing, setOverflowing] = useState(false);
  useLayoutEffect(() => {
    if (ref.current) {
      ref.current.style.height = 'auto';
      ref.current.style.height = `${ref.current.scrollHeight}px`;
      setOverflowing(ref.current.scrollHeight > maxHeight);
    }
  }, [value, maxHeight]);

  return (
    <div
      className={classNames('relative', overflowing ? 'cloudchef-prompt-scroll overflow-y-auto' : 'overflow-y-hidden')}
      style={{ minHeight, maxHeight }}
    >
      <textarea
        ref={ref}
        rows={1}
        className={classNames(PROMPT_TEXTAREA_CLASS, 'disabled:cursor-not-allowed disabled:opacity-50')}
        disabled={disabled}
        onKeyDown={onKeyDown}
        onChange={onChange}
        value={value}
        style={{ minHeight }}
        placeholder={placeholder}
        aria-label="Message to CloudChef"
        translate="no"
        data-gramm="false"
        maxLength={MAX_USER_MESSAGE_CHARACTERS}
      />
    </div>
  );
}

function NewLineShortcut() {
  return (
    <div className="text-xs text-content-tertiary">
      <KeyboardShortcut value={['Shift', 'Return']} className="mr-0.5 font-semibold" /> for new line
    </div>
  );
}
