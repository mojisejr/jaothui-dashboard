export type Actor = "team" | "owner" | "oracle" | "worker";
export type Source = Exclude<Actor, "worker">;
export type Subject = "dashboard" | "web" | "mobile" | "event" | "other";
export interface Intake {
  key: string; // UUID
  title: string;
  kind: "bug" | "feature" | "other";
  system: Subject;
  note: string;
  urgent: boolean;
  images: string[]; // opaque signed upload receipts, exchanged for storage paths server side
}
export interface Proposal {
  reason: string;
  suggestion: string;
  impact: string;
  cost: string;
  risk: string;
  scope: string;
  sha?: string;
}
export type State =
  | "queued"
  | "active"
  | "decision"
  | "completed"
  | "failed"
  | "paused"
  | "cancelled";
export interface Job extends Omit<Intake, "key" | "images" | "note"> {
  id: number;
  version: number;
  source: Source;
  state: State;
  created: string;
  updated: string;
  summary: string; // public safe
  approval?: { scope: string; sha?: string; expires: string; version: number };
  decisionExpires?: string;
  recovering?: boolean;
  note?: string;
  images?: string[];
  proposal?: Proposal;
  checkpoint?: string; // owner or worker only
}
export interface Notice {
  id: number;
  jobId?: number;
  kind: string;
  text: string;
  created: string;
  read: boolean;
}
export interface ShiftDigest {
  created: string;
  day: number;
  calls?: number;
  latency?: number;
  audits?: number;
  prs?: number;
  decisions?: number;
  errors?: number;
  checked: number;
  passed: number;
  reserved: boolean;
  blocked: boolean;
}
export interface Feed {
  shiftDigest?: ShiftDigest;
  activeInspections?: number;
  ownerEnabled?: boolean;
  dispatchEnabled?: boolean;
  personalCode?: boolean;
  decisionsEnabled?: boolean;
  intakeEnabled?: boolean;
  owner: boolean;
  jobs: Job[];
  notices: Notice[];
  now: string;
}
export interface Decision {
  id: number;
  version: number;
  choice:
    | "approve"
    | "revise"
    | "reject"
    | "pause"
    | "resume"
    | "cancel"
    | "prioritize";
  comment: string;
}
export interface Claim {
  job: Job;
  lease: string;
}
export interface Finish {
  id: number;
  lease: string;
  state: "completed" | "failed" | "paused" | "decision";
  summary: string;
  checkpoint: string;
  proposal?: Proposal;
}
