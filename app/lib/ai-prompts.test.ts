import { describe, expect, it } from 'vitest';
import {
  addressCommentPrompt,
  allowEmbedPrompt,
  ANTIGRAVITY_DOWNLOAD_URL,
  ANTIGRAVITY_EFFORT,
  ANTIGRAVITY_MODEL,
  fixDeployPrompt,
  fixRuntimeErrorPrompt,
  fixSecretLeakPrompt,
  openProjectInAiPrompt,
  remixProjectInAiPrompt,
  shipAppPrompt,
  workOnAnyProjectPrompt,
} from './ai-prompts';

describe('AI prompt builders', () => {
  it('defines the Antigravity desktop download URL and Neon + XHigh selection labels', () => {
    expect(ANTIGRAVITY_DOWNLOAD_URL).toBe('https://antigravity.google/download');
    expect(ANTIGRAVITY_MODEL).toBe('Gemini 4 Neon');
    expect(ANTIGRAVITY_EFFORT).toContain('XHigh');
  });

  it('reference SKILL.md, cover first-time setup, and avoid leaking secret values', () => {
    expect(shipAppPrompt()).toContain('https://cloudchef.build/cli/SKILL.md');
    expect(shipAppPrompt()).toContain('install cloudchef');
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
      'cloudchef logs -R ferdous/demo --level error',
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
    expect(allowEmbedPrompt('ferdous/demo')).toContain('frame-ancestors');
  });
});
