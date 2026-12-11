import { useEffect, useRef, useState, type ReactNode } from 'react';
import { loadOpenThreads } from '~/lib/showcase-api';
import { toast } from 'sonner';
import {
  CopyIcon,
  CounterClockwiseClockIcon,
  DesktopIcon,
  DownloadIcon,
  EyeOpenIcon,
  GitHubLogoIcon,
  ImageIcon,
  LockClosedIcon,
  LockOpen1Icon,
  MagicWandIcon,
  PersonIcon,
  PlusIcon,
  TrashIcon,
  UploadIcon,
} from '@radix-ui/react-icons';
import { Button, buttonClassNames } from '@ui/Button';
import { LinkButton } from '~/components/ui/LinkButton';
import { ConfirmationDialog } from '@ui/ConfirmationDialog';
import { Menu, MenuItem } from '@ui/Menu';
import { authClient } from '~/lib/auth-client';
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
import { shipAppPrompt } from '~/lib/ai-prompts';
import { messageOf } from '~/lib/json-request';
import { AntigravityWalkthrough } from './AntigravityWalkthrough';
import { CloneDialog } from './CloneDialog.client';
import { CopyProjectDialog } from './CopyProjectDialog.client';
import { DeleteProjectDialog } from './DeleteProjectDialog.client';
import { DeployLogDialog } from './DeployLogDialog.client';
import { ImportFromGitHubDialog } from './ImportFromGitHubDialog.client';
import { deployInProgress, ProjectCard, ProjectCardSkeletons, type CardDeploy } from './ProjectCard';
import { archiveName, ProjectHistoryDialog } from './ProjectHistoryDialog.client';
import { loadSharedWithMe, type SharedWithMe } from '~/lib/cloudflare/project-sharing.client';
import { ShareProjectDialog } from './ShareProjectDialog.client';
import { UploadZipDialog } from './UploadZipDialog.client';

type OpenDialog =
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
              Each time it’s published it shows on your page, where anyone can see its site, a picture of it and its
              caption. Anyone can also read its code and make their own copy. Only people you’ve given access can change
              it.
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
        children: 'Add a project',
      }}
    >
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
    toast.error(messageOf(error, 'The ZIP could not be downloaded. Try again.')),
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
        <div className="showcase-card grid max-w-2xl gap-4 p-5 text-sm">
          <div className="grid gap-1">
            <p className="font-semibold text-content-primary">No projects yet.</p>
            <p className="text-xs text-content-secondary">
              Ship your first app from Antigravity, or import an existing repository above.
            </p>
          </div>
          <AntigravityWalkthrough
            prompt={shipAppPrompt(window.location.origin)}
            promptStepTitle="Open your app folder and paste this prompt"
          />
        </div>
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
          <ImageIcon />
          View project page
        </MenuItem>
      ) : null}
      <MenuItem action={() => onDialog({ kind: 'copy', project })}>
        <CopyIcon />
        Make a copy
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
    toast.success(
      changed === 'public'
        ? `${project.name} is public. It goes on your page the next time it’s published.`
        : `${project.name} is private again, and off your page.`,
    );
    return changed;
  } catch (error) {
    toast.error(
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
  openThreads: Record<string, number>;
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

  const [openThreads, setOpenThreads] = useState<Record<string, number>>({});
  const publicIds = (projects ?? [])
    .filter((project) => project.visibility === 'public')
    .map((project) => project.id)
    .join(',');
  useEffect(() => {
    const controller = new AbortController();
    loadOpenThreads(publicIds ? publicIds.split(',') : [], controller.signal)
      .then(setOpenThreads)
      .catch(() => undefined);
    return () => controller.abort();
  }, [publicIds]);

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
      toast.error(messageOf(error, `${project.name} could not be published again. Try again.`));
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
    openThreads,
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
      {canEdit ? (
        <a
          href={`/${project.fullName}?ask=1`}
          className={buttonClassNames({ variant: 'neutral', size: 'xs' })}
          aria-label={`Ask Gemini to edit ${project.name}`}
          title="Ask Gemini to edit"
        >
          <MagicWandIcon />
        </a>
      ) : null}
    </>
  ) : (
    <Button
      size="xs"
      icon={<DesktopIcon />}
      aria-label={`Open ${project.name} in Antigravity`}
      onClick={() => onDialog({ kind: 'clone', projectId: project.id, name: project.name, fullName: null, canEdit })}
    >
      Antigravity
    </Button>
  );

  return (
    <ProjectCard
      title={project.name}
      href={project.fullName ? `/${project.fullName}` : null}
      updatedAt={project.lastChange?.at ?? project.createdAt ?? null}
      updatedBy={project.lastChange?.by ?? null}
      siteUrl={project.siteUrl ?? null}
      screenshotUrl={project.screenshotUrl ?? null}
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
        project.fullName && connection.openThreads[project.id]
          ? { count: connection.openThreads[project.id], href: `/${project.fullName}#comments` }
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
            Open in Antigravity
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
    return (
      <section className="showcase-card grid max-w-lg gap-3 p-5 text-sm">
        <h2 className="font-semibold text-content-primary">No apps yet</h2>
        <p className="text-content-secondary">
          Connect your Cloudflare account to ship your own app, or open an invite link someone shared with you.
        </p>
        <div>
          <LinkButton to="/sign-in" variant="primary" size="xs">
            Connect Cloudflare
          </LinkButton>
        </div>
      </section>
    );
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
            canEdit ? (
              <a
                href={`/${project.fullName}?ask=1`}
                className={buttonClassNames({ variant: 'primary', size: 'xs' })}
                aria-label={`Ask Gemini to edit ${project.name}`}
              >
                <MagicWandIcon />
                Ask Gemini
              </a>
            ) : (
              <a
                href={`/${project.fullName}`}
                className={buttonClassNames({ variant: 'primary', size: 'xs' })}
                aria-label={`Open ${project.name}`}
              >
                <EyeOpenIcon />
                Open
              </a>
            )
          ) : (
            <Button
              size="xs"
              icon={<DesktopIcon />}
              aria-label={`Open ${project.name} in Antigravity`}
              onClick={() =>
                onDialog({ kind: 'clone', projectId: project.id, name: project.name, fullName: null, canEdit })
              }
            >
              Antigravity
            </Button>
          );
          return (
            <ProjectCard
              key={project.id}
              title={project.name}
              href={project.fullName ? `/${project.fullName}` : null}
              updatedAt={null}
              updatedBy={null}
              siteUrl={project.siteUrl ?? null}
              screenshotUrl={project.screenshotUrl ?? null}
              subtitle={project.ownerName ? `Shared by ${project.ownerName}` : null}
              isPublic={project.visibility === 'public'}
              badge={canEdit ? 'Can edit' : 'Can view'}
              people={othersOn(project.people)}
              primary={primary}
              menuItems={
                <>
                  {project.fullName && canEdit ? (
                    <MenuItem action={() => window.location.assign(`/${project.fullName}`)}>
                      <EyeOpenIcon />
                      Open app page
                    </MenuItem>
                  ) : null}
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
                    Open in Antigravity
                  </MenuItem>
                  <MenuItem action={() => download(project.id, project.name)}>
                    <DownloadIcon />
                    Download ZIP
                  </MenuItem>
                </>
              }
            />
          );
        })}
      </ul>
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
      toast.success(`${project.name} is live.`, {
        action: siteUrl ? { label: 'Open site', onClick: () => window.open(siteUrl, '_blank', 'noopener') } : undefined,
      });
    } else if (now.state === 'failed') {
      toast.error(`${project.name} didn’t publish.`, {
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
