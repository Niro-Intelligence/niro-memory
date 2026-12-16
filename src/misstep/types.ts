/**
 * Missteps: the moments an agent said something confidently and then had to take it back.
 *
 * This is not code memory. It is about the agent, not about the codebase, so it is stored
 * separately, kept out of recall, and never written into the repository being worked on.
 * "The agent was confidently wrong about X" does not belong in somebody's git history.
 *
 * The point of collecting these is the `would_have_caught_it` field. Every entry is a small
 * specification for a tool that does not exist yet.
 */

/**
 * Categories derived from real missteps rather than invented up front. Each one names the
 * SHAPE of the mistake, because the shape is what a future tool would have to detect.
 */
export const MISSTEP_CATEGORIES = [
  /** Tested on one sample, assumed it held everywhere. */
  'generalised-from-one-sample',
  /** The write path and the read path disagreed; one side was implemented and not the other. */
  'asymmetric-implementation',
  /** A shared helper did something extra that broke a caller with different needs. */
  'shared-helper-side-effect',
  /** A rule that was right in one place was applied somewhere it did not belong. */
  'rule-applied-too-broadly',
  /** State was set and never cleared, so a condition could only ever fire once. */
  'state-never-cleared',
  /** Context was derived from the wrong source, such as the working directory. */
  'context-from-wrong-source',
  /** Asserted as fact without running or reading anything that would confirm it. */
  'asserted-without-checking',
  /** Trusted documentation that the code or history had since contradicted. */
  'stale-source-trusted',
  /** Read one branch or one caller and concluded about all of them. */
  'partial-read',
  /** A specific detail that sounded right and was never real. */
  'invented-detail',
] as const;
export type MisstepCategory = (typeof MISSTEP_CATEGORIES)[number];

/** What actually corrected it. The cheap ones are the interesting ones. */
export const SURFACED_BY = [
  'user-correction',
  'test-run',
  'measurement',
  'second-sample',
  'tool-output',
  'own-recheck',
  'runtime-failure',
] as const;
export type SurfacedBy = (typeof SURFACED_BY)[number];

/** Roughly how much work was built on the claim before it was caught. */
export const COSTS = ['none', 'minutes', 'hours', 'days'] as const;
export type Cost = (typeof COSTS)[number];

/**
 * The eleven patterns from the study of 333 withdrawn claims ("Confident and Wrong", 2026).
 * A category names the shape of the reasoning slip; a pattern names how the wrong claim got
 * through, which is what decides the check that would stop it. They overlap on purpose, so
 * an entry carries both. Optional, so every entry written before this existed still reads.
 */
export const PATTERNS = [
  /** A mechanism that explains the symptom is stated as the cause, without the line doing it. */
  'plausible-explanation-as-fact',
  /** One branch, file or window of lines is taken as the whole behaviour. */
  'partial-view-as-complete',
  /** A document, cache, commit message or memory note is taken as the code as it is now. */
  'old-source-as-current',
  /** One language, repository or configuration is taken to stand for all of them. */
  'one-example-as-rule',
  /** The number is accepted without questioning how it was measured. */
  'wrong-measurement',
  /** Code, test data and tests share the same wrong assumption, so the check passes. */
  'self-confirming-check',
  /** Some callers are fixed and others the search never found are left as they were. */
  'local-fix-misses-related',
  /** Another agent's finding is repeated as verified, without what it searched. */
  'relayed-claim-loses-uncertainty',
  /** After a correction, the opposite claim is stated with no evidence of its own. */
  'correction-overshoots',
  /** A lesson that was already recorded was not applied to a differently shaped task. */
  'lesson-not-reapplied',
  /** An action was judged by its purpose and its side effect was missed. */
  'unexpected-side-effect',
] as const;
export type Pattern = (typeof PATTERNS)[number];

/** Whether a code graph tool was asked before the claim was made. */
export const GRAPH_CONSULTED = ['yes', 'no', 'unavailable'] as const;
export type GraphConsulted = (typeof GRAPH_CONSULTED)[number];

export interface Misstep {
  id: string;
  at: string;
  category: MisstepCategory | string;
  /**
   * What was being built, for a reader who was not there.
   *
   * Added after the first eight entries turned out to be unreadable a day later. They said
   * things like "the coupling detector" and "the design" with no project, no file and no
   * numbers, so nobody could tell what any of it referred to. An entry has to stand alone.
   */
  context: string;
  /** What was asserted, in the agent's own words where possible. */
  claim: string;
  /** What made it look true at the time. Without this the entry teaches nothing. */
  basis: string;
  /** What turned out to be the case. */
  reality: string;
  surfaced_by: SurfacedBy | string;
  cost: Cost | string;
  /**
   * What would have caught it earlier. This is the payload: every entry is a small
   * specification for a tool that does not exist yet.
   */
  would_have_caught_it: string;
  /**
   * Concrete artifacts anyone can go and check: real counts, real output, file paths,
   * commit ids. Without these an entry is an anecdote rather than evidence.
   */
  evidence: string[];
  repo?: string;
  files?: string[];
  tags?: string[];
  pattern?: Pattern | string;
  /**
   * Whether a code graph was asked before the claim. "unavailable" when no graph was
   * connected, which keeps those entries out of any measure of whether the graph helps.
   */
  graph_consulted?: GraphConsulted | string;
  /**
   * The commit checked out in `repo` when the entry was written, so a later reader can tell
   * whether the code has moved on since. Filled by the server, never by the agent, and left
   * out when it cannot be known for sure.
   */
  commit?: string;
}
