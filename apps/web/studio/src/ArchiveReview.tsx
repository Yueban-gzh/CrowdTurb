import { useEffect, useRef, useState } from "react";
import { ArrowRight, Box, FileArchive, LoaderCircle, Pause, Play, X } from "lucide-react";
import SceneView from "./SceneView";
import { countsAt, timing } from "./model.mjs";
import { candidateLabels } from "./run-model.mjs";
import { BUILDING_COMPARISON, type BuildingRecommendation } from "./building-recommendation";
import type { ReviewOrigin } from "./paired-review";
import "./archive-review.css";

// Keep the review independent of the editor, local draft storage and the live run ID.
export default function ArchiveReview({ onOpen, sample = false, source }: { onOpen?: () => void; sample?: boolean; source?: ReviewOrigin }) {
  const file = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [review, setReview] = useState<any>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function open(zip?: File) {
    setError("");
    if (zip && zip.size > 32 * 1024 ** 2) {
      setError("ZIP 超过 32 MiB，请在命令行使用 tools/run_archive.py verify 校验。");
      return;
    }
    onOpen?.();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      if (!zip) {
        const asset = await fetch(new URL("./assets/two-floor-demo.zip", import.meta.url), { signal: controller.signal });
        if (!asset.ok) throw new Error("示例归档加载失败，请重试。");
        zip = new File([await asset.blob()], "two-floor-demo.zip", { type: "application/zip" });
      }
      if (source) {
        const bytes = await crypto.subtle.digest("SHA-256", await zip.arrayBuffer());
        const digest = Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");
        if (digest !== source.zip_sha256) throw new Error("ZIP 与报告记录的文件摘要不一致，请选择原始归档。");
      }
      const response = await fetch("/api/workbench/archives/inspect", {
        method: "POST", body: zip, headers: { "Content-Type": "application/zip" }, signal: controller.signal,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message || "归档校验失败，请检查文件。");
      if (source && (data.manifest.run.run_id !== source.run_id ||
        data.views[source.view]?.trajectory.input_hash !== source.input_hash)) {
        throw new Error("归档缺少报告所引用的运行或方案轨迹。");
      }
      for (const [key, view] of Object.entries<any>(data.views)) {
        view.stats = timing(view.trajectory);
        view.native = view.layout;
        view.key = key;
      }
      if (!controller.signal.aborted) setReview(data);
    } catch (e: any) {
      if (!controller.signal.aborted) setError(e instanceof TypeError || e instanceof SyntaxError
        ? "无法读取本地服务的响应，请检查工作台连接后重试。" : e.message);
    } finally {
      if (request.current === controller) { setBusy(false); request.current = null; }
    }
  }
  if (sample) return <>
    <button className="navigation-action" disabled={busy} onClick={() => void open()}>
      <Box size={19} /><span><b>{busy ? "正在加载示例…" : "查看示例回放"}</b>
      <small>双层展厅 · 72 人全部离场 · 只读</small></span><ArrowRight size={15} />
    </button>
    {error && <p className="parameter-error" role="alert">{error}</p>}
    {review && <Player review={review} onClose={() => setReview(null)} />}
  </>;
  return <div className="archive-action review-open">
    <div>
      <strong>{source ? `回放 ${source.run_id} / ${source.view}` : "只读回放 · 打开收到的 ZIP"}</strong>
      <p>{source ? `请选择原始 ZIP：${source.zip.split(/[\\/]/).at(-1)}` : "本地工作台会校验场景、轨迹和分析。支持标准归档与 Building 910 专项包，不写入项目或覆盖草稿。"}</p>
    </div>
    <input hidden ref={file} aria-label="选择运行归档 ZIP" type="file" accept=".zip,application/zip"
      onChange={e => { const zip = e.target.files?.[0]; e.target.value = ""; if (zip) void open(zip); }} />
    <button className="outlined" type="button" disabled={busy} onClick={() => file.current?.click()}>
      <FileArchive size={16} />打开运行归档
    </button>
    {busy && <p role="status"><LoaderCircle size={14} className="spin" /> 正在核对各方案，较大的归档需要更多时间。
      <button onClick={() => request.current?.abort()}>停止等待</button></p>}
    {error && <p className="parameter-error" role="alert">{error}</p>}
    {review && <Player review={review} initialKey={source?.view} onClose={() => setReview(null)} />}
  </div>;
}

