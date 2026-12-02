// The wire helpers of lib/planning.ts.
import { describe, expect, it } from 'vitest';
import { spikeNote } from './planning';

describe('spikeNote', () => {
  it('says how many spikes an average ignores, singular and plural, and nothing for none (0.9.2-3)', () => {
    expect(spikeNote(1)).toBe('1 uitschieter genegeerd');
    expect(spikeNote(2)).toBe('2 uitschieters genegeerd');
    expect(spikeNote(0)).toBeNull();
    expect(spikeNote(undefined)).toBeNull();
  });
});
