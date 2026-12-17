import { useEffect, useRef, useState } from "react";
import { mergeWallSegments, wallSuggestions } from "./floorplan.mjs";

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
  const [merge, setMerge] = useState(false);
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
  const options = useRef<HTMLDivElement>(null);
  function locate(index: number) {
    setActive(lines[index].id);
    options.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }
  const selectedLines = lines.filter(line => chosen.has(line.id));
  const walls = merge ? mergeWallSegments(selectedLines) : selectedLines;
  const current = lines.findIndex(line => line.id === active);
  const markerWidth = Math.max(crop[2] - crop[0], crop[3] - crop[1]) / 650;
  return <dialog ref={dialog} className="wall-review" aria-label="核对识别墙线" onCancel={(e) => { e.preventDefault(); onClose(); }}>
    <header><div><h2>核对识别墙线</h2><p>L{floor + 1} · {plan.file_name}</p></div><button onClick={onClose} aria-label="关闭墙线核对">×</button></header>
    <div className="wall-review-body">
      <svg role="img" aria-label="图纸与候选墙线" viewBox={[crop[0], crop[1], crop[2] - crop[0], crop[3] - crop[1]].join(" ")}>
        <image href={plan.data_url} width={plan.width_px} height={plan.height_px} opacity=".65" preserveAspectRatio="none" />
        {/* Wide targets below the strokes keep close parallel lines individually clickable. */}
        {[true, false].map(hit => lines.map((line, index) => {
          const [[x1, y1], [x2, y2]] = line.pixels;
          const selected = chosen.has(line.id);
          return <line key={line.id} data-wall={hit ? undefined : index + 1}
            x1={x1} y1={y1} x2={x2} y2={y2} vectorEffect="non-scaling-stroke"
            strokeWidth={hit ? 15 : current === index ? 5 : selected ? 3.5 : 2}
            stroke={hit ? "transparent" : selected ? "#175bd5" : "#bd6107"}
            onPointerEnter={() => locate(index)}
            onClick={() => { locate(index); toggle(line.id); }} />;
        }))}
        {current >= 0 && (() => {
          const line = lines[current];
          const [[x1, y1], [x2, y2]] = line.pixels;
          const x = Math.max(crop[0] + 19 * markerWidth, Math.min(crop[2] - 19 * markerWidth, (x1 + x2) / 2));
          const mid = (y1 + y2) / 2;
          const y = mid + (mid < crop[1] + 40 * markerWidth ? 23 : -23) * markerWidth;
          const color = chosen.has(line.id) ? "#175bd5" : "#a84b00";
          return <g pointerEvents="none" aria-hidden="true">
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="white" strokeDasharray="5 5"
              vectorEffect="non-scaling-stroke" strokeWidth="1.5" />
            {line.pixels.map(([cx, cy]: number[], i: number) =>
              <circle key={i} cx={cx} cy={cy} r={5 * markerWidth} fill={color} stroke="white" strokeWidth={markerWidth * 2} />)}
            <g transform={`translate(${x} ${y}) scale(${markerWidth})`}>
              <rect x="-18" y="-12" width="36" height="24" rx="6" fill={color} stroke="white" />
              <text textAnchor="middle" y="5" fontSize="15" fontWeight="bold" fill="white">{current + 1}</text>
            </g>
          </g>;
        })()}
      </svg>
      <div className="wall-review-list">
        <p>{!loading && !error && <strong>检测到 {lines.length} 条候选线。<br /></strong>}点橙线选中，再点蓝线取消。图上编号对应列表高亮项。跳过图框、标注和门洞。</p>
        {loading ? <p role="status">正在分析原图…</p> : error ? <><p role="alert">{error}</p><button onClick={() => setAttempt((n) => n + 1)}>重新识别</button></> : lines.length === 0 ? <p>本层范围内没有可加入的墙线，可回去手动描绘。</p> : <>
          <div ref={options} className="wall-review-options">{lines.map((line, index) => <label key={line.id} data-active={active === line.id} onMouseEnter={() => setActive(line.id)} onFocus={() => setActive(line.id)}>
            <input type="checkbox" checked={chosen.has(line.id)} onChange={() => toggle(line.id)} />
            <span>候选墙线 {index + 1}</span><small>{Math.hypot(line.b[0] - line.a[0], line.b[1] - line.a[1]).toFixed(2)} m</small>
          </label>)}</div>
          <button disabled={chosen.size === 0} onClick={() => setChosen(new Set())}>取消全部勾选</button>
        </>}
      </div>
    </div>
    <footer>
      <label><input type="checkbox" role="switch" checked={merge} onChange={e => setMerge(e.target.checked)} /> 合并共线且相接或重叠的墙段</label>
      <button className="outlined" onClick={onClose}>返回编辑</button><button className="run-button" disabled={loading || !chosen.size} onClick={() => onApply(walls)}>加入 {walls.length} 段墙</button></footer>
  </dialog>;
}
