type RunOrigin = { run_id: string; view: string; input_hash: string };
export type ReviewOrigin = RunOrigin & { zip: string; zip_sha256: string };
export type EvidenceOrigin = RunOrigin | ReviewOrigin;
type Metrics = { remaining: number; completion_s: number | null; mean_presence_s: number; congestion_m2s: Record<string, number> };
type Pair = {
  origin: EvidenceOrigin; metrics: Metrics; remaining_delta: number;
  time_metric: "completion_s" | "mean_presence_s"; time_delta_s: number; congestion_delta_m2s: Record<string, number>;
};
type Group = { group: string; baseline: EvidenceOrigin; baseline_metrics: Metrics; initial_state_hash: string; candidates: Record<string, Pair> };
type Candidate = {
  candidate: string; baseline_width_m?: number; candidate_width_m?: number; matched_starts: number;
  fastest_in_all_supplied_groups: boolean; overall: string; reasons: string[];
};
export type PairedReport = {
  parameter: { type: "stair_width" | "passage_width" | "exit_width" | "layout"; floor_index?: number; target_id?: string };
  minimum_starts: number; time_margin_s: number; horizon_s: number; population: number; groups: Group[]; candidates: Candidate[];
  assessment_time_basis?: "completion_only";
};

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const count = (value: unknown): value is number => finite(value) && Number.isSafeInteger(value) && value >= 0;
const nonnegative = (value: unknown): value is number => finite(value) && value >= 0;
const sha256 = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function origin(value: unknown, saved: boolean): value is EvidenceOrigin {
  return object(value) && nonempty(value.run_id) && nonempty(value.view) && sha256(value.input_hash)
    && (saved || (nonempty(value.zip) && sha256(value.zip_sha256)));
}

function metrics(value: unknown): value is Metrics {
  return object(value) && count(value.remaining) && (value.completion_s === null || nonnegative(value.completion_s))
    && nonnegative(value.mean_presence_s) && object(value.congestion_m2s) && nonnegative(value.congestion_m2s.official)
    && Object.values(value.congestion_m2s).every(nonnegative);
}

function pair(value: unknown, saved: boolean): value is Pair {
  return object(value) && origin(value.origin, saved) && metrics(value.metrics) && Number.isSafeInteger(value.remaining_delta)
    && (value.time_metric === "completion_s" || value.time_metric === "mean_presence_s") && finite(value.time_delta_s)
    && object(value.congestion_delta_m2s) && finite(value.congestion_delta_m2s.official)
    && Object.values(value.congestion_delta_m2s).every(finite);
}

function group(value: unknown, saved: boolean): value is Group {
  return object(value) && nonempty(value.group) && sha256(value.initial_state_hash) && origin(value.baseline, saved)
    && metrics(value.baseline_metrics) && object(value.candidates) && Object.keys(value.candidates).length > 0
    && Object.values(value.candidates).every(row => pair(row, saved));
}

function candidate(value: unknown, layout: boolean): value is Candidate {
  return object(value) && nonempty(value.candidate) && (layout || (nonnegative(value.baseline_width_m) && nonnegative(value.candidate_width_m)))
    && count(value.matched_starts) && typeof value.fastest_in_all_supplied_groups === "boolean"
    && ["综合优势待复核", "未形成一致改善", "已测条件一致支持改善"].includes(String(value.overall))
    && Array.isArray(value.reasons) && value.reasons.every(nonempty);
}

export function readPairedReport(value: unknown, saved = false): PairedReport {
  const invalid = saved ? "复核服务返回了不完整的报告。" : "报告内容不完整或格式不匹配。请选择归档配对复核工具生成的 review.json。";
  if (!object(value) || !object(value.parameter) || !count(value.minimum_starts) || value.minimum_starts < 2
    || !nonnegative(value.time_margin_s) || !nonnegative(value.horizon_s) || !count(value.population) || value.population === 0
    || !Array.isArray(value.groups) || !value.groups.length || !value.groups.every(row => group(row, saved))
    || !Array.isArray(value.candidates) || !value.candidates.length) throw new Error(invalid);
  const { type, floor_index, target_id } = value.parameter;
  if (type !== "stair_width" && type !== "layout" && (!(type === "passage_width" || type === "exit_width")
    || (floor_index !== 0 && floor_index !== 1) || !nonempty(target_id))) throw new Error(invalid);
  if (!value.candidates.every(row => candidate(row, type === "layout"))) throw new Error(invalid);
  const groups: Group[] = value.groups;
  const candidates: Candidate[] = value.candidates;
  const names = new Set(groups.map(g => g.group));
  const starts = new Set(groups.map(g => g.initial_state_hash));
  if (names.size !== groups.length || starts.size !== groups.length) throw new Error("报告包含重复的起点组，请重新复核归档。");
  const counts = new Map<string, number>();
  for (const g of groups) for (const id of Object.keys(g.candidates)) counts.set(id, (counts.get(id) ?? 0) + 1);
  if (new Set(candidates.map(c => c.candidate)).size !== counts.size || candidates.length !== counts.size
      || candidates.some(c => counts.get(c.candidate) !== c.matched_starts)) throw new Error(invalid);
  return { parameter: { type, floor_index: typeof floor_index === "number" ? floor_index : undefined,
      target_id: typeof target_id === "string" ? target_id : undefined },
    minimum_starts: value.minimum_starts, time_margin_s: value.time_margin_s, horizon_s: value.horizon_s,
    assessment_time_basis: value.assessment_time_basis === "completion_only" ? "completion_only" : undefined,
    population: value.population, groups, candidates };
}
