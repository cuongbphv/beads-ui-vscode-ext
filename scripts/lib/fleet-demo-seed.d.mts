/** Types for the parts of fleet-demo-seed.mjs that the suite checks. */
export interface DemoTranscript {
  /** Relative to the demo's agent home. */
  path: string;
  text: string;
  active: boolean;
  secondsAgo?: number;
}

export function buildFleetTranscripts(options: { workspace: string; worktreeRoot: string; now: Date }): DemoTranscript[];
export function buildHandoffs(now: Date): { file: string; text: string }[];
