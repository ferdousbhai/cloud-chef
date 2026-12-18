// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerGhostBuildWebMcp } from './webmcp.client';

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'modelContext');
});

describe('registerGhostBuildWebMcp', () => {
  it('registers agent guide, project, and navigation tools when document.modelContext is present', async () => {
    const tools = new Map<string, WebMcpTool>();
    const unregisterTool = vi.fn((name: string) => {
      tools.delete(name);
    });
    const fakeContext: WebMcpModelContext = {
      registerTool(tool) {
        tools.set(tool.name, tool);
      },
      unregisterTool,
    };
    Object.defineProperty(document, 'modelContext', { configurable: true, value: fakeContext });

    const navigated: string[] = [];
    const cleanup = registerGhostBuildWebMcp({ signedIn: true, navigate: (path) => navigated.push(path) });

    expect([...tools.keys()]).toEqual([
      'ghostbuild_how_to_use',
      'ghostbuild_list_projects',
      'ghostbuild_explore_projects',
      'ghostbuild_list_files',
      'ghostbuild_read_file',
      'ghostbuild_get_deploy_status',
      'ghostbuild_open_page',
    ]);

    const guide = await tools.get('ghostbuild_how_to_use')!.execute(undefined);
    expect(guide.isError).toBeUndefined();
    expect(guide.content[0]!.text).toContain('/mcp');
    expect(guide.content[0]!.text).toContain('gemini.google.com/customize/connectors');

    const badNav = await tools.get('ghostbuild_open_page')!.execute({ path: 'https://evil.example' });
    expect(badNav.isError).toBe(true);

    const goodNav = await tools.get('ghostbuild_open_page')!.execute({ path: '/support#connect-your-ai-app-mcp' });
    expect(goodNav.isError).toBeUndefined();
    expect(navigated).toEqual(['/support#connect-your-ai-app-mcp']);

    cleanup();
    expect(tools.size).toBe(0);
    expect(unregisterTool).toHaveBeenCalledTimes(7);
  });
});
