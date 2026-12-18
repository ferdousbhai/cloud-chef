/**
 * Browser-safe safety finding types shared between the control plane, account runtime scanner, and project UI.
 * Findings NEVER carry the raw secret value — only the path, optional 1-based line number, kind, and plain-English label.
 */
export type SecretFinding = {
  path: string;
  line: number | null;
  kind: 'secret_file' | 'secret_value';
  label: string;
};

/** Plain-English explanation of secret findings for deploy logs, visibility guards, and UI alerts. */
export function formatSecretFindingsSummary(findings: readonly SecretFinding[]): string {
  const first = findings[0];
  if (!first) {
    return '';
  }
  const where = first.line ? `${first.path} (line ${first.line})` : first.path;
  const more = findings.length > 1 ? ` (+${findings.length - 1} more)` : '';
  return first.kind === 'secret_file'
    ? `Found a secret file (${first.label}) at ${where}${more}. Remove it from your project files and keep secrets in Settings → Secrets instead.`
    : `Found a possible ${first.label} in ${where}${more}. Move secrets to Settings → Secrets instead of keeping them in your files.`;
}
