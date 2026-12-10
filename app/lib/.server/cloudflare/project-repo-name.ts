/** The one production branch Artifacts supports. */
export const MAIN_BRANCH = 'main';

export class ProjectRepositoryError extends Error {
  constructor(
    message: string,
    /** `refused`: trying again won't change the answer; `unavailable`: it may. */
    readonly code: 'not_found' | 'too_large' | 'unavailable' | 'auth_required' | 'refused',
  ) {
    super(message);
    this.name = 'ProjectRepositoryError';
  }
}

/**
 * Repository names: `t-<project id>` for every project made now (in a chat, imported from GitHub, uploaded as a ZIP,
 * copied, or pushed). The letter is historical and means nothing now: never read what a project is from its prefix;
 * the control plane's row says that.
 */
export function importedProjectRepo(projectId: string): string {
  return `t-${projectId.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 96)}`;
}
