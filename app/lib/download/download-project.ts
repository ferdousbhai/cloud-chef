import type { FileMap } from 'cloudchef-agent/types';
import { getRelativePath } from 'cloudchef-agent/utils/workDir';
import { saveBlob } from '~/lib/save-blob';
import { zipStream, type ZipEntry } from '~/lib/zip-archive';
import { isLocalSecretFilePath } from '~/utils/secretFiles';
import { cursorRulesContent } from './cursorRulesContent';
import { generateReadmeContent } from './readmeContent';

export async function downloadProject(files: FileMap, description: string): Promise<void> {
  const encoder = new TextEncoder();
  const entries: ZipEntry[] = [];
  let hasReadme = false;
  let hasCursorRules = false;

  for (const [filePath, dirent] of Object.entries(files)) {
    if (dirent?.type !== 'file' || dirent.isBinary) {
      continue;
    }
    const relativePath = getRelativePath(filePath);
    if (isLocalSecretFilePath(relativePath)) {
      continue;
    }
    const content = dirent.content;
    entries.push({ path: relativePath, mode: 0o644, read: async () => encoder.encode(content) });
    hasReadme ||= relativePath.toLowerCase() === 'readme.md';
    hasCursorRules ||= relativePath === '.cursor/rules/cloudflare_rules.mdc';
  }

  const readmePath = hasReadme ? 'CLOUDCHEF_README.md' : 'README.md';
  const readmeContent = generateReadmeContent(description);
  entries.push({ path: readmePath, mode: 0o644, read: async () => encoder.encode(readmeContent) });
  if (!hasCursorRules) {
    entries.push({
      path: '.cursor/rules/cloudflare_rules.mdc',
      mode: 0o644,
      read: async () => encoder.encode(cursorRulesContent),
    });
  }

  const archive = await new Response(zipStream(entries, new Date()), {
    headers: { 'Content-Type': 'application/zip' },
  }).blob();
  saveBlob(archive, `${projectFileName(description)}.zip`);
}

function projectFileName(description: string): string {
  return (description || 'project').toLocaleLowerCase().split(' ').join('_');
}
