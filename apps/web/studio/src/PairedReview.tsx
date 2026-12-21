import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { api } from "./data";
import { readPairedReport } from "./paired-review";
import PairedResult from "./PairedResult";

const endpoint = "/api/workbench/paired-review";
type RunOption = { run_id: string; scene_name: string; created_at: string | null; cohort: string; widths?: number[]; layouts?: string[];
  parameter: ReturnType<typeof readPairedReport>["parameter"] };

const labelKey = (runId: string) => `archflow.studio.station-label.v1:${runId}`;
const dateLabel = (run: RunOption) => run.created_at ? new Date(run.created_at).toLocaleString("zh-CN", { hour12: false }) : "";

function loadLabels(runs: RunOption[]) {
  const labels = new Map<string, string>();
  try {
    for (const run of runs) {
      const name = localStorage.getItem(labelKey(run.run_id));
      if (name) labels.set(run.run_id, name);
    }
  } catch { /* The saved scene name remains available if browser storage is blocked. */ }
  return labels;
}

export default function PairedReview({ onOpen, currentRunId }: { onOpen?: () => void; currentRunId?: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button className="outlined" type="button" onClick={() => { onOpen?.(); setOpen(true); }}>多起点复核</button>
    {open && <Report currentRunId={currentRunId} onClose={() => setOpen(false)} />}
  </>;
}

function Report({ onClose, currentRunId }: { onClose: () => void; currentRunId?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const selection = useRef<HTMLSelectElement>(null);
  const [report, setReport] = useState<ReturnType<typeof readPairedReport> | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [fromArchive, setFromArchive] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [available, setAvailable] = useState<{ runs: RunOption[]; max_groups: number } | null>(null);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [first, setFirst] = useState("");
  const [others, setOthers] = useState<string[]>([]);
  const [labels, setLabels] = useState(() => new Map<string, string>());
  const [labelError, setLabelError] = useState("");
  const request = useRef<AbortController>(null);
  const anchor = available?.runs.find(run => run.run_id === first);
  const related = available?.runs.filter(run => run.run_id !== first && run.cohort === anchor?.cohort) ?? [];
  const selectedRuns = anchor ? [anchor, ...related.filter(run => others.includes(run.run_id))] : [];
  const titleFor = (run: RunOption) => labels.get(run.run_id)?.trim() || run.scene_name;
  const reportTitles = new Map(selectedRuns.map(run => [run.run_id, titleFor(run)]));
  const showSelection = !report || selecting;
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    setLoadError("");
    api(endpoint, undefined, controller.signal).then((data: { runs: RunOption[]; max_groups: number }) => {
      if (controller.signal.aborted) return;
      setAvailable(data);
      setLabels(loadLabels(data.runs));
      setFirst(data.runs.find(run => run.run_id === currentRunId)?.run_id ?? data.runs[0]?.run_id ?? "");
      setOthers([]);
    }).catch((reason: Error) => { if (!controller.signal.aborted) setLoadError(reason.message); });
    return () => controller.abort();
  }, [currentRunId, attempt]);
  useEffect(() => { if (selecting) selection.current?.focus(); }, [selecting]);

  function rename(runId: string, value: string) {
    setLabels(current => new Map(current).set(runId, value));
    setLabelError("");
    try {
      if (value.trim()) localStorage.setItem(labelKey(runId), value.trim());
      else localStorage.removeItem(labelKey(runId));
    } catch { setLabelError("这个浏览器无法保存名称，本次对比仍可使用。"); }
  }

  async function read(file: File) {
    setError(""); setReport(null); setBusy(true);
    try {
      if (file.size > 2 * 1024 ** 2) throw new Error("报告超过 2 MiB，请核对所选文件。");
      setReport(readPairedReport(JSON.parse(await file.text())));
      setFromArchive(true);
      setSelecting(false);
    } catch (error) {
      setError(error instanceof SyntaxError ? "文件不是有效的 JSON，请选择 review.json。" : (error as Error).message);
    } finally { setBusy(false); }
  }

  async function generate() {
    const controller = new AbortController();
    request.current = controller;
    setError(""); setReport(null); setBusy(true);
    try {
      const result = await api(endpoint, { run_ids: selectedRuns.map(run => run.run_id) }, controller.signal);
      if (controller.signal.aborted) return;
      setReport(readPairedReport(result, true));
      setFromArchive(false);
      setSelecting(false);
    } catch (reason) {
      if (!controller.signal.aborted) setError((reason as Error).message);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <dialog className="archive-player paired-review" ref={dialog} aria-label="多起点复核报告"
    onCancel={e => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    <header><div><h2>多组站位对比</h2></div>
      {report && <button type="button" onClick={() => setSelecting(!showSelection)}>{showSelection ? "返回对比结果" : "更换对比记录"}</button>}
      <button type="button" aria-label="关闭多起点复核" onClick={onClose}><X size={20} /></button></header>
    <div className="paired-review-body">
      <section aria-label="选择对比记录" hidden={!showSelection}>
        <p>选择初始站位不同、原方案和候选相同的计算记录。</p>
        {loadError ? <p role="alert">{loadError} <button type="button" className="text-action" onClick={() => setAttempt(n => n + 1)}>重试读取记录</button></p>
          : !available ? <p role="status">正在读取已完成的对比记录…</p>
          : !anchor ? <p>至少完成两组宽度或布局对比后，可以在这里生成复核报告。</p>
          : <>
            <label className="paired-run-anchor">首组对比记录<select ref={selection} value={first} disabled={busy}
              onChange={e => { setFirst(e.target.value); setOthers([]); setReport(null); setError(""); }}>
              {available.runs.map(run => <option key={run.run_id} value={run.run_id} title={run.run_id}>{titleFor(run)} · {dateLabel(run)} · {run.run_id}</option>)}
            </select></label>
            <p>{anchor.layouts ? `候选布局 ${anchor.layouts.join("、")}`
              : `${anchor.parameter.type === "stair_width" ? "楼梯" : `${anchor.parameter.floor_index === 0 ? "一层" : "二层"} ${anchor.parameter.target_id}`} · 候选宽度 ${anchor.widths?.join(" / ")} 米`}</p>
            {related.length ? <fieldset className="paired-run-options" disabled={busy}>
              <legend>其他站位</legend>
              {related.map(run => <label key={run.run_id} title={run.run_id}><input type="checkbox" value={run.run_id} checked={others.includes(run.run_id)}
                disabled={others.length >= available.max_groups - 1 && !others.includes(run.run_id)}
                onChange={e => {
                  setOthers(e.target.checked ? [...others, run.run_id] : others.filter(id => id !== run.run_id));
                  setReport(null); setError("");
                }} /><span><b>{titleFor(run)}</b><small>{dateLabel(run)} · {run.run_id}</small></span></label>)}
            </fieldset> : <p>暂时只有这一组同条件对比。换一组站位，用相同的候选再完成一批对比后即可添加。</p>}
            <details className="paired-review-group paired-labels"><summary>补写站位名称</summary>
              {selectedRuns.map((run, index) => <label key={run.run_id}>第 {index + 1} 组站位名称
                <input value={labels.get(run.run_id) ?? ""} maxLength={60} disabled={busy}
                  placeholder={run.scene_name} onChange={e => rename(run.run_id, e.target.value)} />
                <small>{run.run_id}</small>
              </label>)}
              {labelError && <p className="parameter-error" role="status">{labelError}</p>}
            </details>
            <button type="button" className="outlined" disabled={busy || !others.length} onClick={() => void generate()}>
              {busy ? "正在比较…" : `比较所选记录（${selectedRuns.length} 组）`}
            </button>
          </>}
      </section>
      <details className="paired-review-import" hidden={!showSelection}><summary>导入已有报告</summary>
        <input ref={input} hidden type="file" accept=".json,application/json" aria-label="选择多起点复核报告"
          onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void read(file); }} />
        <button className="outlined" disabled={busy} type="button" onClick={() => input.current?.click()}>打开复核报告</button>
        <p>选择之前保存的 review.json。</p>
      </details>
      {error && <p className="parameter-error" role="alert">{error}</p>}
      {report && !showSelection && <PairedResult report={report} groupTitles={fromArchive ? undefined : reportTitles} />}
    </div>
  </dialog>;
}
