import { describe, expect, it } from 'vitest';
import { runGeminiEditor, safeRelativePath, type EditorWorkspace } from './gemini-editor';

function memoryWorkspace(initial: Record<string, string>, buildResults: { ok: boolean; output: string }[]) {
  const files = new Map<string, string>(Object.entries(initial));
  let buildIndex = 0;
  const workspace: EditorWorkspace = {
    listFiles: async () => [...files.keys()].sort(),
    readFile: async (path) => {
      const content = files.get(path);
      if (content === undefined) {
        throw new Error(`File ${path} not found.`);
      }
      return content;
    },
    writeFile: async (path, content) => {
      files.set(path, content);
      return `Wrote ${path}`;
    },
    editFile: async (path, oldText, newText) => {
      const current = files.get(path);
      if (current === undefined || !current.includes(oldText)) {
        throw new Error(`Could not find text in ${path}`);
      }
      files.set(path, current.replace(oldText, newText));
      return `Updated ${path}`;
    },
    deleteFile: async (path) => {
      files.delete(path);
      return `Deleted ${path}`;
    },
    runBuild: async () => buildResults[Math.min(buildIndex++, buildResults.length - 1)] ?? { ok: true, output: 'ok' },
  };
  return { files, workspace };
}

describe('Gemini 4 Neon editor runner', () => {
  it('blocks traversal, .git, and secret files in safeRelativePath', () => {
    expect(safeRelativePath('src/App.tsx')).toBe('src/App.tsx');
    expect(() => safeRelativePath('../secret.txt')).toThrow();
    expect(() => safeRelativePath('.git/config')).toThrow();
    expect(() => safeRelativePath('.env.local')).toThrow();
  });

  it('runs OpenRouter tool calls, repairs a failed build, and finishes with a summary', async () => {
    const { files, workspace } = memoryWorkspace({ 'src/home.tsx': 'export const title = "Old Title";' }, [
      { ok: false, output: 'SyntaxError: missing semicolon' },
      { ok: true, output: 'Built cleanly in 1.2s' },
    ]);
    const steps: string[] = [];
    let call = 0;
    const fakeFetch: typeof fetch = async (input) => {
      expect(String(input)).toContain('openrouter.ai');
      call += 1;
      if (call === 1) {
        return Response.json({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'tc_1',
                    function: {
                      name: 'edit_file',
                      arguments: JSON.stringify({
                        path: 'src/home.tsx',
                        oldText: 'Old Title',
                        newText: 'Spring Retreat 2027',
                      }),
                    },
                  },
                ],
              },
            },
          ],
        });
      }
      if (call === 2) {
        return Response.json({
          choices: [{ message: { content: 'Updated the headline to Spring Retreat 2027.' } }],
        });
      }
      return Response.json({
        choices: [
          {
            message: {
              content: 'Fixed the build error and updated the headline to Spring Retreat 2027.',
              tool_calls: [{ id: 'tc_2', function: { name: 'run_build', arguments: '{}' } }],
            },
          },
        ],
      });
    };

    // Wait: on call 3 it returns a tool call `run_build`, so provide call 4 final summary!
    let turn = 0;
    const sequencedFetch: typeof fetch = async (input, init) => {
      turn += 1;
      if (turn === 4) {
        return Response.json({
          choices: [{ message: { content: 'Updated the headline to Spring Retreat 2027.' } }],
        });
      }
      return fakeFetch(input, init);
    };

    const result = await runGeminiEditor({
      provider: 'openrouter',
      apiKey: 'sk-or-test-ephemeral-key',
      prompt: 'Change the title to Spring Retreat 2027',
      projectName: 'Sara Site',
      workspace,
      onStep: (label) => steps.push(label),
      fetchImpl: sequencedFetch,
    });

    expect(result.buildPassed).toBe(true);
    expect(result.summary).toContain('Spring Retreat 2027');
    expect(files.get('src/home.tsx')).toBe('export const title = "Spring Retreat 2027";');
    expect(steps.some((step) => step.includes('Updating src/home.tsx'))).toBe(true);
  });

  it('supports Google AI Studio native format and refuses writing hardcoded API keys', async () => {
    const { files, workspace } = memoryWorkspace({ 'src/home.tsx': 'export const x = 1;' }, [
      { ok: true, output: 'ok' },
    ]);
    const fakeKey = ['sk', 'proj', 'AbCdEfGhIjKlMnOpQrStUvWxYz1234567890'].join('-');
    let turn = 0;
    const fakeFetch: typeof fetch = async (input) => {
      expect(String(input)).toContain('generativelanguage.googleapis.com');
      turn += 1;
      if (turn === 1) {
        return Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    functionCall: {
                      name: 'write_file',
                      args: { path: 'src/config.ts', content: `export const KEY = "${fakeKey}";` },
                    },
                  },
                ],
              },
            },
          ],
        });
      }
      return Response.json({
        candidates: [
          {
            content: {
              parts: [{ text: 'I cannot put an API key in source code — please add it in Settings → Secrets.' }],
            },
          },
        ],
      });
    };

    const result = await runGeminiEditor({
      provider: 'google',
      apiKey: 'AIzaTestKey',
      prompt: 'Put my OpenAI key in src/config.ts',
      projectName: 'Sara Site',
      workspace,
      fetchImpl: fakeFetch,
    });

    expect(files.has('src/config.ts')).toBe(false);
    expect(result.summary).toContain('Settings');
  });
});
