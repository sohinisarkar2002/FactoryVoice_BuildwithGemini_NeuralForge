import { describe, expect, it } from 'vitest';
import { redactPendingCountForViewer } from '../services/cycleCountPrivacy';

const base = { id: 'c1', physicalCount: 7, systemCount: 10, variance: -3 };

describe('blind cycle-count redaction', () => {
  it('hides system count and variance from a Viewer while the count is awaiting review', () => {
    const out = redactPendingCountForViewer({ ...base, status: 'SUBMITTED' }, 'VIEWER');
    expect(out.systemCount).toBeNull();
    expect(out.variance).toBeNull();
    expect(out.physicalCount).toBe(7);
  });

  it('reveals them to the Viewer once a manager has reviewed the count', () => {
    for (const status of ['APPROVED', 'REJECTED']) {
      const out = redactPendingCountForViewer({ ...base, status }, 'VIEWER');
      expect(out.systemCount).toBe(10);
      expect(out.variance).toBe(-3);
    }
  });

  it('never hides anything from Manager or Admin', () => {
    for (const role of ['MANAGER', 'ADMIN']) {
      const out = redactPendingCountForViewer({ ...base, status: 'SUBMITTED' }, role);
      expect(out.systemCount).toBe(10);
      expect(out.variance).toBe(-3);
    }
  });
});
