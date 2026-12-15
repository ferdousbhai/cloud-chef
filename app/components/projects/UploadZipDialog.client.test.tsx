// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_RUNTIME_MAX_UPLOAD_BYTES } from '@cloudchef/account-runtime/protocol';
import { UploadZipDialog } from './UploadZipDialog.client';

let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = undefined;
  }
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('UploadZipDialog', () => {
  it('derives its ZIP upload ceiling and copy from ACCOUNT_RUNTIME_MAX_UPLOAD_BYTES', async () => {
    const maxMb = ACCOUNT_RUNTIME_MAX_UPLOAD_BYTES / (1024 * 1024);
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => {
      root?.render(<UploadZipDialog onOpenProject={() => undefined} onClose={() => undefined} />);
    });

    expect(document.body.textContent).toContain(`Up to ${maxMb} MB.`);

    const input = document.body.querySelector('input[type="file"]');
    expect(input).toBeInstanceOf(HTMLInputElement);
    if (!(input instanceof HTMLInputElement)) {
      throw new Error('Expected file input');
    }
    const oversized = new File(['x'], 'big.zip', { type: 'application/zip' });
    Object.defineProperty(oversized, 'size', { value: ACCOUNT_RUNTIME_MAX_UPLOAD_BYTES + 1 });
    Object.defineProperty(input, 'files', { value: [oversized], configurable: true });

    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(document.body.textContent).toContain(`This ZIP is larger than ${maxMb} MB.`);
  });
});
