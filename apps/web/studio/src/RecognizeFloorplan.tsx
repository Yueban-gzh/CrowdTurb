import { useEffect, useRef, useState } from "react";
import { wallSuggestions } from "./floorplan.mjs";

async function json(path: string, signal: AbortSignal, start = false) {
  const response = await fetch(path, start ? { method: "POST", body: "{}", headers: { "Content-Type": "application/json" }, signal } : { signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || "墙线识别服务暂不可用。");
  return data;
}

export default function RecognizeFloorplan({ scene, floor, onApply, onClose }: any) {
  const plan = scene.floors[floor].meta.floorplan;
  const dialog = useRef<HTMLDialogElement>(null);
  const [lines, setLines] = useState<any[]>([]), [chosen, setChosen] = useState(new Set<string>());
  const [active, setActive] = useState(""), [error, setError] = useState(""), [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const crop = plan.crop_px || [0, 0, plan.width_px, plan.height_px];

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController(), { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function readResult(endpoint: string, start = false) {
      try {
        const { job } = await json(endpoint, signal, start);
        if (signal.aborted) return;
        if (job?.status === "succeeded") {
          const options = wallSuggestions(job.draft, plan, scene.floors[floor].geometry.size, scene.floors[floor].geometry.walls || []);
          setLines(options);
          setChosen(new Set());
          setActive("");
          setLoading(false);
          return;
        }
        if (job?.status === "failed") throw new Error(job.error || "暂未识别出墙线。");
        timer = setTimeout(() => readResult(endpoint), 500);
      } catch (e: any) {
        if (!signal.aborted) { setError(e.message); setLoading(false); }
      }
    }
    async function submit() {
      setLoading(true);
      setError("");
      try {
        const sha256 = scene.floorplan_hashes?.[floor];
        if (!sha256) throw new Error("这张底图没有关联原图，请重新导入原图后识别。");
        const params = new URLSearchParams({ floor: String(floor), sha256, filename: plan.file_name });
        const { images } = await json("/api/workbench/floorplans?" + params, signal);
        if (!images[0]) throw new Error("本地没有这张原图，请重新导入原图后识别。");
        await readResult("/api/workbench/floorplans/" + encodeURIComponent(images[0].image_id) + "/parse", true);
      } catch (e: any) {
        if (!signal.aborted) { setError(e.message); setLoading(false); }
      }
    }
    submit();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [attempt, scene, floor, plan]);

  function toggle(id: string) {
    setActive(id);
    setChosen((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  const markerWidth = Math.max(crop[2] - crop[0], crop[3] - crop[1]) / 650;
  return <dialog ref={dialog} className="wall-review" aria-label="核对识别墙线" onCancel={(e) => { e.preventDefault(); onClose(); }}>
    <header><div><h2>核对识别墙线</h2><p>L{floor + 1} · {plan.file_name}</p></div><button onClick={onClose} aria-label="关闭墙线核对">×</button></header>
    <div className="wall-review-body">
      <svg role="img" aria-label="图纸与候选墙线" viewBox={[crop[0], crop[1], crop[2] - crop[0], crop[3] - crop[1]].join(" ")}>
        <image href={plan.data_url} width={plan.width_px} height={plan.height_px} opacity=".65" preserveAspectRatio="none" />
        {lines.map((line, index) => {
          const [[x1, y1], [x2, y2]] = line.pixels;
          return <g key={line.id} onClick={() => toggle(line.id)}>
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={markerWidth * 8} />
            <line x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={markerWidth * (active === line.id ? 4 : 2)}
              stroke={chosen.has(line.id) ? "#175bd5" : "#b76b13"}><title>{`候选墙线 ${index + 1}`}</title></line>
          </g>;
        })}
      </svg>
      <div className="wall-review-list">
        <p>只选能确认的实体墙段。走廊和门洞留空，疏散箭头、文字和比例尺保留在底图上。</p>
        {loading ? <p role="status">正在分析原图…</p> : error ? <><p role="alert">{error}</p><button onClick={() => setAttempt((n) => n + 1)}>重新识别</button></> : lines.length === 0 ? <p>本层范围内没有可加入的墙线，可回去手动描绘。</p> : <>
          <div className="wall-review-options">{lines.map((line, index) => <label key={line.id} onMouseEnter={() => setActive(line.id)}>
            <input type="checkbox" checked={chosen.has(line.id)} onChange={() => toggle(line.id)} />
            <span>候选墙线 {index + 1}</span><small>{Math.hypot(line.b[0] - line.a[0], line.b[1] - line.a[1]).toFixed(2)} m</small>
          </label>)}</div>
          <button disabled={chosen.size === 0} onClick={() => setChosen(new Set())}>取消全部勾选</button>
        </>}
      </div>
    </div>
    <footer><button className="outlined" onClick={onClose}>返回编辑</button><button className="run-button" disabled={loading || !chosen.size} onClick={() => onApply(lines.filter((line) => chosen.has(line.id)))}>加入 {chosen.size} 段墙</button></footer>
  </dialog>;
}
