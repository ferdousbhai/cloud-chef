import { lazy, memo, Suspense, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import { IconButton } from '~/components/ui/IconButton';
import { PanelHeaderButton } from '~/components/ui/PanelHeaderButton';
import { Slider, type SliderOption } from '~/components/ui/Slider';
import type { WorkbenchViewType } from '~/lib/stores/workbench.client';
import { classNames } from '~/utils/classNames';
import { EditorPanel } from './EditorPanel';
import { WorkspaceFilesNotice } from './WorkspaceFilesNotice';
import { Cross2Icon, ReloadIcon } from '@radix-ui/react-icons';
import { useWorkbenchController } from './useWorkbenchController';
import { useStore } from '@nanostores/react';
import { workbenchStore } from '~/lib/stores/workbench.client';
import { useWorkspaceSwipe } from '~/lib/hooks/useWorkspaceSwipe';

/** `--workbench-width` is a CSS custom property, which `CSSProperties` alone cannot express. */
const smallViewportWorkbenchStyle: CSSProperties & Record<`--${string}`, string> = {
  '--workbench-width': '100vw',
};

interface WorkbenchProps {
  isStreaming?: boolean;
  /**
   * Opened before the chat started (a GitHub project's code), when the header has no surface switcher
   * yet: the workbench then offers its own close button on every viewport.
   */
  beforeChatStarted?: boolean;
}

const Preview = lazy(() => import('./Preview').then((module) => ({ default: module.Preview })));
const TerminalPanel = lazy(() =>
  import('./TerminalPanel.client').then((module) => ({ default: module.TerminalPanel })),
);
const sliderOptions: SliderOption<WorkbenchViewType>[] = [
  {
    value: 'code',
    text: 'Code',
  },
  {
    value: 'preview',
    text: 'Preview',
  },
  {
    value: 'terminal',
    text: 'Terminal',
  },
];

export const Workbench = memo(function Workbench({ isStreaming, beforeChatStarted }: WorkbenchProps) {
  const showWorkbench = useStore(workbenchStore.showWorkbench);
  // Mounted the first time it is shown, and kept mounted after.
  const [hasMountedWorkbench, setHasMountedWorkbench] = useState(showWorkbench);
  if (showWorkbench && !hasMountedWorkbench) {
    setHasMountedWorkbench(true);
  }

  if (!hasMountedWorkbench) {
    return null;
  }

  return <ReadyWorkbench isStreaming={isStreaming} beforeChatStarted={beforeChatStarted} />;
});

function ReadyWorkbench({ isStreaming, beforeChatStarted }: Pick<WorkbenchProps, 'isStreaming' | 'beforeChatStarted'>) {
  const controller = useWorkbenchController(isStreaming);
  const [previewReloadKey, setPreviewReloadKey] = useState(0);
  const workspaceFiles = useStore(workbenchStore.workspaceFiles);
  const hasFiles = Object.values(controller.files).some((dirent) => dirent?.type === 'file');

  return (
    <WorkbenchFrame
      visible={controller.showWorkbench}
      selectedView={controller.selectedView}
      setSelectedView={controller.setSelectedView}
      isSmallViewport={controller.isSmallViewport}
      closable={!controller.isSmallViewport || Boolean(beforeChatStarted)}
      onClose={controller.close}
      headerActions={
        controller.selectedView === 'code' ? (
          controller.conversationClosed ? null : (
            <PanelHeaderButton
              className="mr-1 text-sm"
              title="Save current file"
              disabled={!controller.currentDocument || isStreaming}
              onClick={() => void controller.onFileSave()}
            >
              Save
            </PanelHeaderButton>
          )
        ) : (
          <IconButton
            icon={<ReloadIcon />}
            title="Reload preview frame"
            disabled={!controller.linkedSite}
            onClick={() => setPreviewReloadKey((value) => value + 1)}
          />
        )
      }
    >
      <>
        <View {...slidingPosition({ view: 'code', selectedView: controller.selectedView })}>
          <div className="relative size-full">
            <WorkspaceFilesNotice status={workspaceFiles} hasFiles={hasFiles} />
            <EditorPanel
              projectId={controller.projectId}
              editorDocument={controller.currentDocument}
              isStreaming={isStreaming}
              readOnly={controller.conversationClosed}
              scrollToDocAppend={controller.scrollToDocAppend}
              selectedFile={controller.selectedFile}
              files={controller.files}
              unsavedFiles={controller.unsavedFiles}
              onFileSelect={controller.onFileSelect}
              onEditorScroll={controller.onEditorScroll}
              onEditorWheel={controller.onEditorWheel}
              onEditorChange={controller.onEditorChange}
              onFileSave={controller.onFileSave}
              onFileReset={controller.onFileReset}
            />
          </div>
        </View>
        <View {...slidingPosition({ view: 'preview', selectedView: controller.selectedView })}>
          {controller.hasLoadedPreview ? (
            <Suspense fallback={null}>
              <Preview site={controller.linkedSite} reloadKey={previewReloadKey} />
            </Suspense>
          ) : (
            <div />
          )}
        </View>
        <View {...slidingPosition({ view: 'terminal', selectedView: controller.selectedView })}>
          {controller.hasLoadedTerminal ? (
            <Suspense fallback={null}>
              <TerminalPanel workspaceId={controller.projectId} />
            </Suspense>
          ) : (
            <div />
          )}
        </View>
      </>
    </WorkbenchFrame>
  );
}

function WorkbenchFrame({
  visible,
  selectedView,
  setSelectedView,
  isSmallViewport,
  closable,
  onClose,
  headerActions,
  children,
}: {
  visible: boolean;
  selectedView: WorkbenchViewType;
  setSelectedView: (view: WorkbenchViewType) => void;
  isSmallViewport: boolean;
  closable: boolean;
  onClose: () => void;
  headerActions?: ReactNode;
  children: ReactNode;
}) {
  const workspaceSwipe = useWorkspaceSwipe(isSmallViewport);
  const frameStyle: CSSProperties & Record<`--${string}`, string> = isSmallViewport
    ? { ...smallViewportWorkbenchStyle, width: visible ? 'var(--workbench-width)' : 0 }
    : { width: visible ? 'var(--workbench-width)' : 0 };
  return (
    <div
      className={classNames(
        'z-workbench transition-[width] duration-200 bolt-ease-cubic-bezier motion-reduce:transition-none',
        {
          'pointer-events-none': !visible,
        },
      )}
      style={frameStyle}
      role="complementary"
      aria-label="Project workbench"
      aria-hidden={!visible}
      inert={!visible}
    >
      <div
        style={isSmallViewport ? { transform: visible ? 'translateX(0%)' : 'translateX(100%)' } : undefined}
        className={classNames(
          'fixed z-0 transition-[left,width,transform] duration-200 bolt-ease-cubic-bezier motion-reduce:transition-none',
          {
            invisible: !visible && !isSmallViewport,
            'inset-x-0 top-(--header-height) bottom-0 w-full': isSmallViewport,
            'left-(--workbench-left) top-[calc(var(--header-height)+0.5rem)] bottom-2 w-(--workbench-inner-width)':
              !isSmallViewport,
          },
        )}
      >
        <div className={classNames('absolute inset-0', { 'px-2': !isSmallViewport })}>
          <div
            className={classNames('relative flex h-full flex-col overflow-hidden bg-bolt-elements-background-depth-2', {
              'rounded-lg border border-border-transparent shadow-panel': !isSmallViewport,
            })}
          >
            <div
              className={classNames('flex items-center border-b border-border-transparent', {
                'relative min-h-11 justify-end px-2 py-1 touch-pan-y touch-pinch-zoom': isSmallViewport,
                'px-2 py-1': !isSmallViewport,
              })}
              {...(isSmallViewport ? workspaceSwipe : {})}
            >
              {isSmallViewport && (
                <div
                  className="pointer-events-none absolute top-1.5 left-1/2 h-1 w-8 -translate-x-1/2 rounded-full bg-bolt-elements-borderColor"
                  aria-hidden
                />
              )}
              {!isSmallViewport && (
                <>
                  <Slider selected={selectedView} options={sliderOptions} setSelected={setSelectedView} />
                  <div className="ml-auto" />
                </>
              )}
              <div className={classNames({ 'ml-auto': isSmallViewport })}>{headerActions}</div>
              {closable && (
                <IconButton icon={<Cross2Icon />} className="-mr-1" title="Close workbench" onClick={onClose} />
              )}
            </div>
            <div className="relative flex-1 overflow-hidden">
              <div className="size-full">{children}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

interface ViewProps {
  children: ReactElement;
  style: CSSProperties;
  'aria-hidden': boolean;
  inert: boolean;
}

const View = memo(function View({ children, ...props }: ViewProps) {
  return (
    <div
      className="absolute inset-0 transition-transform duration-300 bolt-ease-cubic-bezier motion-reduce:transition-none"
      {...props}
    >
      {children}
    </div>
  );
});

function slidingPosition({ view, selectedView }: { view: WorkbenchViewType; selectedView: WorkbenchViewType }) {
  const tabsInOrder: WorkbenchViewType[] = ['code', 'preview', 'terminal'];

  const viewIndex = tabsInOrder.indexOf(view);
  const selectedViewIndex = tabsInOrder.indexOf(selectedView);

  return {
    style: { transform: `translateX(${(viewIndex - selectedViewIndex) * 100}%)` },
    'aria-hidden': view !== selectedView,
    inert: view !== selectedView,
  } satisfies Partial<ViewProps>;
}
