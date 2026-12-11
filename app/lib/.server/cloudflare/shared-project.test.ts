import { describe, expect, it } from 'vitest';
import { readSharedCapabilitySubject, sharedCapabilitySubject } from './shared-project';

const PROJECT = '44444444-4444-4444-8444-444444444444';

describe('shared project capability subjects', () => {
  it('names the person, project and role in a subject only the control plane signs', () => {
    const subject = sharedCapabilitySubject({ projectId: PROJECT, role: 'view', userId: 'bo' });
    expect(readSharedCapabilitySubject(subject)).toEqual({ projectId: PROJECT, role: 'view', userId: 'bo' });
    // A person's own capability is not one.
    expect(readSharedCapabilitySubject('bo')).toBeNull();
    expect(readSharedCapabilitySubject(`shared/${PROJECT}/admin/bo`)).toBeNull();
  });
});