function Player({ review, onClose, initialKey = "baseline" }: { review: any; onClose: () => void; initialKey?: string }) {
  const { manifest, views, comparison } = review;
  const assessment: BuildingRecommendation | null = review.recommendation ?? null;
  const dialog = useRef<HTMLDialogElement>(null);
  const [key, setKey] = useState(initialKey);
  const [floor, setFloor] = useState(-1);
  const [dimension, setDimension] = useState("3d");
  const [heat, setHeat] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const view = views[key], { horizon, complete, initial, remaining } = view.stats;
  const counts = countsAt(view.trajectory, view.scene, time);
  const origin = manifest.run.reconstruction;
  const row = comparison?.candidates?.find((c: any) => c.candidate_id === key);
  const status = assessment?.outcomes[key] ?? row?.status;
  const label = (id: string) => {
    const layout = comparison?.candidates?.find((candidate: any) => candidate.candidate_id === id);
    return id === "baseline" ? "原方案" : layout?.candidate_revision ? `布局 V${layout.candidate_revision}` : id;
  };

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    if (!playing) return;
    let last = performance.now(), frame = 0;
    function tick(now: number) {
      const delta = Math.min(0.2, (now - last) / 1000);
      last = now;
      setTime(t => Math.min(t + delta, horizon));
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, horizon]);
  useEffect(() => { if (time >= horizon) setPlaying(false); }, [time, horizon]);

  return <dialog className="archive-player" ref={dialog} aria-label="归档只读回放"
    onCancel={onClose} onKeyDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    <header>
      <div><h2>{view.native.meta.name || "双层场馆"} · 只读回放</h2>
        <small>STDDN 仿真 · {manifest.run.run_id}</small></div>
      <button aria-label="关闭归档回放" onClick={onClose}><X size={20} /></button>
    </header>
    <div className="review-controls">
      <select aria-label="归档方案" value={key} onChange={e => {
        setKey(e.target.value); setPlaying(false); setTime(Math.min(time, views[e.target.value].stats.horizon));
      }}>
        {Object.entries<any>(manifest.views).map(([id, item]) =>
          <option value={id} key={id} disabled={!views[id]}>
            {id === "baseline" ? "原方案" : id} · V{item.scene_revision}{!views[id] && "（缺少原生布局）"}
          </option>)}
      </select>
      <select aria-label="归档楼层" value={floor} onChange={e => setFloor(Number(e.target.value))}>
        <option value="-1">全部楼层</option><option value="0">一层</option><option value="1">二层</option>
      </select>
      {["2d", "3d"].map(d => <button key={d} aria-pressed={dimension === d}
        onClick={() => setDimension(d)}>{d.toUpperCase()}</button>)}
      <button aria-pressed={heat} onClick={() => setHeat(!heat)}>热力图</button>
      <span>{status && candidateLabels[status]}　初始 {initial} 人 · 末帧剩余 {remaining} 人 · {complete == null ? "未全部离场" : "全部离场 " + complete.toFixed(2) + " s"}</span>
    </div>
    <div className="review-viewport">
      <SceneView view={view} native={view.native} time={time} floor={floor} selected="" onSelect={() => {}}
        dimension={dimension} exploded={floor < 0} cutaway heat={heat} grid={false} people reset={0}
        label={"归档 " + key} labels legend={false} focus={0} editing={false} hotspotFocus={0} showFloorplan={false} />
    </div>
    <div className="review-controls review-timeline">
      <button aria-label={playing ? "暂停归档" : "播放归档"} onClick={() => {
        if (time >= horizon) setTime(0);
        setPlaying(!playing);
      }}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
      <input aria-label="归档回放时间" type="range" min="0" max={horizon} step="any" value={time}
        onChange={e => { setPlaying(false); setTime(Number(e.target.value)); }} />
      <span>{time.toFixed(2)} / {horizon.toFixed(2)} s</span>
    </div>
    <footer>
      <strong>全场在场 {counts.present} 人 · 已离场 {counts.exited} 人</strong>
      <span>位置与热力取自 {counts.sampleTime.toFixed(2)} s 保存帧，人数按离场事件更新。</span>
      {assessment && Object.keys(assessment.outcomes).length > 0 && <div className="archive-assessment" aria-label="归档建议摘要">
        <strong>{assessment.preferred.length ? `本次建议 ${assessment.preferred.map(label).join("、")}` : "没有符合综合改善条件的候选"}</strong>
        {assessment.fastest.length > 0 && <span>清空最快 {assessment.fastest.map(label).join("、")}</span>}
        {assessment.fewest_remaining.length > 0 && <span>剩余最少 {assessment.fewest_remaining.map(label).join("、")}</span>}
        {assessment.lowest_congestion.length > 0 && <span>拥堵最低 {assessment.lowest_congestion.map(label).join("、")}</span>}
        {comparison?.format !== BUILDING_COMPARISON && <small>按当前规则复核历史记录</small>}
      </div>}
      {origin && <span>原始运行 {origin.source_runs[key]} · 网格、分析与比较由本地重建。</span>}
      <details><summary>复核信息与文件摘要</summary>
        <p>输入 SHA-256　{view.trajectory.input_hash}</p>
        <p>模型 SHA-256　{view.trajectory.model_sha256}</p>
        {manifest.notes.map((note: string, i: number) => <p key={i}>{note}</p>)}
        <p>校验通过表示包内记录一致，未重新运行模型，不能据此确认数据来源或场馆安全。</p>
      </details>
    </footer>
  </dialog>;
}
