import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { lazyToast } from '~/lib/lazy-toast';
import {
  CheckIcon,
  CopyIcon,
  CounterClockwiseClockIcon,
  DesktopIcon,
  DownloadIcon,
  EyeOpenIcon,
  GitHubLogoIcon,
  LockClosedIcon,
  LockOpen1Icon,
  PersonIcon,
  PlusIcon,
  TrashIcon,
  UploadIcon,
} from '~/components/ui/inline-icons';
import { Button, buttonClassNames } from '@ui/Button';
import { ConfirmationDialog } from '@ui/ConfirmationDialog';
import { Menu, MenuItem } from '@ui/Menu';
import {
  authClient,
  createCloudflareReturnURL,
  ReauthenticationRequiredError,
  signInWithCloudflare,
} from '~/lib/auth-client';
import { switchAccount } from '~/lib/account-actions.client';
import {
  deleteProject,
  loadDeletionPreview,
  loadTeamProjects,
  setProjectVisibility,
  type ProjectPerson,
  type ProjectVisibility,
  type TeamProject,
} from '~/lib/cloudflare/org-projects.client';
import { downloadProjectArchive, openProjectPage, retryProjectDeploy } from '~/lib/cloudflare/projects.client';
import { useCloudflareReauthorizationRequired } from '~/lib/cloudflare/reauthorization';
import { CloudflareReauthorizePrompt, noteCloudflareReauthorization } from '~/components/CloudflareReauthorizePrompt';
import { isImportReturn, IMPORT_RETURN_PARAM } from '~/lib/github-app.client';
import { messageOf } from '~/lib/json-request';
import { StartWithAiPrompt } from './AntigravityWalkthrough';
import { CloneDialog } from './CloneDialog.client';
import { CopyProjectDialog } from './CopyProjectDialog.client';
import { DeleteProjectDialog } from './DeleteProjectDialog.client';
import { DeployLogDialog } from './DeployLogDialog.client';
import { ImportFromGitHubDialog } from './ImportFromGitHubDialog.client';
import { deployInProgress, ProjectCard, ProjectCardSkeletons, type CardDeploy } from './ProjectCard';
import { archiveName, ProjectHistoryDialog } from './ProjectHistoryDialog.client';
import { loadSharedWithMe, type SharedWithMe } from '~/lib/cloudflare/project-sharing.client';
import { ShareProjectDialog } from './ShareProjectDialog.client';
import { ShipAppDialog } from './ShipAppDialog.client';
import { UploadZipDialog } from './UploadZipDialog.client';

const ReauthenticatePrompt = lazy(() =>
  import('~/components/settings/ReauthenticatePrompt').then((module) => ({ default: module.ReauthenticatePrompt })),
);

type OpenDialog =
  | { kind: 'new' }
  | { kind: 'history'; projectId: string; name: string }
  | { kind: 'clone'; projectId: string; name: string; fullName: string | null; canEdit: boolean }
  | { kind: 'share'; project: { id: string; name: string } }
  | { kind: 'import' }
  | { kind: 'upload' }
  | { kind: 'copy'; project: { id: string; name: string } }
  | { kind: 'make-public'; name: string; makePublic: () => void }
  | { kind: 'delete'; project: TeamProject; connection: ConnectionProjects }
  | { kind: 'deploy-log'; orgProjectId: string; deploymentId: string; name: string; live?: boolean }
  | {
      kind: 'use-wanted-worker';
      project: TeamProject;
      deploymentId: string;
      workerName: string;
      connection: ConnectionProjects;
    };

/**
 * The signed-in home's projects: the projects of the connected Cloudflare account plus any projects shared with
 * the user.
 */
