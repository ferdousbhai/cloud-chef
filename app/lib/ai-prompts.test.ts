import { describe, expect, it } from 'vitest';
import {
  addressCommentPrompt,
  allowEmbedPrompt,
  fixDeployPrompt,
  fixRuntimeErrorPrompt,
  fixSecretLeakPrompt,
  openProjectInAiPrompt,
  shipAppPrompt,
} from './ai-prompts';

describe('AI prompt builders', () => {
  it('reference SKILL.md and avoid leaking secret values', () => {
    expect(shipAppPrompt()).toContain('https://cloudchef.build/cli/SKILL.md');
    expect(openProjectInAiPrompt('ferdous/demo')).toContain('cloudchef repo clone ferdous/demo');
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
