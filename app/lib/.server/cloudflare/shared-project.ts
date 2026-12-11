/**
 * The capability subject the control plane signs for a runtime in a project's account to answer a read-only
 * request about a public project for someone outside that account (`shared/<projectId>/view/<userId>`).
 * Only the control plane mints one.
 */
export function sharedCapabilitySubject(args: { projectId: string; role: 'view' | 'edit'; userId: string }): string {
  return `shared/${args.projectId}/${args.role}/${args.userId}`;
}

export function readSharedCapabilitySubject(
  subject: string,
): { projectId: string; role: 'view' | 'edit'; userId: string } | null {
  const match = /^shared\/([0-9a-f-]{36})\/(view|edit)\/(.{1,128})$/.exec(subject);
  return match ? { projectId: match[1]!, role: match[2] === 'edit' ? 'edit' : 'view', userId: match[3]! } : null;
}
