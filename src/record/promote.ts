/**
 * Which tier a record lands in.
 *
 * The rule is provenance, and provenance is checked rather than trusted. Nobody approves
 * anything, so the check has to be mechanical. See docs/design.md 9.2.
 */
import type { MemoryRecord, Provenance, Tier } from './types.ts';

export interface PromotionDecision {
  tier: Tier;
  provenance: Provenance;
  /** Set when a claim was not backed and the record was demoted rather than rejected. */
  demotedBecause?: string;
}

export function decidePromotion(
  record: Pick<MemoryRecord, 'provenance' | 'quote' | 'evidence'>,
): PromotionDecision {
  switch (record.provenance) {
    case 'stated':
      // The validator has already enforced the quote, so reaching here means it is present.
      return { tier: 'shared', provenance: 'stated' };

    case 'derived': {
      const verified = (record.evidence ?? []).some((e) => e.verified === true);
      if (verified) return { tier: 'shared', provenance: 'derived' };
      return {
        tier: 'local',
        provenance: 'inferred',
        demotedBecause:
          'no evidence item could be verified, so this is a reading of the code rather than a derivation; kept local',
      };
    }

    case 'imported':
      // Backed by a real commit, but nobody has confirmed the reading. Shared, ranked below
      // derived, and marked. A store only one person can see does not solve the empty-store
      // problem.
      return { tier: 'shared', provenance: 'imported' };

    case 'inferred':
    default:
      return { tier: 'local', provenance: 'inferred' };
  }
}