export function ProjectsHome() {
  const { data: session } = authClient.useSession();
  const context = session?.context ?? null;
  const own = session?.contexts.find((option) => option.personal) ?? null;
  const elsewhere = context !== null && own !== null && context.connectionId !== own.connectionId;
  useEffect(() => {
    if (elsewhere && own) {
      void switchAccount(own.connectionId);
    }
  }, [elsewhere, own]);
  const team = context && !context.solo ? context : null;
  const canImport = context !== null && context.role === 'admin';
  const [dialog, setDialog] = useState<OpenDialog | null>(() =>
    isImportReturn(window.location.search) ? { kind: 'import' } : null,
  );
  useEffect(() => {
    if (isImportReturn(window.location.search)) {
      const url = new URL(window.location.href);
      url.searchParams.delete(IMPORT_RETURN_PARAM);
      url.searchParams.delete('github_message');
      window.history.replaceState(window.history.state, '', url);
    }
  }, []);

  const reauthorize = useCloudflareReauthorizationRequired();
  const addProject = canImport ? <AddProjectMenu onDialog={setDialog} /> : null;
  const collaboratorWithoutOwnCloudflare = session !== null && context !== null && !canImport && own === null;

  return (
    <div className="mx-auto mt-1 grid w-full max-w-6xl gap-10 pb-10">
      {context ? (
        team ? (
          <TeamProjects
            orgId={team.orgId}
            admin={team.role === 'admin'}
            heading="Projects"
            action={addProject}
            reauthorization={reauthorize ? 'prompt' : null}
            onDialog={setDialog}
          />
        ) : (
          <OwnProjects action={addProject} reauthorization={reauthorize ? 'prompt' : null} onDialog={setDialog} />
        )
      ) : null}
      <SharedWithYou hasContext={Boolean(context)} onDialog={setDialog} />
      {collaboratorWithoutOwnCloudflare ? <OwnProjectsFooter onConnect={() => setDialog({ kind: 'new' })} /> : null}
      {dialog?.kind === 'new' ? <ShipAppDialog initialMethod="blank" onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'history' ? (
        <ProjectHistoryDialog projectId={dialog.projectId} name={dialog.name} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'clone' ? (
        <CloneDialog
          projectId={dialog.projectId}
          name={dialog.name}
          fullName={dialog.fullName}
          canEdit={dialog.canEdit}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'share' ? (
        <ShareProjectDialog project={dialog.project} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'import' ? (
        <ImportFromGitHubDialog
          orgId={context?.orgId ?? null}
          onOpenProject={openProjectPage}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'deploy-log' ? (
        <DeployLogDialog
          orgProjectId={dialog.orgProjectId}
          deploymentId={dialog.deploymentId}
          name={dialog.name}
          live={dialog.live}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'use-wanted-worker' ? (
        <ConfirmationDialog
          onClose={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null);
            void dialog.connection.retry(dialog.project, dialog.deploymentId, { toWantedWorker: true });
          }}
          confirmText="Replace it"
          dialogTitle={`Publish ${dialog.project.name} to ${dialog.workerName}?`}
          dialogBody={
            <p>
              {`Whatever the Worker named ${dialog.workerName} runs now is replaced with this project, and the project publishes there from then on. The copy it published under the other name stays in your Cloudflare account until you delete it there.`}
            </p>
          }
        />
      ) : null}
      {dialog?.kind === 'copy' ? (
        <CopyProjectDialog project={dialog.project} onOpenProject={openProjectPage} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'make-public' ? (
        <ConfirmationDialog
          onClose={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null);
            dialog.makePublic();
          }}
          confirmText="Make public"
          dialogTitle={`Make ${dialog.name} public?`}
          dialogBody={
            <p>
              Anyone on the web can view this project on your profile, read its code, and remix their own copy. Only
              people you invite can change it.
            </p>
          }
        />
      ) : null}
      {dialog?.kind === 'delete' ? (
        <DeleteProjectDialog
          name={dialog.project.name}
          preview={() => loadDeletionPreview(dialog.project.id)}
          onDelete={() => deleteProject(dialog.project.id, dialog.project.name)}
          onDeleted={() => {
            dialog.connection.forget(dialog.project);
            setDialog(null);
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'upload' ? (
        <UploadZipDialog onOpenProject={openProjectPage} onClose={() => setDialog(null)} />
      ) : null}
    </div>
  );
}

type Reauthorization = 'prompt' | null;

function AddProjectMenu({ onDialog }: { onDialog: (dialog: OpenDialog) => void }) {
  return (
    <Menu
      buttonProps={{
        variant: 'neutral',
        size: 'xs',
        title: 'Add a project',
        icon: <PlusIcon />,
        children: 'Add',
      }}
    >
      <MenuItem action={() => onDialog({ kind: 'new' })}>
        <PlusIcon />
        Blank project
      </MenuItem>
      <MenuItem action={() => onDialog({ kind: 'import' })}>
        <GitHubLogoIcon />
        Import from GitHub
      </MenuItem>
      <MenuItem action={() => onDialog({ kind: 'upload' })}>
        <UploadIcon />
        Upload a ZIP
      </MenuItem>
    </Menu>
  );
}

/** How often the projects list refreshes while any project is being published. */
export const PUBLISHING_REFRESH_MS = 5_000;

function download(projectId: string, name: string) {
  downloadProjectArchive(projectId, archiveName(name)).catch((error) =>
    lazyToast.error(messageOf(error, 'The ZIP could not be downloaded. Try again.')),
  );
}

function OwnProjects({
  action,
  reauthorization,
  onDialog,
}: {
  action: ReactNode;
  reauthorization: Reauthorization;
  onDialog: (dialog: OpenDialog) => void;
}) {
  const added = useConnectionProjects(onDialog);
  const projects = [...(added.projects ?? [])].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  const blocked = reauthorization !== null;
  const failed = !blocked && added.loadFailed;

  return (
    <section aria-labelledby="my-projects" className="grid gap-4">
      <SectionHeading id="my-projects" action={action}>
        My projects
      </SectionHeading>
      {failed ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-content-secondary">
          <span>Projects could not be loaded.</span>
          <Button size="xs" variant="neutral" onClick={added.reload}>
            Try again
          </Button>
        </div>
      ) : null}
      {reauthorization === 'prompt' ? <CloudflareReauthorizePrompt /> : null}
      {blocked || failed ? null : added.projects === null ? (
        <>
          <p className="text-sm text-content-tertiary" role="status">
            Loading projects…
          </p>
          <ProjectCardSkeletons />
        </>
      ) : projects.length === 0 ? (
        <EmptyProjectsOnboarding />
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {projects.map((project) => (
            <ConnectionProjectCard
              key={project.id}
              project={project}
              canEdit={project.role === 'edit'}
              ownsAccount
              badge={null}
              connection={added}
              onDialog={onDialog}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function PublicAndCopyItems({
  project,
  visibility,
  onChangeVisibility,
  onDialog,
}: {
  project: { id: string; name: string; fullName?: string | null };
  visibility: ProjectVisibility;
  onChangeVisibility?: (visibility: ProjectVisibility) => void;
  onDialog: (dialog: OpenDialog) => void;
}) {
  return (
    <>
      {onChangeVisibility ? (
        visibility === 'public' ? (
          <MenuItem action={() => onChangeVisibility('private')}>
            <LockClosedIcon />
            Make private
          </MenuItem>
        ) : (
          <MenuItem
            action={() =>
              onDialog({ kind: 'make-public', name: project.name, makePublic: () => onChangeVisibility('public') })
            }
          >
            <LockOpen1Icon />
            Make public
          </MenuItem>
        )
      ) : null}
      {project.fullName ? (
        <MenuItem action={() => window.location.assign(`/${project.fullName}`)}>
          <EyeOpenIcon />
          View project
        </MenuItem>
      ) : null}
      <MenuItem action={() => onDialog({ kind: 'copy', project })}>
        <CopyIcon />
        Remix
      </MenuItem>
    </>
  );
}

async function changeVisibilityOf(
  project: { id: string; name: string },
  visibility: ProjectVisibility,
): Promise<ProjectVisibility | null> {
  try {
    const changed = await setProjectVisibility(project.id, visibility);
    lazyToast.success(
      changed === 'public'
        ? `${project.name} is now public and listed on your profile.`
        : `${project.name} is private again.`,
    );
    return changed;
  } catch (error) {
    lazyToast.error(
      messageOf(error, `${project.name} could not be made ${visibility === 'public' ? 'public' : 'private'}.`),
    );
    return null;
  }
}

type ConnectionProjects = {
  projects: TeamProject[] | null;
  loadFailed: boolean;
  reload: () => void;
  retrying: string | null;
  retry: (project: TeamProject, deploymentId: string, options?: { toWantedWorker?: true }) => Promise<void>;
  changeVisibility: (project: TeamProject, visibility: ProjectVisibility) => Promise<void>;
  forget: (project: TeamProject) => void;
};

function useConnectionProjects(
  onDialog: (dialog: OpenDialog) => void,
  orgId: string | null = null,
): ConnectionProjects {
  const [projects, setProjects] = useState<TeamProject[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const shown = useRef<TeamProject[] | null>(null);
  useEffect(() => {
    shown.current = projects;
  }, [projects]);

  useEffect(() => {
    const controller = new AbortController();
    loadTeamProjects(controller.signal)
      .then((listed) => {
        setProjects(listed);
        setLoadFailed(false);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          noteCloudflareReauthorization(error);
          setLoadFailed(true);
        }
      });
    return () => controller.abort();
  }, [orgId, attempt]);

  const publishing = projects?.some((project) => deployInProgress(project.deployment?.state));
  useEffect(() => {
    if (!publishing) {
      return undefined;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      loadTeamProjects(controller.signal)
        .then((next) => {
          announceFinishedPublishes(shown.current ?? [], next, onDialog);
          setProjects(next);
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setRefresh((count) => count + 1);
          }
        });
    }, PUBLISHING_REFRESH_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [publishing, projects, refresh, onDialog]);

  const retry = async (project: TeamProject, deploymentId: string, options: { toWantedWorker?: true } = {}) => {
    setRetrying(project.id);
    try {
      const id = await retryProjectDeploy(project.id, deploymentId, options);
      setProjects(
        (current) =>
          current?.map((listed) =>
            listed.id === project.id
              ? {
                  ...listed,
                  deployment: { id, state: 'queued', failureStage: null, reason: null, updatedAt: Date.now() },
                }
              : listed,
          ) ?? null,
      );
    } catch (error) {
      lazyToast.error(messageOf(error, `${project.name} could not be published again. Try again.`));
    } finally {
      setRetrying(null);
    }
  };

  const changeVisibility = async (project: TeamProject, visibility: ProjectVisibility) => {
    const changed = await changeVisibilityOf(project, visibility);
    if (changed) {
      setProjects(
        (current) =>
          current?.map((listed) => (listed.id === project.id ? { ...listed, visibility: changed } : listed)) ?? null,
      );
    }
  };

  const forget = (project: TeamProject) =>
    setProjects((current) => current?.filter((listed) => listed.id !== project.id) ?? null);

  return {
    projects,
    loadFailed,
    reload: () => {
      setLoadFailed(false);
      setAttempt((count) => count + 1);
    },
    retrying,
    retry,
    changeVisibility,
    forget,
  };
}

function ConnectionProjectCard({
  project,
  canEdit,
  ownsAccount,
  badge,
  connection,
  onDialog,
}: {
  project: TeamProject;
  canEdit: boolean;
  ownsAccount: boolean;
  badge: string | null;
  connection: ConnectionProjects;
  onDialog: (dialog: OpenDialog) => void;
}) {
  const othersOn = useOthersOn();
  const deployment = project.deployment ?? null;
  const wantedWorker = deployment?.state === 'succeeded' ? deployment.wantedWorkerName : null;
  const deploy: CardDeploy =
    deployment && wantedWorker && wantedWorker !== deployment.workerName
      ? {
          state: deployment.state,
          reason: deployment.reason ?? null,
          retrying: connection.retrying === project.id,
          onUseWantedWorker: ownsAccount
            ? () =>
                onDialog({
                  kind: 'use-wanted-worker',
                  project,
                  deploymentId: deployment.id,
                  workerName: wantedWorker,
                  connection,
                })
            : undefined,
        }
      : deployment?.state !== 'failed'
        ? {
            state: deployment?.state ?? null,
            reason: deployment?.reason ?? null,
            step: deployment?.step ?? null,
            stepStartedAt: deployment?.stepStartedAt ?? null,
            onShowProgress: deployment
              ? () =>
                  onDialog({
                    kind: 'deploy-log',
                    orgProjectId: project.id,
                    deploymentId: deployment.id,
                    name: project.name,
                    live: true,
                  })
              : undefined,
          }
        : {
            state: deployment.state,
            reason: deployment.reason ?? null,
            onRetry: canEdit ? () => void connection.retry(project, deployment.id) : undefined,
            retrying: connection.retrying === project.id,
            onShowLog: () =>
              onDialog({
                kind: 'deploy-log',
                orgProjectId: project.id,
                deploymentId: deployment.id,
                name: project.name,
              }),
          };

  const primary = project.fullName ? (
    <>
      <a
        href={`/${project.fullName}`}
        className={buttonClassNames({ variant: 'primary', size: 'xs' })}
        aria-label={`Open ${project.name}`}
      >
        <EyeOpenIcon />
        Open
      </a>
      <Button
        size="xs"
        variant="neutral"
        icon={<DesktopIcon />}
        aria-label={`Work on ${project.name} with AI`}
        onClick={() =>
          onDialog({
            kind: 'clone',
            projectId: project.id,
            name: project.name,
            fullName: project.fullName ?? null,
            canEdit,
          })
        }
      >
        With AI
      </Button>
    </>
  ) : (
    <Button
      size="xs"
      icon={<DesktopIcon />}
      aria-label={`Work on ${project.name} with AI`}
      onClick={() => onDialog({ kind: 'clone', projectId: project.id, name: project.name, fullName: null, canEdit })}
    >
      With AI
    </Button>
  );

  return (
    <ProjectCard
      title={project.name}
      href={project.fullName ? `/${project.fullName}` : null}
      description={project.description ?? null}
      updatedAt={project.lastChange?.at ?? project.createdAt ?? null}
      updatedBy={project.lastChange?.by ?? null}
      siteUrl={project.siteUrl ?? null}
      subtitle={project.fullName}
      isPublic={project.visibility === 'public'}
      badge={badge ?? undefined}
      people={othersOn(project.people)}
      onPeople={
        project.canManage
          ? () => onDialog({ kind: 'share', project: { id: project.id, name: project.name } })
          : undefined
      }
      deploy={deploy}
      openThreads={
        project.fullName && project.openThreadCount
          ? { count: project.openThreadCount, href: `/${project.fullName}#comments` }
          : null
      }
      primary={primary}
      menuItems={
        <>
          <MenuItem action={() => onDialog({ kind: 'history', projectId: project.id, name: project.name })}>
            <CounterClockwiseClockIcon />
            History
          </MenuItem>
          <MenuItem
            action={() =>
              onDialog({
                kind: 'clone',
                projectId: project.id,
                name: project.name,
                fullName: project.fullName ?? null,
                canEdit,
              })
            }
          >
            <DesktopIcon />
            Work with AI
          </MenuItem>
          <MenuItem action={() => download(project.id, project.name)}>
            <DownloadIcon />
            Download ZIP
          </MenuItem>
          {project.canManage ? (
            <MenuItem action={() => onDialog({ kind: 'share', project: { id: project.id, name: project.name } })}>
              <PersonIcon />
              Share
            </MenuItem>
          ) : null}
          <PublicAndCopyItems
            project={{ id: project.id, name: project.name, fullName: project.fullName ?? null }}
            visibility={project.visibility ?? 'private'}
            onChangeVisibility={
              project.canManage ? (visibility) => void connection.changeVisibility(project, visibility) : undefined
            }
            onDialog={onDialog}
          />
          {project.canManage ? (
            <MenuItem danger action={() => onDialog({ kind: 'delete', project, connection })}>
              <TrashIcon />
              Delete
            </MenuItem>
          ) : null}
        </>
      }
    />
  );
}

function TeamProjects({
  orgId,
  admin,
  heading,
  action,
  reauthorization,
  onDialog,
}: {
  orgId: string;
  admin: boolean;
  heading: string;
  action: ReactNode;
  reauthorization: Reauthorization;
  onDialog: (dialog: OpenDialog) => void;
}) {
  const connection = useConnectionProjects(onDialog, orgId);
  const { projects } = connection;

  return (
    <section aria-labelledby="team-projects" className="grid gap-4">
      <SectionHeading id="team-projects" action={action}>
        {heading}
      </SectionHeading>
      {reauthorization === 'prompt' ? <CloudflareReauthorizePrompt /> : null}
      {connection.loadFailed && reauthorization !== null ? null : connection.loadFailed ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-content-secondary">
          <span>{heading} could not be loaded.</span>
          <Button size="xs" variant="neutral" onClick={connection.reload}>
            Try again
          </Button>
        </div>
      ) : projects === null ? (
        <>
          <p className="text-sm text-content-tertiary" role="status">
            {`Loading ${heading.toLowerCase()}…`}
          </p>
          <ProjectCardSkeletons />
        </>
      ) : projects.length === 0 ? (
        <p className="text-sm text-content-secondary">
          {admin ? `No ${heading.toLowerCase()} yet.` : `No ${heading.toLowerCase()} are shared with you yet.`}
        </p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {projects.map((project) => {
            const canEdit = admin || project.role === 'edit';
            return (
              <ConnectionProjectCard
                key={project.id}
                project={project}
                canEdit={canEdit}
                ownsAccount={admin}
                badge={admin ? 'Owner' : canEdit ? 'Can edit' : 'Can view'}
                connection={connection}
                onDialog={onDialog}
              />
            );
          })}
        </ul>
      )}
    </section>
  );
}

function SharedWithYou({ hasContext, onDialog }: { hasContext: boolean; onDialog: (dialog: OpenDialog) => void }) {
  const othersOn = useOthersOn();
  const [shared, setShared] = useState<SharedWithMe | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    loadSharedWithMe(controller.signal).then(setShared, () => {
      if (!controller.signal.aborted) {
        setShared({ projects: [] });
      }
    });
    return () => controller.abort();
  }, []);
  if (!shared) {
    return hasContext ? null : <ProjectCardSkeletons count={3} />;
  }
  if (shared.projects.length === 0) {
    if (hasContext) {
      return null;
    }
    return <FirstTimeSetup />;
  }
  return (
    <section aria-labelledby="shared-with-you" className="grid gap-4">
      <SectionHeading id="shared-with-you" action={null}>
        Shared with you
      </SectionHeading>
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {shared.projects.map((project) => {
          const canEdit = project.role === 'edit';
          const primary = project.fullName ? (
            <>
              <a
                href={`/${project.fullName}`}
                className={buttonClassNames({ variant: 'primary', size: 'xs' })}
                aria-label={`Open ${project.name}`}
              >
                <EyeOpenIcon />
                Open
              </a>
              <Button
                size="xs"
                variant="neutral"
                icon={<DesktopIcon />}
                aria-label={`Work on ${project.name} with AI`}
                onClick={() =>
                  onDialog({
                    kind: 'clone',
                    projectId: project.id,
                    name: project.name,
                    fullName: project.fullName ?? null,
                    canEdit,
                  })
                }
              >
                With AI
              </Button>
            </>
          ) : (
            <Button
              size="xs"
              icon={<DesktopIcon />}
              aria-label={`Work on ${project.name} with AI`}
              onClick={() =>
                onDialog({ kind: 'clone', projectId: project.id, name: project.name, fullName: null, canEdit })
              }
            >
              With AI
            </Button>
          );
          return (
            <ProjectCard
              key={project.id}
              title={project.name}
              href={project.fullName ? `/${project.fullName}` : null}
              description={project.description ?? null}
              updatedAt={null}
              updatedBy={null}
              siteUrl={project.siteUrl ?? null}
              subtitle={project.ownerName ? `Shared by ${project.ownerName}` : null}
              isPublic={project.visibility === 'public'}
              badge={canEdit ? 'Can edit' : 'Can view'}
              people={othersOn(project.people)}
              primary={primary}
              menuItems={
                <>
                  <MenuItem action={() => onDialog({ kind: 'history', projectId: project.id, name: project.name })}>
                    <CounterClockwiseClockIcon />
                    History
                  </MenuItem>
                  <MenuItem
                    action={() =>
                      onDialog({
                        kind: 'clone',
                        projectId: project.id,
                        name: project.name,
                        fullName: project.fullName ?? null,
                        canEdit,
                      })
                    }
                  >
                    <DesktopIcon />
                    Work with AI
                  </MenuItem>
                  <MenuItem action={() => download(project.id, project.name)}>
                    <DownloadIcon />
                    Download ZIP
                  </MenuItem>
                  <MenuItem action={() => onDialog({ kind: 'copy', project: { id: project.id, name: project.name } })}>
                    <CopyIcon />
                    Remix
                  </MenuItem>
                </>
              }
            />
          );
        })}
      </ul>
      {!hasContext ? <OwnProjectsFooter onConnect={() => onDialog({ kind: 'new' })} /> : null}
    </section>
  );
}

function OwnProjectsFooter({ onConnect }: { onConnect: () => void }) {
  return (
    <section
      aria-label="Create your own projects"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2/40 px-4 py-3 text-sm"
    >
      <p className="text-content-secondary">
        <strong className="font-medium text-content-primary">Want to build your own projects?</strong> Connect your
        Cloudflare account—projects shared with you stay right here.
      </p>
      <Button size="xs" variant="neutral" onClick={onConnect}>
        Connect Cloudflare
      </Button>
    </section>
  );
}

function announceFinishedPublishes(
  before: readonly TeamProject[],
  after: readonly TeamProject[],
  onDialog: (dialog: OpenDialog) => void,
): void {
  for (const project of after) {
    const was = before.find(({ id }) => id === project.id)?.deployment;
    const now = project.deployment;
    if (!was || !now || was.id !== now.id || !deployInProgress(was.state) || deployInProgress(now.state)) {
      continue;
    }
    const siteUrl = project.siteUrl;
    if (now.state === 'succeeded') {
      lazyToast.success(`${project.name} is live.`, {
        action: siteUrl ? { label: 'Open site', onClick: () => window.open(siteUrl, '_blank', 'noopener') } : undefined,
      });
    } else if (now.state === 'failed') {
      lazyToast.error(`${project.name} didn’t publish.`, {
        action: {
          label: 'Show what happened',
          onClick: () =>
            onDialog({ kind: 'deploy-log', orgProjectId: project.id, deploymentId: now.id, name: project.name }),
        },
      });
    }
  }
}

function useOthersOn(): (people: readonly ProjectPerson[] | undefined) => ProjectPerson[] {
  const me = authClient.useSession().data?.user.id ?? null;
  return (people) => (people ?? []).filter((person) => person.userId !== me);
}

function SectionHeading({ id, action, children }: { id: string; action: ReactNode; children: string }) {
  return (
    <div className="flex min-h-7 flex-wrap items-center justify-between gap-3">
      <h2 id={id} className="text-sm font-semibold text-content-primary">
        {children}
      </h2>
      {action}
    </div>
  );
}

/** Shown on `/` when Cloudflare is connected and the user has no projects yet. */
function EmptyProjectsOnboarding() {
  return (
    <div className="showcase-card grid max-w-2xl gap-4 p-5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold text-content-primary">Start your first project</p>
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
          <CheckIcon className="size-3" aria-hidden />
          Cloudflare connected
        </span>
      </div>
      <StartWithAiPrompt />
    </div>
  );
}

/** Shown on `/` right after signing in with Google/email before connecting Cloudflare or receiving a share. */
function FirstTimeSetup() {
  const { data: session } = authClient.useSession();
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reauthReason, setReauthReason] = useState<string | null>(null);

  const connectCloudflare = async () => {
    setConnecting(true);
    setError(null);
    try {
      await signInWithCloudflare(createCloudflareReturnURL(window.location.href));
    } catch (failure) {
      if (failure instanceof ReauthenticationRequiredError) {
        setReauthReason(failure.message);
      } else {
        setError(messageOf(failure, 'Unable to connect Cloudflare. Try again.'));
      }
      setConnecting(false);
    }
  };

  return (
    <section className="grid max-w-3xl gap-4 text-sm" aria-labelledby="get-started-heading">
      <h2 id="get-started-heading" className="text-base font-semibold text-content-primary">
        Get started
      </h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="showcase-card flex flex-col gap-3 p-5">
          <div className="grid gap-1">
            <h3 className="font-semibold text-content-primary">Work on a shared project</h3>
            <p className="text-xs text-content-secondary">
              No Cloudflare account needed—it runs in the project owner&apos;s account.
            </p>
          </div>
          <p className="text-xs text-content-secondary">
            Open an invite link someone sent you, or ask them to share their project with{' '}
            <span className="break-all font-medium text-content-primary">
              {session?.user.email ?? 'your email address'}
            </span>
            . Once shared, it appears right here with a 1-click <strong className="font-medium">With AI</strong> button.
          </p>
        </div>

        <div className="showcase-card flex flex-col gap-3 p-5">
          <div className="grid gap-1">
            <h3 className="font-semibold text-content-primary">Build your own projects</h3>
            <p className="text-xs text-content-secondary">
              Connect Cloudflare so your code, builds, and shipped apps live in your own account (Workers Paid starts at
              $5/mo from Cloudflare).
            </p>
          </div>
          {error ? (
            <p role="alert" className="text-xs text-content-error">
              {error}
            </p>
          ) : null}
          {reauthReason ? (
            <Suspense fallback={null}>
              <ReauthenticatePrompt
                className="text-xs text-content-secondary"
                reason={reauthReason}
                next="connect Cloudflare"
                onError={setError}
              />
            </Suspense>
          ) : (
            <div className="mt-auto pt-1">
              <Button variant="primary" size="sm" loading={connecting} onClick={() => void connectCloudflare()}>
                Connect Cloudflare
              </Button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
