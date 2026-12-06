import { describe, expect, it } from 'vitest';
import { mapFactoryVoiceMachine } from '../scripts/seedFactoryVoiceMachines';

describe('FactoryVoice machine seed mapping', () => {
  it('maps synthetic active machine records to AIMS fields', () => {
    expect(mapFactoryVoiceMachine({
      machine_id: 'm-102',
      machine_name: 'Hydraulic Press',
      location: 'Press Shop',
      status: 'RUNNING',
      synthetic: 1
    })).toEqual({
      machineCode: 'M-102',
      machineName: 'Hydraulic Press',
      location: 'Press Shop',
      isActive: true
    });
  });

  it('marks a decommissioned machine inactive', () => {
    expect(mapFactoryVoiceMachine({
      machine_id: 'M-106',
      machine_name: 'Old Lathe',
      location: 'Scrap Yard',
      status: 'DECOMMISSIONED',
      synthetic: 1
    }).isActive).toBe(false);
  });

  it('refuses non-synthetic source records', () => {
    expect(() => mapFactoryVoiceMachine({
      machine_id: 'M-102',
      machine_name: 'Hydraulic Press',
      location: 'Press Shop',
      status: 'RUNNING',
      synthetic: 0
    })).toThrow(/non-synthetic/);
  });
});
