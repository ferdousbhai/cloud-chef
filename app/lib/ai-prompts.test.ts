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
  shipAppPrompt,
  workOnAnyProjectPrompt,
} from './ai-prompts';

describe('AI prompt builders', () => {
  it('defines the Antigravity desktop download URL', () => {
    expect(ANTIGRAVITY_DOWNLOAD_URL).toBe('https://antigravity.google/download');
  });

  it('reference SKILL.md, cover personalized, code-first, and shipping flows, and avoid leaking secret values', () => {
    expect(buildPersonalProjectPrompt()).toContain('personalized project');
    expect(buildPersonalProjectPrompt()).toContain('cloudflare.config.ts');
    expect(saveProjectPrompt()).toContain('https://cloudchef.build/cli/SKILL.md');
    expect(saveProjectPrompt()).toContain('install cloudchef');
    expect(shipAppPrompt()).toContain('cloudflare.config.ts');
    expect(populateNewProjectPrompt('ferdous/demo')).toContain('ferdous/demo');
    expect(enableShippingPrompt('ferdous/demo')).toContain('cloudflare.config.ts');
    expect(workOnAnyProjectPrompt()).toContain('cloudchef repo list');
    expect(openProjectInAiPrompt('ferdous/demo')).toContain('cloudchef repo clone ferdous/demo');
    expect(remixProjectInAiPrompt('ferdous/demo')).toContain('cloudchef repo fork ferdous/demo --clone');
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
      'cloudchef logs -R ferdous/demo --errors',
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
});
