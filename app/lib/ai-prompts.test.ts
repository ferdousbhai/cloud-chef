import { describe, expect, it } from 'vitest';
import {
  addressCommentPrompt,
  ANTIGRAVITY_DOWNLOAD_URL,
  buildPersonalProjectPrompt,
  enableShippingPrompt,
  fixDeployPrompt,
  fixRuntimeErrorPrompt,
  fixSecretLeakPrompt,
  openProjectInAiPrompt,
  populateNewProjectPrompt,
  remixProjectInAiPrompt,
  saveProjectPrompt,
} from './ai-prompts';

describe('AI prompt builders', () => {
  it('defines the Antigravity desktop download URL', () => {
    expect(ANTIGRAVITY_DOWNLOAD_URL).toBe('https://antigravity.google/download');
  });

  it('reference SKILL.md and install.sh fallback, cover zero-config, code-first, and shipping flows, and avoid leaking secret values', () => {
    expect(buildPersonalProjectPrompt()).toContain('GhostBuild MCP tools');
    expect(buildPersonalProjectPrompt()).toContain('https://ghostbuild.dev/cli/SKILL.md');
    expect(buildPersonalProjectPrompt()).toContain('https://ghostbuild.dev/install.sh');
    expect(buildPersonalProjectPrompt()).toContain('build a project');
    expect(buildPersonalProjectPrompt()).toContain('ghostbuild.json');
    expect(saveProjectPrompt()).toContain('save this folder as a project');
    expect(populateNewProjectPrompt('ferdous/demo')).toContain('ferdous/demo');
    expect(enableShippingPrompt('ferdous/demo')).toContain('ghostbuild.json');
    expect(openProjectInAiPrompt('ferdous/demo')).toContain('ghostbuild repo clone ferdous/demo');
    expect(remixProjectInAiPrompt('ferdous/demo')).toContain('ghostbuild repo fork ferdous/demo --clone');
    expect(
      fixDeployPrompt({
        projectRef: 'ferdous/demo',
        branch: 'main',
        commit: '1234567890abcdef1234567890abcdef12345678',
        stage: 'build',
        reason: 'TypeScript error in app.tsx',
      }),
    ).toContain('1234567');
    expect(fixRuntimeErrorPrompt({ projectRef: 'ferdous/demo', errorSummary: '500 on /api/save' })).toContain(
      'ghostbuild logs -R ferdous/demo --errors',
    );
    expect(
      fixSecretLeakPrompt({
        projectRef: 'ferdous/demo',
        findings: [{ path: 'src/ai.ts', line: 12, kind: 'secret_value', label: 'OpenAI API key' }],
      }),
    ).toContain('src/ai.ts:12 (OpenAI API key)');
    expect(
      addressCommentPrompt({
        projectRef: 'ferdous/demo',
        threadNumber: 4,
        author: 'sara',
        body: 'Buttons overlap on iPhone',
      }),
    ).toContain('comment #4');
  });

  it('includes every secret finding in fixSecretLeakPrompt instead of silently slicing at 5', () => {
    const findings = Array.from({ length: 7 }, (_, index) => ({
      path: `src/key-${index + 1}.ts`,
      line: index + 10,
      kind: 'secret_value' as const,
      label: 'OpenAI API key',
    }));
    const prompt = fixSecretLeakPrompt({ projectRef: 'ferdous/demo', findings });
    for (let index = 1; index <= 7; index += 1) {
      expect(prompt).toContain(`src/key-${index}.ts:${index + 9} (OpenAI API key)`);
    }
  });
});
