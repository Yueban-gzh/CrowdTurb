import { MotionNote } from "./EvacuationStatus";
import { sampleLive } from "./evacuation.mjs";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Box,
  Clock3,
  Eye,
  Grip,
  Layers,
  LoaderCircle,
  Map,
  Maximize2,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Tags,
  TriangleAlert,
} from "lucide-react";
import { requestLiveWorkbench } from "../../workbench-api.js";
import SceneView from "./SceneView";
import { densityStops } from "./visuals.mjs";

type Props = {
  scene: any;
  sceneName: string;
  onOpenLayout: () => void;
  onOpenHistory: () => void;
};
type TrendPoint = { t: number; v: number };

function presentCount(frame: any) {
  const counts = frame?.counts || [];
  return counts.length > 1 ? (counts[0] || 0) + (counts[1] || 0) : counts[0] || 0;
}

function LiveTrend({ points }: { points: TrendPoint[] }) {
  const host = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = host.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const W = canvas.width,
      H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#93a1b2";
    ctx.font = '10px "Cascadia Mono", monospace';
    if (!points.length) {
      ctx.fillText("等待实时帧", 14, 24);
      return;
    }
    const lastT = points[points.length - 1].t;
    const t0 = Math.max(0, lastT - 30);
    const t1 = Math.max(30, lastT);
    const vMax = Math.max(4, ...points.map((p) => p.v));
    const pad = { left: 28, right: 10, top: 14, bottom: 20 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;
    const xOf = (t: number) => pad.left + ((t - t0) / Math.max(t1 - t0, 1e-9)) * plotW;
    const yOf = (v: number) => pad.top + plotH - (v / vMax) * plotH;
    ctx.strokeStyle = "#e4ebf3";
    ctx.lineWidth = 1;
    for (const ratio of [0, 0.5, 1]) {
      const y = pad.top + plotH * ratio;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(W - pad.right, y);
      ctx.stroke();
    }
    ctx.fillStyle = "#93a1b2";
    ctx.font = '9px "Cascadia Mono", monospace';
    ctx.textAlign = "right";
    ctx.fillText(String(vMax), pad.left - 5, pad.top + 3);
    ctx.fillText("0", pad.left - 5, pad.top + plotH + 3);
    ctx.textAlign = "center";
    ctx.fillText(`${t0.toFixed(0)} s`, pad.left, H - 6);
    ctx.fillText(`${t1.toFixed(0)} s`, W - pad.right, H - 6);
    if (points.length > 1) {
      ctx.beginPath();
      points.forEach((p, index) => {
        const x = xOf(p.t),
          y = yOf(p.v);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = "#315cdd";
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }
    const last = points[points.length - 1];
    ctx.fillStyle = "#315cdd";
    ctx.beginPath();
    ctx.arc(xOf(last.t), yOf(last.v), 3, 0, Math.PI * 2);
    ctx.fill();
  }, [points]);
  return <canvas ref={host} width={300} height={118} aria-label="在场人数趋势" />;
}

/**
 * Real-time observation reuses the same Studio 3D building view as layout
 * modeling and the archive result workspace, while a small session engine
 * talks to the existing live API.
 */
export default function LiveWorkspace({ scene, sceneName, onOpenLayout, onOpenHistory }: Props) {
  const [starting, setStarting] = useState(true);
  const [error, setError] = useState("");
  const [sessionError, setSessionError] = useState("");
  const [retry, setRetry] = useState(0);
  const [layout, setLayout] = useState<any>(null);
  const [frame, setFrame] = useState<any>(null);
  const [running, setRunning] = useState(true);
  const [motion, setMotion] = useState<string[] | null>(null);
  const [confirmedRates, setConfirmedRates] = useState<number[]>([]);
  const [rates, setRates] = useState<number[]>([]);
  const [dt, setDt] = useState(0.08);
  const [capacity, setCapacity] = useState(120);
  const [trend, setTrend] = useState<TrendPoint[]>([]);
  const [dimension, setDimension] = useState("3d");
  const [floor, setFloor] = useState(-1);
  const [exploded, setExploded] = useState(true);
  const [cutaway, setCutaway] = useState(true);
  const [labels, setLabels] = useState(true);
  const [heat, setHeat] = useState(false);
  const [reset, setReset] = useState(0);
  const trajectory = useRef<any>(null);
  const controls = useRef<any>(null);

  useEffect(() => {
    let cancelled = false;
    let stopped = false;
    let timer: any = null;
    let queue = Promise.resolve();
    let activeId = "";
    let latest: any = null;
    let disconnected = false;
    let pendingRates = 0;
    let previewRates: number[] | null = null;
    let history: TrendPoint[] = [];
    const samples: any[] = [];
    setMotion(null);
    setConfirmedRates([]);

    setStarting(true);
    setError("");
    setSessionError("");
    setLayout(null);
    setFrame(null);
    setTrend([]);
    setRates([]);
    setRunning(true);
    setDimension("3d");
    setFloor(-1);
    setExploded(true);
    setCutaway(true);
    setHeat(false);
    trajectory.current = null;

    const snapshot = (packet: any, previous: any) => {
      setSessionError("");
      setRunning(packet.running);
      setDt(packet.dt);
      if (previous && packet.version !== previous.version) {
        history = [];
        samples.length = 0;
        previewRates = packet.rates;
      }
      const time = Number(packet.frame?.time_s || 0);
      const present = presentCount(packet.frame);
      const last = history[history.length - 1];
      if (!last || time > last.t) history.push({ t: time, v: present });
      else if (time === last.t) history[history.length - 1] = { t: time, v: present };
      if (history.length > 600) history = history.slice(-600);
      setTrend([...history]);
      if (trajectory.current) trajectory.current.frames = [packet.frame];
      setFrame(packet.frame);
      setConfirmedRates(packet.rates);
      const ids = sampleLive(samples, packet.frame);
      if (ids !== undefined) setMotion(ids);
      if (pendingRates === 0) {
        previewRates = packet.rates;
        setRates(packet.rates);
      }
    };

    const schedule = (start: number) => {
      clearTimeout(timer);
      if (stopped || disconnected || !latest || !latest.running) return;
      const wait = Math.max(0, latest.dt * 1000 - (performance.now() - start));
      timer = setTimeout(
        () => send("step", () => ({ version: latest.version, step: latest.frame.step })),
        wait,
      );
    };

    const applyPacket = (packet: any, start: number) => {
      const previous = latest;
      if (previous && packet.layout_version !== previous.layout_version) {
        setRetry((n) => n + 1);
        return;
      }
      latest = packet;
      snapshot(packet, previous);
      schedule(start);
    };

    const send = (action: string, body?: () => any, onDone?: (ok: boolean) => void) => {
      if (!activeId) return;
      clearTimeout(timer);
      const id = activeId;
      queue = queue.then(async () => {
        if (stopped || activeId !== id) return;
        clearTimeout(timer);
        const start = performance.now();
        try {
          const packet = await requestLiveWorkbench(id, action, body?.());
          if (stopped || activeId !== id) return;
          onDone?.(true);
          applyPacket(packet, start);
        } catch (failure: any) {
          onDone?.(false);
          if (stopped) return;
          disconnected = true;
          setSessionError(failure?.message || "实时连接中断，请重试。");
          setRunning(false);
        }
      });
    };

    controls.current = {
      toggle() {
        if (!activeId) return;
        if (disconnected) {
          setRetry((n) => n + 1);
          return;
        }
        const next = latest ? !latest.running : true;
        send("controls", () => ({ running: next }));
      },
      reset() {
        if (activeId) send("controls", () => ({ reset: true }));
      },
      setRate(index: number | null, value: number) {
        if (!activeId) return;
        const base = previewRates || latest?.rates || [];
        const next = [...base];
        if (index === null) next.fill(0);
        else next[index] = value;
        previewRates = next;
        setRates(next);
        pendingRates += 1;
        send("controls", () => ({ rates: next }), () => {
          pendingRates = Math.max(0, pendingRates - 1);
        });
      },
    };

    requestLiveWorkbench(null, null, { scene })
      .then((packet: any) => {
        if (cancelled) {
          requestLiveWorkbench(packet.live_id, "controls", { running: false }).catch(() => {});
          return;
        }
        activeId = packet.live_id;
        latest = packet;
        trajectory.current = {
          source: "stddn",
          scene_id: packet.layout?.scene_id || "workbench-live",
          scene_revision: packet.layout?.scene_revision ?? packet.layout_version ?? 1,
          exit_ids: (packet.layout?.exits || []).map((e: any) => e.exit_id),
          exit_events: [],
          frames: [packet.frame],
        };
        setLayout(packet.layout);
        setDt(packet.dt);
        setCapacity(packet.capacity ?? 120);
        snapshot(packet, null);
        setStarting(false);
        schedule(performance.now());
      })
      .catch((failure: any) => {
        if (cancelled) return;
        setError(failure?.message || "无法启动实时观察。");
        setStarting(false);
      });

    return () => {
      cancelled = true;
      stopped = true;
      clearTimeout(timer);
      controls.current = null;
      const id = activeId;
      activeId = "";
      if (id) requestLiveWorkbench(id, "controls", { running: false }).catch(() => {});
    };
  }, [scene, retry]);

  const counts = frame?.counts || [];
  const closed = confirmedRates.length > 0 && confirmedRates.every(rate => rate === 0);
  const present = presentCount(frame);
  const view = layout
    ? {
        scene: layout,
        trajectory: trajectory.current || { frames: [], exit_events: [] },
        analysis: null,
        field: null,
        route: null,
      }
    : null;

  return (
    <section className="live-workspace" aria-label="实时观察">
      <header className="live-workspace-head">
        <div className="live-workspace-title">
          <span className="live-kicker"><Radio size={13} /> 实时观察</span>
          <h1>{sceneName || "当前场馆"}</h1>
          <p>{closed ? "已停止入场" : "动态入场"} · 实时客流观察 · 非固定疏散</p>
        </div>
        <div className="live-workspace-actions">
          <button type="button" className="quiet" onClick={onOpenHistory}>
            <Clock3 size={14} /> 历史记录
          </button>
          <button type="button" className="outlined" onClick={onOpenLayout}>
            <ArrowLeft size={14} /> 修改布局
          </button>
        </div>
      </header>
      {starting && (
        <div className="live-workspace-state" role="status">
          <LoaderCircle className="spin" size={26} />
          <h2>正在准备实时观察</h2>
          <p>校验当前双层布局并启动本地 STDDN 会话。</p>
        </div>
      )}
      {!starting && error && (
        <div className="live-workspace-state is-error" role="alert">
          <TriangleAlert size={26} />
          <h2>无法开始实时观察</h2>
          <p>{error}</p>
          <div>
            <button type="button" className="outlined" onClick={onOpenLayout}><ArrowLeft size={14} /> 返回布局检查</button>
            <button type="button" className="quiet" onClick={() => setRetry((n) => n + 1)}><RotateCcw size={14} /> 重试</button>
          </div>
        </div>
      )}
      {!starting && !error && layout && frame && (
        <>
          <div className="canvas-toolbar live-toolbar" aria-label="实时视图工具">
            <div className="segmented" aria-label="视图类型">
              <button type="button" className={dimension === "3d" ? "active" : ""} onClick={() => setDimension("3d")}>
                <Box size={14} /> 3D
              </button>
              <button
                type="button"
                className={dimension === "2d" ? "active" : ""}
                onClick={() => {
                  setDimension("2d");
                  if (floor === -1) setFloor(0);
                }}
              >
                <Map size={14} /> 2D
              </button>
            </div>
            <span className="tool-divider" />
            <div className="floor-choice">
              <Layers size={14} />
              <select aria-label="查看楼层" value={floor} onChange={(e) => setFloor(Number(e.target.value))}>
                <option value={-1}>全部楼层</option>
                <option value={0}>L1 · 一层</option>
                <option value={1}>L2 · 二层</option>
              </select>
            </div>
            <button
              type="button"
              className={exploded ? "tool-active" : ""}
              title="展开楼层"
              onClick={() => setExploded((v) => !v)}
              disabled={dimension === "2d" || floor !== -1}
            >
              <Layers size={14} /> 展开楼层
            </button>
            <button
              type="button"
              className={cutaway ? "tool-active" : ""}
              title="剖切视图"
              onClick={() => setCutaway((v) => !v)}
            >
              <Eye size={14} /> 剖切视图
            </button>
            <button
              type="button"
              className={heat ? "tool-active" : ""}
              title="密度热力"
              aria-pressed={heat}
              onClick={() => setHeat((v) => !v)}
            >
              <Grip size={14} /> 密度热力
            </button>
            <div className="toolbar-end">
              <button
                type="button"
                className={"icon-button" + (labels ? " active" : "")}
                title="构件标签"
                aria-label="构件标签"
                aria-pressed={labels}
                onClick={() => setLabels((v) => !v)}
              >
                <Tags size={15} />
              </button>
              <button
                type="button"
                className="icon-button"
                title="适应全场"
                aria-label="适应全场"
                onClick={() => setReset((n) => n + 1)}
              >
                <Maximize2 size={15} />
              </button>
            </div>
          </div>
          <div className="live-workspace-body">
            <div className="live-stage">
              {sessionError && (
                <div className="live-connection-error" role="alert">
                  <TriangleAlert size={14} />
                  <span>实时连接中断：{sessionError}</span>
                  <button type="button" onClick={() => setRetry((n) => n + 1)}>重新开始实时观察</button>
                </div>
              )}
              <div className="viewport-cell live-viewport-cell">
                <div className="viewport-label live-viewport-label">
                  <i className={running ? "live-pulse" : "live-paused-dot"} />
                  <strong>实时 · STDDN</strong>
                  <span>{running ? "连续入场" : "已暂停"}</span>
                </div>
                <SceneView
                  view={view}
                  native={scene}
                  time={Number(frame?.time_s || 0)}
                  floor={floor}
                  selected=""
                  onSelect={() => {}}
                  dimension={dimension}
                  exploded={exploded}
                  cutaway={cutaway}
                  heat={heat}
                  grid={false}
                  people
                  reset={reset}
                  label="实时"
                  labels={labels}
                  legend={false}
                  focus={0}
                  editing={false}
                  hotspotFocus={0}
                  figureCapacity={capacity}
                />
                <div className="viewport-caption">
                  {dimension === "3d" ? "轴测视图" : "正交平面"}
                  <span>·</span>
                  {floor === -1 ? "全部楼层" : `L${floor + 1}`}
                  {exploded && floor === -1 && dimension === "3d" && (
                    <>
                      <span>·</span>展示间距 +5 m
                    </>
                  )}
                </div>
                {heat && (
                  <div className="heat-legend">
                    <span>当前帧扩散密度 · 人/m²</span>
                    <i style={{ background: `linear-gradient(90deg,${densityStops.join(",")})` }} />
                    <div>
                      <b>0 · 不着色</b>
                      <b>2+</b>
                    </div>
                    <small>实时帧高斯扩散显示 · 按 {Number(dt).toFixed(2)} s 更新</small>
                  </div>
                )}
              </div>
              <div className="live-controls-bar">
                <button
                  type="button"
                  className={"live-play" + (running ? " is-running" : "")}
                  aria-label={running ? "暂停实时" : "继续实时"}
                  onClick={() => controls.current?.toggle()}
                >
                  {running ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
                  {running ? "暂停" : "继续"}
                </button>
                <span className="live-stream-note">实时帧流 · {Number(dt).toFixed(2)} s / 帧</span>
                <span className="live-clock">t = {Number(frame?.time_s || 0).toFixed(2)} s</span>
              </div>
            </div>
            <aside className="live-panel" aria-label="实时会话">
              <div className="live-panel-head">
                <b>实时会话</b>
                <span className={"live-state " + (running ? "ok" : "warn")}>{running ? "LIVE" : "PAUSED"}</span>
              </div>
              <div className="live-panel-scroll">
                <div className="admission-status">
                  <button type="button" className="outlined full" disabled={!rates.some(rate => rate > 0) || !!sessionError}
                    onClick={() => controls.current?.setRate(null, 0)}>停止入场</button>
                  <span>{closed ? "两层已停止入场，调高下方速率可恢复。" : "持续补充人员，场内有人不代表疏散失败。"}
                    {closed && (running ? "场内人员继续移动。" : "继续播放后场内人员才会移动。")}</span>
                  {present > 0 && <MotionNote ids={motion} />}
                </div>
                <div className="live-metrics">
                  <div>
                    <span>仿真时间</span>
                    <strong>{Number(frame?.time_s || 0).toFixed(2)} s</strong>
                  </div>
                  <div>
                    <span>在场</span>
                    <strong>{present} 人</strong>
                    <small>一层 {counts[0] || 0} · 二层 {counts[1] || 0}</small>
                  </div>
                  <div>
                    <span>楼梯</span>
                    <strong>{counts[2] ?? 0} 人</strong>
                  </div>
                  <div>
                    <span>累计离场</span>
                    <strong>{frame?.exited ?? 0} 人</strong>
                  </div>
                  <div className="wide">
                    <span>跨层完成</span>
                    <strong>上行 {frame?.crossed?.[1] ?? 0} · 下行 {frame?.crossed?.[0] ?? 0}</strong>
                  </div>
                </div>
                <div className="live-trend-block">
                  <div className="live-trend-head">
                    <span>在场人数</span>
                    <small>最近 30 s</small>
                  </div>
                  <LiveTrend points={trend} />
                </div>
                <div className="live-rates">
                  {["一楼入场", "二楼入场"].map((label, index) => (
                    <label className="live-rate" key={label}>
                      <span>
                        {label}
                        <output>{Number(rates[index] ?? 0).toFixed(1)} 人/秒</output>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={6}
                        step={0.1}
                        value={Number(rates[index] ?? 0)}
                        aria-label={label}
                        onChange={(e) => controls.current?.setRate(index, Number(e.target.value))}
                      />
                      <small>0 – 6 人/秒</small>
                    </label>
                  ))}
                </div>
                <button type="button" className="outlined live-reset" onClick={() => controls.current?.reset()}>
                  <RotateCcw size={13} /> 重置人流
                </button>
                <p className="live-panel-hint">
                  实时帧由 STDDN 逐帧计算；暂停与继续在左侧底部控制，重置后请核对两层入场速率。
                </p>
              </div>
            </aside>
          </div>
        </>
      )}
      <p className="live-workspace-note">
        实时观察用于持续入场观察；固定人群评估请从「布局 → 人群与运行」运行，再在「结果」中回放、分析或对比。
      </p>
    </section>
  );
}
