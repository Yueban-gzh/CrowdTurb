import EvacuationStatus from "./EvacuationStatus";
import { extendedScene } from "./evacuation.mjs";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowUpRight,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Clock3,
  DoorOpen,
  Eye,
  FileJson,
  FolderOpen,
  Focus,
  GitCompareArrows,
  Grip,
  Info,
  Layers,
  LoaderCircle,
  Map,
  Maximize2,
  MousePointer2,
  Move3d,
  PanelRightClose,
  Pause,
  Palette,
  Play,
  Redo2,
  RotateCcw,
  Save,
  Search,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Spline,
  Square,
  Tags,
  Users,
  Workflow,
  X,
} from "lucide-react";
import { api, loadRun, loadRunView, Bundle } from "./data";
import { withLoadedView } from "./run-views.mjs";
import { hotspotAt } from "./inspection.mjs";
import PlaybackInspection from "./PlaybackInspection";
import "./result-views.css";
import { archiveRunId, downloadBlob } from "./download.mjs";
import RunArchive from "./RunArchive";
import ArchiveReview from "./ArchiveReview";
import { readTaskInput, runStatus } from "./run-model.mjs";
import SceneView, { Pose } from "./SceneView";
import ScenarioSettings from "./ScenarioSettings";
import VersionBar from "./VersionBar";
import CandidateOverview from "./CandidateOverview";
import PairedReview from "./PairedReview";
import VersionHistory from "./VersionHistory";
import DecisionPanel from "./DecisionPanel";
import RunSetup from "./RunSetup";
import RunTaskPanel from "./RunTaskPanel";
import AnalysisPanel from "./AnalysisPanel";
import LayoutEditor from "./LayoutEditor";
import NewBuilding from "./NewBuilding";
import ImportBuilding from "./ImportBuilding";
import IfcPreview from "./IfcPreview";
import ProjectHome, { resultFragment } from "./ProjectHome";
import LiveWorkspace from "./LiveWorkspace";
import EmptyResults from "./EmptyResults";
import { validPlan } from "./floorplan.mjs";
import ProblemsPanel from "./ProblemsPanel";
import useSceneCheck from "./useSceneCheck";
import { collectProblems } from "./problems.mjs";
import { comparisonParameter, comparisonTarget, defaultLimits, runParameters } from "./run-model.mjs";
import { blankBuilding } from "./layout-editor.mjs";
import { frameAt } from "./model.mjs";
import { sameLayout, sceneChanges, makeDecision, readDecision, decisionKey } from "./versions.mjs";
import { materialLegend, densityStops } from "./visuals.mjs";
import {
  countsAt,
  isComparable,
  kindLabels,
  objectsFor,
  populationZones,
  setPopulationZoneCount,
  statusLabels,
} from "./model.mjs";

const modes = [
  ["building", "建筑"],
  ["scenario", "人群"],
  ["playback", "回放"],
  ["analysis", "分析"],
  ["compare", "比较"],
] as const;
const navigationPreview = import.meta.env.VITE_CROWDTURB_NAVIGATION !== "0";
const previewModes = [["live", "实时"], ["building", "布局"], ["playback", "结果"], ["compare", "对比"]] as const;
const resultModes = ["playback", "analysis", "compare"];
const layoutModes = ["building", "scenario"];
const format = (value: number | null) =>
  value == null ? "未完成" : value.toFixed(2);
const number = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
function download(name: string, value: any) {
  downloadBlob(name, new Blob([JSON.stringify(value, null, 2)], {
    type: "application/json;charset=utf-8",
  }));
}
function initialCount(floor: any) {
  return (floor.crowd?.zones || []).reduce((n, z) => n + z.count, 0);
}

function Metric({
  label,
  value,
  unit,
  sub,
}: {
  label: string;
  value: any;
  unit?: string;
  sub?: string;
}) {
  return (
    <div className="metric">
      <div>{label}</div>
      <strong>
        {value}
        <small>{unit}</small>
      </strong>
      {sub && <span>{sub}</span>}
    </div>
  );
}
function IconButton({
  title,
  children,
  onClick,
  active = false,
  disabled = false,
}: {
  title: string;
  children: any;
  onClick?: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      className={"icon-button" + (active ? " active" : "")}
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

function Curve({
  views,
  time,
  onTime,
}: {
  views: any[];
  time: number;
  onTime: (n: number) => void;
}) {
  if (!views.length) return null;
  const horizon = Math.max(...views.map((v) => v.stats.horizon)),
    population = Math.max(...views.map((v) => v.stats.initial), 1);
  const W = 860,
    H = 106,
    left = 36,
    right = 12,
    top = 9,
    bottom = 22;
  const px = (t) => left + ((W - left - right) * t) / horizon,
    py = (n) => H - bottom - ((H - top - bottom) * n) / population;
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      aria-label="累计离场曲线，横轴秒，纵轴人数"
      role="img"
      className="exit-curve"
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        onTime(
          Math.max(
            0,
            Math.min(
              horizon,
              ((((e.clientX - rect.left) / rect.width) * W - left) /
                (W - left - right)) *
                horizon,
            ),
          ),
        );
      }}
    >
      {[0, Math.round(population / 2), population].map((n) => (
        <g key={n}>
          <line
            x1={left}
            x2={W - right}
            y1={py(n)}
            y2={py(n)}
            className="chart-grid"
          />
          <text x={left - 8} y={py(n) + 4} textAnchor="end">
            {n}
          </text>
        </g>
      ))}
      {[0, 0.25, 0.5, 0.75, 1].map((f) => (
        <text key={f} x={px(horizon * f)} y={H - 3} textAnchor="middle">
          {number(horizon * f)} s
        </text>
      ))}
      {views.map((v, i) => {
        let n = 0,
          d = `M${px(0)},${py(0)}`;
        for (const ev of v.stats.events) {
          d += ` H${px(ev.time_s)} V${py(++n)}`;
        }
        d += ` H${px(horizon)}`;
        return (
          <path
            key={v.key}
            d={d}
            fill="none"
            stroke={i ? "#b47d40" : "#516bb2"}
            strokeWidth="2.2"
          />
        );
      })}
      <line
        x1={px(time)}
        x2={px(time)}
        y1={top}
        y2={H - bottom}
        className="chart-cursor"
      />
      <circle cx={px(time)} cy={top} r="3" fill="#315cdd" />
    </svg>
  );
}

export default function App() {
  const [bundle, setBundle] = useState<Bundle | null>(null),
    [runs, setRuns] = useState<any[]>([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  const [mode, setMode] = useState("live"),
    [dimension, setDimension] = useState("3d"),
    [floor, setFloor] = useState(-1),
    [selected, setSelected] = useState("stair");
  const [homeOpen, setHomeOpen] = useState(() => {
    if (!navigationPreview) return false;
    const params = new URLSearchParams(location.search);
    return location.hash === "#projects" || !["run", "layout", "task"].some((key) => params.has(key));
  });
  const [time, setTime] = useState(20),
    [playing, setPlaying] = useState(false),
    [speed, setSpeed] = useState(1),
    [key, setKey] = useState("baseline");
  const [candidate, setCandidate] = useState(""),
    [exploded, setExploded] = useState(true),
    [cutaway, setCutaway] = useState(true),
    [grid, setGrid] = useState(false),
    [people, setPeople] = useState(true),
    [heat, setHeat] = useState(false);
  // Keep the displayed view and its label together until the requested view
  // has arrived and its trajectory, layout and analysis agree.
  const [requestedView, setRequestedView] = useState(""),
    [viewFailure, setViewFailure] = useState(""),
    [viewAttempt, setViewAttempt] = useState(0),
    [loadingStage, setLoadingStage] = useState("正在连接本地服务");
  const opening = useRef<AbortController | null>(null);
  const [labels, setLabels] = useState(true),
    [materialKey, setMaterialKey] = useState(false),
    [focus, setFocus] = useState(0);
  const [inspect, setInspect] = useState(false);
  const [hotspot, setHotspot] = useState<any>(null),
    [hotspotFocus, setHotspotFocus] = useState(0);
  const [leftOpen, setLeftOpen] = useState(!navigationPreview && innerWidth > 900),
    [rightOpen, setRightOpen] = useState(!navigationPreview && innerWidth > 900),
    [projects, setProjects] = useState(false),
    [help, setHelp] = useState(false),
    [source, setSource] = useState(false);
  const [search, setSearch] = useState(""),
    [expanded, setExpanded] = useState([0]),
    [reset, setReset] = useState(0),
    [pose, setPose] = useState<Pose>(),
    [sync, setSync] = useState(true);
  const [draft, setDraft] = useState<any>(null),
    [draftBase, setDraftBase] = useState<any>(null),
    [draftFrom, setDraftFrom] = useState(""),
    [undo, setUndo] = useState<any[]>([]),
    [redo, setRedo] = useState<any[]>([]),
    [width, setWidth] = useState("2");
  const [count0, setCount0] = useState("36"),
    [count1, setCount1] = useState("36"),
    [horizon, setHorizon] = useState("60"),
    [busy, setBusy] = useState(""),
    [toast, setToast] = useState(""),
    [job, setJob] = useState<any>(null),
    [saved, setSaved] = useState<any>(null);
  const [importName, setImportName] = useState(""),
    [decision, setDecision] = useState<any>(null),
    [decisionError, setDecisionError] = useState("");
  const [runSetup, setRunSetup] = useState<any>(null),
    [runPhase, setRunPhase] = useState(""),
    [runError, setRunError] = useState(""),
    [runUncertain, setRunUncertain] = useState(false),
    [taskExpanded, setTaskExpanded] = useState(true),
    [taskVisible, setTaskVisible] = useState(false),
    [connectionError, setConnectionError] = useState(""),
    [openingError, setOpeningError] = useState("");
  const [buildingImport, setBuildingImport] = useState<{ scene: any; floor: number; entry?: "new" | "layer" } | null>(null);
  const [ifcSource, setIfcSource] = useState<any>(null);
  const [layoutEditor, setLayoutEditor] = useState<any>(null), [draftRecovery, setDraftRecovery] = useState<any>(null), [draftStorageError, setDraftStorageError] = useState("");
  const [editorProperties, setEditorProperties] = useState<HTMLElement | null>(null), [layoutInputIssues, setLayoutInputIssues] = useState(false);
  const [problemsOpen, setProblemsOpen] = useState(false), [fieldProblems, setFieldProblems] = useState<any[]>([]), [editorFocus, setEditorFocus] = useState(0), [runSuspended, setRunSuspended] = useState(false);
  const [runSettings, setRunSettings] = useState<any>({});
  const file = useRef<HTMLInputElement>(null),
    zoneTemplates = useRef<any[]>([]),
    clock = useRef(0),
    requestSeq = useRef(0),
    taskTimer = useRef<any>(null),
    taskWatchSeq = useRef(0),
    comparisonFocus = useRef<{ id: string; floor: number; time: number } | null>(null),
    toastTimer = useRef<any>(null),
    frame = useRef(0);
  const current = bundle?.views[key] || bundle?.views.baseline;
  const candidateView = bundle?.views[candidate];
  const native = draft || current?.native;
  const nativeRef = useRef(native);
  nativeRef.current = native;
  const dirty = !!draft;
  const editing = ["building", "scenario"].includes(mode);
  const { check: sceneCheck, checkNow, lastPassedScene } = useSceneCheck(native, editing || problemsOpen || !!runSetup, !!busy, `${bundle?.run.run_id || "new"}:${key}:${native?.meta.name || ""}`);
  const problemItems: any[] = native ? collectProblems(native, sceneCheck, { fields: editing ? fieldProblems : [], rows: !draft ? bundle?.run.comparison?.candidates || [] : [], archiveWarnings: !draft ? (bundle?.run.problems || []).filter((p) => p.level === "warning") : [], runtimeError: job && runStatus(job) === "failed" ? job.error?.message : "", connection: connectionError, interfaceError: error }) : [];
  const issueTargets = new Set(problemItems.filter((p) => ["当前布局", "属性输入"].includes(p.source)).flatMap((p) => p.targets));
  useEffect(() => { if (!editing) { setFieldProblems([]); setLayoutInputIssues(false); } }, [editing]);
  async function applyRepair(proposal: any) {
    if (busy || layoutInputIssues) return "请先完成或放弃属性输入，再使用修正。";
    const before = native; setBusy("repair");
    try {
      const result = await api("/api/workbench/scene/validate", { scene: proposal.scene });
      if (nativeRef.current !== before) return "布局已改变，请针对当前布局重新选择修正。";
      addDraft(result.scene); restoreInputs(result.scene); setError("");
      return "修正已通过完整检查并进入草稿，可撤销。人员数量和比较范围保留。";
    } catch (e: any) { return `建议仍未通过检查，当前草稿保留：${e.message}`; }
    finally { setBusy(""); }
  }
  function fixProblem(id: string, action = "building") {
    setProblemsOpen(false); if (runSetup) setRunSuspended(true);
    const target = allObjects.find((o) => o.id === id), targetFloor = target?.floor === 1 ? 1 : target?.floor === 0 ? 0 : floor === 1 ? 1 : 0;
    setMode(target?.kind === "crowd" || action === "scenario" ? "scenario" : "building"); setFloor(targetFloor); setSelected(id);
    setExpanded((v) => v.includes(targetFloor) ? v : [...v, targetFloor]); setEditorFocus((v) => v + 1); openRight();
  }
  function problemAction(action: string) {
    if (action === "check") { checkNow(); return; }
    setProblemsOpen(false);
    if (action === "scenario") { if (runSetup) setRunSuspended(true); setMode("scenario"); setSelected(`floor:${floor === 1 ? 1 : 0}`); openRight(); }
    else if (action === "compare") switchMode("compare");
    else if (action === "task") { setTaskVisible(true); setTaskExpanded(true); }
  }

  const savedMatches = sameLayout(native, saved);
  const comparing = mode === "compare" && !dirty;
  const wanted = comparing ? candidate : requestedView;
  const pendingView = !loading && !editing && !dirty && bundle?.run.views.includes(wanted) && !bundle.views[wanted]
    ? wanted : "";
  useEffect(() => {
    setViewFailure("");
    if (!pendingView) return;
    const controller = new AbortController();
    loadRunView(bundle, pendingView, controller.signal).then((view) => {
      if (controller.signal.aborted) return;
      setBundle((current) => current === bundle ? withLoadedView(bundle, view, key) : current);
      if (!comparing) activateView(view);
    }).catch((reason) => {
      if (!controller.signal.aborted) setViewFailure(reason.message || "读取失败，请检查本地服务。");
    });
    return () => controller.abort();
  }, [bundle, pendingView, comparing, viewAttempt]);
  const comparison = bundle?.run.comparison;
  const comparedParameter = comparing && comparison ? comparisonParameter(bundle.native, comparison.policy) : undefined;
  const comparedRow = comparing && comparison ? comparison.candidates.find((row) => row.candidate_id === candidate) : undefined;
  const savedLayoutChanges = candidateView && (comparedRow?.candidate_revision || comparison?.policy?.combination)
    ? sceneChanges(bundle.native, candidateView.native) : undefined;
  const comparable = !!(
    current &&
    candidateView &&
    isComparable(bundle.views.baseline.trajectory, candidateView.trajectory)
  );
  const mainView = comparing ? bundle?.views.baseline : current;
  const allObjects = useMemo(
    () => (native ? objectsFor(native) : []),
    [native],
  );
  const object = allObjects.find((o) => o.id === selected);
  const counts = current
    ? countsAt(current.trajectory, current.scene, time)
    : null;
  const activeHotspot = !dirty && hotspot?.inputHash === current?.trajectory.input_hash && hotspot?.analysisId === current?.analysis.analysis_id ? hotspot : null;
  useEffect(() => { setHotspot(null); setInspect(false); }, [current?.trajectory, dirty]);
  function locateHotspot(item: any) {
    if (dirty || item.inputHash !== current.trajectory.input_hash || item.analysisId !== current.analysis.analysis_id) return;
    setInspect(false);
    setHotspot(item); setHotspotFocus((n) => n + 1);
    setFloor(item.floor); setTime(item.start_time_s); setPlaying(false); setHeat(true);
    if (innerWidth <= 900) setRightOpen(false);
  }
  function showHotspotDetails() {
    openRight();
    requestAnimationFrame(() => document.querySelector('[data-testid="selected-hotspot"]')?.scrollIntoView({ block: "start" }));
  }
  const maxTime = mainView?.stats.horizon || 60;
  const notify = (text: string) => {
    clearTimeout(toastTimer.current);
    setToast(text);
    toastTimer.current = setTimeout(() => setToast(""), 5000);
  };
  const selectedObject = (id: string) => {
    setSelected(id);
    const o = allObjects.find((x) => x.id === id);
    const inspectable = !dirty && !editing && !comparing && (o?.kind === "exit" || o?.kind === "stair");
    setInspect(inspectable);
    if (inspectable) {
      setHotspot(null);
      openRight();
      requestAnimationFrame(() => document.querySelector('[data-testid="playback-inspection"]')?.scrollIntoView({ block: "nearest" }));
    }
    if (o && o.floor < 2 && (floor !== -1 || mode === "building" || mode === "scenario")) setFloor(o.floor);
    if (mode === "building" && o?.kind === "crowd") setMode("scenario");
  };
  function inspectHeatCell(ix: number, iy: number) {
    setPlaying(false);
    setInspect(false);
    setHotspot(null);
    try {
      const item = hotspotAt(current, ix, iy, time);
      if (!item) { notify(`网格 (${ix}, ${iy}) 在 ${time.toFixed(2)} s 没有活动中的热点记录。`); return; }
      setHotspot(item);
      setMode("analysis");
      showHotspotDetails();
    } catch (e: any) { notify(e.message); }
  }
  async function openRun(id: string, viewKey = "baseline", completedTask = false, destination = "playback") {
    if (busy && !completedTask) { notify("当前操作尚未结束，请稍后打开其他记录。"); return; }
    if (!completedTask && dirty && !savedMatches) { notify("当前草稿还未保存。请先保存场景或撤销修改，再打开其他记录。"); return; }
    const seq = ++requestSeq.current;
    opening.current?.abort();
    const controller = opening.current = new AbortController();
    setLoadingStage("正在读取布局与方案清单");
    setLoading(true);
    setError("");
    setPlaying(false);
    try {
      const b = await loadRun(id, controller.signal, (stage) => {
        if (seq === requestSeq.current) setLoadingStage(stage);
      });
      if (seq !== requestSeq.current) return;
      setBundle(b);
      try { const recovered = JSON.parse(localStorage.getItem(`archflow.studio.draft.v1:${id}`) || "null"); setDraftRecovery(recovered?.scene?.version === "crowdturb-building-1" ? recovered : null); } catch { setDraftStorageError("无法读取浏览器布局草稿，请使用已保存版本。"); }
      setMode(destination);
      if (navigationPreview && innerWidth > 900 && resultModes.includes(destination)) {
        setLeftOpen(true);
        setRightOpen(true);
      }
      const target = viewKey !== "baseline" && b.run.views.includes(viewKey) ? viewKey : "";
      setKey("baseline");
      setRequestedView(destination === "compare" ? "" : target);
      setCandidate(target || b.run.views.find((k) => k !== "baseline") || b.run.comparison?.candidates?.[0]?.candidate_id || "");
      setDraft(null);
      setDraftBase(null); setDraftFrom("");
      setUndo([]);
      setRedo([]);
      setSaved(null);
      if (b.run.confirmed_scene_revision) {
        api(`/api/workbench/scene/confirmed/${b.run.confirmed_scene_revision}`, undefined, controller.signal)
          .then(({ building }) => {
            if (seq === requestSeq.current && sameLayout(building, b.native))
              setSaved((prior) => prior || building);
          }).catch(() => { /* Unavailable saved layouts must not block archived playback. */ });
      }
      const opened = b.native;
      setWidth(String(opened.stair.width_m));
      setCount0(String(initialCount(opened.floors[0])));
      setCount1(String(initialCount(opened.floors[1])));
      setHorizon(String(opened.floors[0].params.T));
      zoneTemplates.current = opened.floors.map((f) =>
        structuredClone(f.crowd.zones),
      );
      setTime(Math.min(20, b.views.baseline.stats.horizon));
      setProjects(false);
      setSelected("stair");
      setHeat(destination === "analysis" || destination === "compare");
      if (destination === "analysis" && navigationPreview) {
        setFloor(0); setDimension("2d"); setRightOpen(innerWidth > 900);
      }
      const taskId = completedTask ? null : new URLSearchParams(location.search).get("task");
      history.replaceState(
        null,
        "",
        `?run=${encodeURIComponent(id)}${taskId && taskId !== id ? "&task=" + encodeURIComponent(taskId) : ""}`,
      );
      return b;
    } catch (e: any) {
      if (seq === requestSeq.current) setError(e.message);
      return false;
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }
  useEffect(() => {
    let stopped = false;
    api("/api/workbench/runs")
      .then((d) => {
        if (stopped) return;
        setRuns(d.runs);
        const search = new URLSearchParams(location.search);
        const runParam = search.get("run");
        const id = runParam || d.runs.find((r) => r.status === "succeeded")?.run_id;
        const taskId = search.get("task");
        const layoutId = search.get("layout");
        const destination = navigationPreview && !layoutId ? resultFragment(location.hash) : "playback";
        if (id)
          openRun(id, search.get("view") || "baseline", false, destination).then(async (opened: any) => {
            if (stopped || !opened) return;
            if (taskId) watchTask(taskId);
            else if (layoutId) {
              try {
                if (!/^[1-9]\d*$/.test(layoutId)) throw new Error("布局版本编号无效。");
                const d = await api(`/api/workbench/scene/confirmed/${layoutId}`);
                if (!stopped) openVersion(d.building);
              } catch (e: any) { if (!stopped) setError("无法恢复布局版本：" + e.message); }
            }
            // Default home entry: keep the latest run available for 结果, but use
            // the latest saved layout (not an older run snapshot) as current venue.
            if (navigationPreview && !runParam && !taskId && !layoutId) {
              let recovered = false;
              try {
                const key = `archflow.studio.draft.v1:${opened.run.run_id}`;
                const record = JSON.parse(localStorage.getItem(key) || "null");
                // Only keep recovery records that contain real edits; a pristine
                // snapshot of an older saved version must not shadow a newer V #.
                recovered = record?.scene?.version === "crowdturb-building-1"
                  && !!record.base && !sameLayout(record.scene, record.base);
              } catch { recovered = false; }
              if (!recovered) try {
                const saved = await api("/api/workbench/scene/confirmed");
                const currentLayout = saved.building || (await api("/api/workbench/scene")).building;
                if (stopped) return;
                if (saved.building && sameLayout(currentLayout, opened.native)) setSaved(currentLayout);
                else {
                  setDraft(currentLayout); setDraftBase(currentLayout);
                  setDraftFrom(saved.building ? `已保存 V${saved.building.meta.revision}` : "未保存的双层布局");
                  setSaved(saved.building || null); restoreInputs(currentLayout); setSelected("stair");
                }
              } catch { /* Keep the opened run layout if saved layout cannot be read. */ }
            }
          });
        else {
          api(layoutId ? `/api/workbench/scene/confirmed/${layoutId}` : "/api/workbench/scene/confirmed").then(async (saved) => {
            const scene = saved.building || (await api("/api/workbench/scene")).building;
            if (stopped) return;
            setDraft(scene); setDraftBase(scene); setDraftFrom("未计算的双层布局"); setSaved(saved.building); restoreInputs(scene); setMode("building");
            try { setDraftRecovery(JSON.parse(localStorage.getItem("archflow.studio.draft.v1:new") || "null")); } catch { setDraftStorageError("无法读取浏览器布局草稿。"); }
            if (taskId) watchTask(taskId);
          }).catch((e) => { if (!stopped) setError(e.message); }).finally(() => { if (!stopped) setLoading(false); });
        }
      })
      .catch((e) => {
        if (!stopped) {
          setLoading(false);
          setError("无法连接本地计算服务：" + e.message);
        }
      });
    return () => {
      stopped = true;
      opening.current?.abort();
      clearTimeout(taskTimer.current);
      taskWatchSeq.current++;
      clearTimeout(toastTimer.current);
    };
  }, []);
  useEffect(() => {
    if (!navigationPreview || loading) return;
    const url = new URL(location.href);
    url.hash = homeOpen ? "projects" : resultModes.includes(mode) ? mode : "";
    if (url.href !== location.href) history.replaceState(null, "", url);
  }, [homeOpen, mode, loading, bundle]);
  useEffect(() => {
    if (!native || draftRecovery) return;
    try {
      const storageKey = `archflow.studio.draft.v1:${bundle?.run.run_id || "new"}`;
      if (dirty && !savedMatches && !sameLayout(native, draftBase)) localStorage.setItem(storageKey, JSON.stringify({ scene: native, base: draftBase, undo: undo.slice(-30), saved_at: new Date().toISOString(), ...(navigationPreview ? { floor, selected } : {}) }));
      else localStorage.removeItem(storageKey);
    } catch { setDraftStorageError("浏览器无法备份当前布局，请及时保存场景或导出 JSON。"); }
  }, [native, savedMatches, draftRecovery, bundle, navigationPreview ? floor : 0, navigationPreview ? selected : ""]);
  useEffect(() => {
    if (!dirty || savedMatches) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", handler); return () => window.removeEventListener("beforeunload", handler);
  }, [dirty, savedMatches]);
  useEffect(() => {
    if (!bundle) return;
    let canceled = false;
    setDecision(null); setDecisionError("");
    try {
      const record = readDecision(localStorage, bundle);
      if (record) api(`/api/workbench/scene/confirmed/${record.saved_revision}`)
        .then((d) => {
          if (canceled) return;
          if (sameLayout(d.building, bundle.views[record.selected_view].native)) setDecision(record);
          else setDecisionError("浏览器选择记录引用的布局与当前服务不一致，请重新核对并记录。");
        })
        .catch(() => { if (!canceled) setDecisionError("浏览器选择记录引用的布局版本当前不可用，请重新核对并记录。"); });
    }
    catch { setDecisionError("无法读取本浏览器的选择记录，已有布局和计算结果仍可使用。"); }
    return () => { canceled = true; };
  }, [bundle]);
  useEffect(() => {
    if (!projects) return;
    let canceled = false;
    api("/api/workbench/runs").then((d) => { if (!canceled) setRuns(d.runs); }).catch(() => {});
    return () => { canceled = true; };
  }, [projects]);
  useEffect(() => {
    if (!playing) return;
    clock.current = performance.now();
    const tick = (now: number) => {
      const dt = Math.min((now - clock.current) / 1000, 0.15);
      clock.current = now;
      setTime((t) => {
        const next = t + dt * speed;
        if (next >= maxTime) {
          setPlaying(false);
          return maxTime;
        }
        return next;
      });
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame.current);
  }, [playing, speed, maxTime]);
  useEffect(() => {
    const media = matchMedia("(max-width: 900px)");
    const fold = () => {
      if (media.matches) {
        setLeftOpen(false);
        setRightOpen(false);
      }
    };
    media.addEventListener("change", fold);
    return () => media.removeEventListener("change", fold);
  }, []);
  function openLeft() {
    setLeftOpen(true);
    if (innerWidth <= 900) setRightOpen(false);
  }
  function openRight() {
    setRightOpen(true);
    if (innerWidth <= 900) setLeftOpen(false);
  }
  useEffect(() => {
    if (!projects && !source && !help && !runSetup && !layoutEditor && !buildingImport) return;
    const previous = document.activeElement as HTMLElement,
      modal = document.querySelector(".modal") as HTMLElement;
    if (!modal) return;
    const available = () => [
      ...modal.querySelectorAll<HTMLElement>(
        'button:not(:disabled),a[href],input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[tabindex="0"]',
      ),
    ];
    available()[0]?.focus();
    const trap = (e: KeyboardEvent) => {
      if (document.querySelector(".problems-panel")) return;
      if (e.key !== "Tab") return;
      const list = available(),
        first = list[0],
        last = list.at(-1);
      if (!list.length) { e.preventDefault(); return; }
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    };
    modal.addEventListener("keydown", trap);
    return () => {
      modal.removeEventListener("keydown", trap);
      if (previous?.isConnected) previous.focus();
    };
  }, [projects, source, help, !!runSetup, runSuspended, !!layoutEditor, !!buildingImport]);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (layoutEditor || buildingImport || document.querySelector("dialog.wall-review[open]")) return;
      if (e.key === "Escape" && runSetup) {
        if (!runPhase) setRunSetup(null);
        e.preventDefault(); return;
      }
      const target = e.target as HTMLElement;
      if (["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) return;
      if ((projects || source || help || runSetup) && e.key !== "Escape") return;
      if (e.code === "Space") {
        e.preventDefault();
        if (!dirty) setPlaying((v) => !v);
      }
      if (e.key === "Escape") {
        if (runSetup && !runPhase) setRunSetup(null);
        setProjects(false);
        setSource(false);
        setHelp(false);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "z") {
        e.preventDefault();
        undoDraft();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  });
  function addDraft(next: any) {
    const recovery = navigationPreview && homeOpen ? draftRecovery : null;
    const previous = recovery?.scene || nativeRef.current;
    if (sameLayout(next, previous)) return;
    if (!draft) {
      setDraftBase(recovery?.base || previous);
      setDraftFrom(savedMatches ? `已保存 V${saved.meta.revision}` : key === "baseline" ? "本次计算的原方案 A" : `本次计算的方案 ${key}`);
    }
    setUndo((u) => previous ? [...(recovery?.undo || u).slice(-49), previous] : u);
    setRedo([]);
    setDraft(next);
    setPlaying(false);
    setHeat(false);
  }
  function undoDraft() {
    if (busy) return;
    if (!undo.length) return;
    const previous = undo.at(-1);
    setRedo((r) => [...r, native]);
    setUndo((u) => u.slice(0, -1));
    setDraft(
      sameLayout(previous, current?.native)
        ? null
        : previous,
    );
    restoreInputs(previous);
    syncLayoutUrl(previous);
  }
  function redoDraft() {
    if (busy) return;
    if (!redo.length) return;
    const next = redo.at(-1);
    setUndo((u) => [...u, native]);
    setRedo((r) => r.slice(0, -1));
    setDraft(sameLayout(next, current?.native) ? null : next);
    restoreInputs(next);
    syncLayoutUrl(next);
  }
  function restoreInputs(scene: any) {
    setWidth(String(scene.stair.width_m));
    setCount0(String(initialCount(scene.floors[0])));
    setCount1(String(initialCount(scene.floors[1])));
    setHorizon(String(scene.floors[0].params.T));
    zoneTemplates.current = scene.floors.map((f, fi) =>
      f.crowd.zones.length ? structuredClone(f.crowd.zones) : zoneTemplates.current[fi] || []);
  }
  function syncLayoutUrl(scene: any) {
    const url = new URL(location.href);
    if (sameLayout(scene, current?.native)) url.searchParams.delete("layout");
    else if (sameLayout(scene, saved)) url.searchParams.set("layout", String(saved.meta.revision));
    history.replaceState(null, "", navigationPreview ? url : url.search);
  }
  function editScenario() {
    if (busy) return;
    const values = [Number(count0), Number(count1)],
      T = Number(horizon);
    if (
      !count0.trim() ||
      !count1.trim() ||
      values.some((n) => !Number.isSafeInteger(n) || n < 0) ||
      !Number.isFinite(T) ||
      T <= 0
    ) {
      notify("每层人数须为可准确表示的非负整数，观察时长须为大于 0 的有限秒数。");
      return;
    }
    const next = structuredClone(native);
    try {
      values.forEach(
        (n, i) =>
          (next.floors[i].crowd.zones = populationZones(
            zoneTemplates.current[i] || next.floors[i].crowd.zones,
            n,
          )),
      );
    } catch (e: any) {
      notify(e.message);
      return;
    }
    next.floors.forEach((f) => (f.params.T = T));
    addDraft(next);
    notify("已更新人群草稿，请校验后重新计算。");
  }
  function editPopulationZone(floorIndex: number, zoneId: string, rawCount: string) {
    if (busy) return;
    const count = Number(rawCount);
    if (!rawCount.trim() || !Number.isSafeInteger(count) || count < 1) {
      notify("单个人群区域人数须为可准确表示的正整数。");
      return;
    }
    try {
      const next = structuredClone(native);
      next.floors[floorIndex].crowd.zones = setPopulationZoneCount(
        zoneTemplates.current[floorIndex] || next.floors[floorIndex].crowd.zones,
        next.floors[floorIndex].crowd.zones,
        zoneId,
        count,
      );
      zoneTemplates.current[floorIndex] = (zoneTemplates.current[floorIndex] || next.floors[floorIndex].crowd.zones).map((zone) => zone.id === zoneId ? { ...zone, count } : zone);
      addDraft(next);
      const zoneTotal = initialCount(next.floors[floorIndex]);
      floorIndex ? setCount1(String(zoneTotal)) : setCount0(String(zoneTotal));
      notify("单区人数已更新，本层总数已同步，可撤销。请校验后重新计算。");
    } catch (error: any) { notify(error.message); }
  }
  function focusPopulationZone(floorIndex: number, zoneId: string) {
    setFloor(floorIndex);
    setSelected(`crowd:${floorIndex}:${zoneId}`);
    setExpanded((value) => value.includes(floorIndex) ? value : [...value, floorIndex]);
    setEditorFocus((value) => value + 1);
    openRight();
  }
  async function applyComponent(next: any) {
    const before = native;
    setBusy("component");
    try {
      const result = await api("/api/workbench/scene/validate", { scene: next });
      if (nativeRef.current !== before)
        throw new Error("场景已切换，请在当前场景重新调整。");
      addDraft(result.scene);
      notify("构件修改已通过几何检查并应用。请保存场景或重新运行，查看这版布局的结果。");
    } finally { setBusy(""); }
  }
  async function openLayoutEditor(fromTemplate = false) {
    if (busy) { notify("请先应用或放弃尚未应用的输入。"); return; }
    try { const source = native || (await api("/api/workbench/scene")).building; setPlaying(false); setProjects(false); setLayoutEditor(fromTemplate ? blankBuilding(source) : source); }
    catch (e: any) { setError(e.message); }
  }
  async function openBuildingImport(entry: "new" | "layer" = "layer") {
    if (busy) return;
    try {
      const scene = native || (await api("/api/workbench/scene")).building;
      setPlaying(false); setProjects(false);
      setBuildingImport({ scene, floor: entry === "new" ? 0 : floor === 1 ? 1 : 0, entry: navigationPreview ? entry : undefined });
    }
    catch (e: any) { setError(e.message); }
  }
  async function openIfcImport() {
    if (busy) return;
    try {
      setIfcSource(native || (await api("/api/workbench/scene")).building);
      setPlaying(false);
    } catch (e: any) { setError(e.message); }
  }
  async function applyLayout(scene: any) {
    await applyComponent(scene); restoreInputs(scene); setDraftRecovery(null); setMode("building"); setSelected("stair"); setLayoutEditor(null);
    if (navigationPreview) setHomeOpen(false);
  }
  async function validate() {
    setBusy("validate");
    try {
      const d = await api("/api/workbench/scene/validate", { scene: native });
      notify("几何、人群及可达性校验通过。");
      return d.scene;
    } catch (e: any) {
      setError(e.message); setProblemsOpen(true);
      return null;
    } finally {
      setBusy("");
    }
  }
  async function save() {
    if (layoutInputIssues) { setProblemsOpen(true); notify("有尚未完成的属性输入，请在问题清单中定位修正。"); return; }
    if (savedMatches) { notify(`当前布局已保存在 V${saved.meta.revision}，无需重复保存。`); return; }
    const before = native;
    setBusy("save");
    try {
      const d = await api("/api/workbench/scene/confirmed", { scene: native });
      if (nativeRef.current === before) {
        setSaved(d.building);
        if (dirty) setDraft(d.building);
        if (dirty) {
          const url = new URL(location.href);
          url.searchParams.set("layout", String(d.building.meta.revision));
          history.replaceState(null, "", navigationPreview ? url : url.search);
        }
      }
      notify(`场景已保存到本地服务，版本 V${d.building.meta.revision}。可从版本列表重新打开。`);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }
  async function restoreSaved() {
    if (dirty && !savedMatches) { notify("请先保存当前草稿或撤销修改，再打开其他版本。"); return; }
    setBusy("restore");
    try {
      const d = await api("/api/workbench/scene/confirmed");
      if (!d.building) throw new Error("本地尚无已保存场景。");
      openVersion(d.building);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }
  function openVersion(scene: any) {
    if (dirty && !savedMatches && !sameLayout(native, draftBase)) {
      notify("请先应用输入、保存当前草稿或撤销修改，再打开其他版本。"); return;
    }
    addDraft(scene); setSaved(scene); setDraftBase(scene); setDraftFrom(`已保存 V${scene.meta.revision}`);
    zoneTemplates.current = scene.floors.map((f) => structuredClone(f.crowd.zones));
    setCount0(String(initialCount(scene.floors[0])));
    setCount1(String(initialCount(scene.floors[1])));
    setHorizon(String(scene.floors[0].params.T)); setWidth(String(scene.stair.width_m));
    setProjects(false); setMode("building");
    if (navigationPreview) setHomeOpen(false);
    const url = new URL(location.href);
    url.searchParams.set("layout", String(scene.meta.revision));
    url.searchParams.delete("view");
    url.searchParams.delete("task");
    history.replaceState(null, "", navigationPreview ? url : url.search);
    notify(`已打开布局 V${scene.meta.revision}。继续编辑或运行；查看原计算请使用版本列表中的结果入口。`);
  }
  async function recordDecision(selectedView: string, note: string) {
    if (dirty || !candidateView || !comparable || !bundle.views[selectedView])
      throw new Error("请在条件一致的真实结果之间选择。");
    if (selectedView !== "baseline" && !bundle.run.applicable_candidates?.includes(selectedView))
      throw new Error("这个方案没有可保留的已计算布局。");
    setBusy("decision"); setDecisionError("");
    try {
      const selectedScene = bundle.views[selectedView].native;
      let snapshot = null;
      if (decision?.selected_view === selectedView) {
        try {
          const previous = await api(`/api/workbench/scene/confirmed/${decision.saved_revision}`);
          if (sameLayout(previous.building, selectedScene)) snapshot = previous.building;
        } catch { /* Keep recording possible if a prior note points to another store. */ }
      }
      if (!snapshot) {
        const result = selectedView === "baseline"
          ? await api("/api/workbench/scene/confirmed", { scene: selectedScene })
          : await api(`/api/workbench/runs/${encodeURIComponent(bundle.run.run_id)}/views/${encodeURIComponent(selectedView)}/apply`, {});
        snapshot = result.building;
      }
      if (!sameLayout(snapshot, selectedScene)) throw new Error("保存的布局与所选方案不一致，请重新打开结果核对。");
      const record = makeDecision(bundle, selectedView, candidate, note, snapshot.meta.revision);
      try {
        localStorage.setItem(decisionKey(bundle.run.run_id), JSON.stringify(record));
        setDecision(record);
        notify(`已保留布局 V${snapshot.meta.revision}，并在本浏览器记录选择。`);
      } catch {
        setDecision({ ...record, storage: "current_page" });
        setDecisionError(`布局 V${snapshot.meta.revision} 已保存在服务中，但浏览器无法保存选择理由。可导出备份或重试。`);
      }
    } finally { setBusy(""); }
  }
  function prepareRun() {
    if (layoutInputIssues) { setProblemsOpen(true); notify("有尚未完成的属性输入，请在问题清单中定位修正。"); return; }
    if (busy) return;
    const pendingFields = [[width, native.stair.width_m], [count0, initialCount(native.floors[0])], [count1, initialCount(native.floors[1])], [horizon, native.floors[0].params.T]];
    if (pendingFields.some(([value, actual]) => !String(value).trim() || Number(value) !== actual)) {
      notify("属性面板有尚未应用的输入，请先应用或恢复当前值，再设置计算。"); openRight(); return;
    }
    setRunSuspended(false); setRunError(""); setRunPhase(""); setRunUncertain(false);
    setRunSetup({ scene: structuredClone(native), before: current?.native || draftBase || native,
      savedRevision: savedMatches ? saved.meta.revision : null });
  }
  function extendObservation() {
    if (!current?.native || dirty || busy || loading) return;
    setPlaying(false);
    setRunSuspended(false); setRunError(""); setRunPhase(""); setRunUncertain(false);
    setRunSetup({ scene: extendedScene(current.native, current.stats.horizon),
      before: current.native, extendedFrom: current.stats.horizon, savedRevision: null });
  }
  function beginEvaluation() {
    if (!native || busy) return;
    setHomeOpen(false);
    setMode("scenario");
    restoreInputs(native);
    prepareRun();
  }
  function prepareComparison(fromHotspot = false, retry?: any) {
    if (!bundle || dirty || busy) return;
    const scene = bundle.native;
    const focus = fromHotspot && key === "baseline" ? activeHotspot : null;
    const objectId = !focus && key === "baseline" && ["exit", "facility", "passage"].includes(object?.kind) ? selected : "";
    const parameter = retry ? comparedParameter : runParameters(scene, { manualExit: true }).find((p) => p.objectId === objectId);
    const target = retry ? comparisonTarget(retry, parameter) : "";
    const limits = retry ? comparison.policy.limits : defaultLimits;
    setRunSettings({ objectId: parameter?.objectId || objectId, selected: parameter?.id || "", targets: [String(target ?? "")], scan: false, maxRuns: "1",
      limits: Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, String(v)])) });
    setRunSuspended(false); setRunError(""); setRunPhase(""); setRunUncertain(false);
    setRunSetup({ scene, sourceRun: bundle.run.baseline_run_id || bundle.run.run_id, savedRevision: bundle.run.scene_revision,
      confirmedRevision: bundle.run.confirmed_scene_revision, retry: !!retry,
      focus, viewFloor: focus?.floor ?? floor, viewTime: focus?.start_time_s ?? time });
  }
  function showComparisonObject(id: string) {
    const item = objectsFor(bundle.native).find((o) => o.id === id);
    if (!item) return;
    setRunSetup(null);
    switchKey("baseline");
    setMode("building"); setSelected(id); setFloor(item.floor === 1 ? 1 : 0);
    setEditorFocus((n) => n + 1); openRight();
  }
  async function run(optimization: any, revisions?: number[]) {
    if (!runSetup || busy) return;
    setBusy("run");
    setRunError(""); setRunUncertain(false);
    const before = native;
    let submitting = false;
    try {
      let endpoint = "/api/workbench/runs", payload: any;
      if (runSetup.sourceRun) {
        endpoint += `/${encodeURIComponent(runSetup.sourceRun)}/compare`;
        payload = !revisions ? { optimization } : revisions.length === 1
          ? { candidate_revision: revisions[0] } : { candidate_revisions: revisions };
      } else {
        setRunPhase("正在保存输入版本…");
        let snapshot = sameLayout(runSetup.scene, saved) ? saved : null;
        if (!snapshot) {
          snapshot = (await api("/api/workbench/scene/confirmed", { scene: runSetup.scene })).building;
          if (nativeRef.current !== before) throw new Error("场景已切换，布局版本已保存，请在当前场景重新运行。");
          setSaved(snapshot);
          if (dirty) setDraft(snapshot);
        }
        setRunSetup((s) => s && ({ ...s, savedRevision: snapshot.meta.revision }));
        setRunPhase("正在检查几何、人群与楼层通路…");
        const validated = await api("/api/workbench/scene/validate", { scene: snapshot });
        payload = { scene: validated.scene, baseline_only: true };
      }
      setRunPhase("正在创建计算任务…");
      submitting = true;
      const result = await api(endpoint, payload);
      comparisonFocus.current = runSetup.sourceRun
        ? { id: result.run.run_id, floor: runSetup.viewFloor, time: runSetup.viewTime } : null;
      setJob(result.run);
      setRunSetup(null); setRunPhase(""); setTaskVisible(true); setTaskExpanded(true);
      setConnectionError(""); setOpeningError("");
      setPlaying(false);
      history.replaceState(
        null,
        "",
        `?${bundle ? "run=" + encodeURIComponent(bundle.run.run_id) + "&" : ""}task=${encodeURIComponent(result.run.run_id)}`,
      );
      watchTask(result.run.run_id);
    } catch (e: any) {
      const uncertain = submitting && !e.status;
      setRunError(uncertain ? e.message + "。未能确认任务是否创建，请先查看计算记录，再决定是否重新提交。" : e.message);
      setRunUncertain(uncertain); setRunPhase("");
      setBusy("");
    }
  }
  function watchTask(runId: string) {
    clearTimeout(taskTimer.current);
    const watch = ++taskWatchSeq.current;
    setBusy("run");
    setConnectionError(""); setTaskVisible(true);
    setJob((previous) => previous?.run_id === runId && ["queued", "running"].includes(previous.status)
      ? previous : { run_id: runId, status: "connecting" });
    const poll = async () => {
      try {
        const d = await api(`/api/workbench/runs/${encodeURIComponent(runId)}`);
        if (watch !== taskWatchSeq.current) return;
        setJob(d.run);
        if (d.run.status === "succeeded") {
          try { setRuns((await api("/api/workbench/runs")).runs); } catch { /* Result loading remains available. */ }
          const destination = d.run.baseline_run_id ? "compare" : d.run.baseline_only ? "analysis" : "playback";
          const opened = await openRun(d.run.run_id, "baseline", true, destination);
          if (watch !== taskWatchSeq.current) return;
          const context = comparisonFocus.current;
          if (opened && context?.id === d.run.run_id) {
            setFloor(context.floor); setTime(context.time); setRightOpen(true);
            comparisonFocus.current = null;
          }
          if (!opened) setOpeningError("请使用“查看回放”等入口重试读取结果。");
          else notify("真实计算已完成，已打开对应结果。");
          setBusy("");
        } else if (d.run.status === "failed") {
          if (runStatus(d.run) !== "cancelled") setError(d.run.error?.message || "计算失败，原结果仍保留。");
          setTaskExpanded(true);
          setBusy("");
        } else taskTimer.current = setTimeout(poll, 1500);
      } catch (e: any) {
        if (watch !== taskWatchSeq.current) return;
        if (e.status === 404 || e.status === 410) {
          stopTracking();
          setError(e.message || "这条任务记录已不可用。");
          return;
        }
        setConnectionError(e.message); setTaskExpanded(true);
      }
    };
    taskTimer.current = setTimeout(poll, 600);
  }
  function stopTracking() {
    clearTimeout(taskTimer.current);
    taskWatchSeq.current++;
    comparisonFocus.current = null;
    setJob(null); setConnectionError(""); setTaskVisible(false); setBusy("");
    const url = new URL(location.href);
    url.searchParams.delete("task");
    history.replaceState(null, "", url);
  }
  function followTask(id: string) {
    setProjects(false);
    setTaskExpanded(true);
    setPlaying(false);
    setOpeningError("");
    setError("");
    const url = new URL(location.href);
    url.searchParams.set("task", id);
    history.replaceState(null, "", url);
    watchTask(id);
  }
  async function controlTask(action: "cancel" | "retry") {
    if (!job) return;
    if (action === "retry" && (busy || (dirty && !savedMatches && !sameLayout(native, draftBase)))) {
      throw new Error("请先结束当前操作并保存或撤销草稿，再按原输入重试。");
    }
    const watch = taskWatchSeq.current;
    if (action === "retry") setBusy("run");
    try {
      const { run } = await api(`/api/workbench/runs/${encodeURIComponent(job.run_id)}/${action}`, {});
      if (watch !== taskWatchSeq.current) return;
      if (action === "retry") {
        setJob(run);
        followTask(run.run_id);
      } else {
        clearTimeout(taskTimer.current);
        taskWatchSeq.current++;
        setJob(run);
        setConnectionError("");
        setBusy("");
        setTaskExpanded(true);
      }
    } catch (e: any) {
      if (action === "retry" && watch === taskWatchSeq.current) setBusy("");
      if (e.status) throw e;
      throw new Error("未能确认操作结果，请在计算记录中检查状态，避免重复提交。");
    }
  }
  async function taskResults(next: string) {
    if (!job || job.status !== "succeeded") return;
    if (dirty && !savedMatches) { notify("请先保存或撤销当前草稿，再打开任务结果。"); return; }
    const opened = bundle?.run.run_id === job.run_id && !dirty ? true : await openRun(job.run_id);
    if (opened) { setMode(next); setTaskExpanded(false); setOpeningError(""); }
    else setOpeningError("暂时无法读取结果，请重试。");
  }
  async function taskInput() {
    if (!job) return;
    if (busy || layoutInputIssues || (dirty && !savedMatches && !sameLayout(native, draftBase)))
      throw new Error("请先结束当前操作并保存或撤销草稿。");
    const watch = taskWatchSeq.current;
    const { scene, revision } = await readTaskInput(job, api);
    if (watch !== taskWatchSeq.current) return;
    if (native !== nativeRef.current) throw new Error("读取期间布局已改变，当前布局已保留。");
    if (revision != null) {
      openVersion(scene);
      // Identical geometry can still be a distinct saved candidate revision.
      if (sameLayout(scene, native)) setDraft(scene);
    } else {
      addDraft(scene); restoreInputs(scene); setMode("building");
      const url = new URL(location.href);
      url.searchParams.delete("task");
      url.searchParams.delete("layout");
      history.replaceState(null, "", url);
    }
    openRight(); setTaskExpanded(false);
  }
  async function loadHeat() {
    if (dirty) {
      notify("草稿还没有计算结果，不能加载旧布局热力图。");
      return;
    }
    if (heat) {
      setHeat(false);
      return;
    }
    setHeat(true);
  }
  async function importFile(e: any) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    if (busy) { notify("当前操作尚未结束，请稍后导入场景。"); return; }
    setBusy("import");
    try {
      if (f.size > 2 * 1024 * 1024)
        throw new Error("JSON 场景须不超过 2 MiB。");
      const data = JSON.parse(await f.text());
      const result = await api("/api/workbench/scene/validate", {
        scene: data,
      });
      addDraft(result.scene);
      zoneTemplates.current = result.scene.floors.map((f) =>
        structuredClone(f.crowd.zones),
      );
      setCount0(String(initialCount(result.scene.floors[0])));
      setCount1(String(initialCount(result.scene.floors[1])));
      setHorizon(String(result.scene.floors[0].params.T));
      setImportName(f.name);
      setWidth(String(result.scene.stair.width_m));
      if (navigationPreview) { setDraftRecovery(null); setHomeOpen(false); setMode("building"); setFloor(0); setSelected("floor:0"); }
      notify("导入校验通过，已打开为新的布局草稿。");
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }
  function switchMode(next: string) {
    if (next !== mode) {
      setRequestedView("");
      setPlaying(false);
    }
    if (["playback", "analysis", "compare"].includes(next) && dirty && bundle) {
      const recovery = { scene: native, base: draftBase, undo, saved_at: new Date().toISOString(), ...(navigationPreview ? { floor, selected } : {}) };
      if (!sameLayout(native, draftBase)) try {
        localStorage.setItem(`archflow.studio.draft.v1:${bundle.run.run_id}`, JSON.stringify(recovery));
      }
      catch { setDraftStorageError("草稿暂存在当前页，浏览器无法备份；请及时返回建筑保存。"); }
      setDraftRecovery(recovery); setDraft(null); setUndo([]); setRedo([]); setHeat(false);
      if (!savedMatches) notify("已保留编辑草稿，正在查看上次计算结果；返回布局可继续编辑。");
    }
    if ((next === "building" || navigationPreview && ["scenario", "live"].includes(next)) && draftRecovery) {
      setDraft(draftRecovery.scene); setDraftBase(draftRecovery.base); setUndo(draftRecovery.undo || []); restoreInputs(draftRecovery.scene);
      if (navigationPreview) {
        setFloor(draftRecovery.floor === 1 ? 1 : 0);
        if (typeof draftRecovery.selected === "string") setSelected(draftRecovery.selected);
      }
      setDraftRecovery(null);
    }
    if (next === "compare") setHeat(!!bundle?.run.comparison);
    else if (mode === "compare") setHeat(next === "analysis");
    if (navigationPreview && ["scenario", "analysis", "compare"].includes(next)) openRight();
    setMode(next);
    if (next === "building" || next === "live") setPlaying(false);
  }
  function switchKey(next: string) {
    if (busy) return;
    if (dirty) {
      notify("请先保存草稿或撤销改动，再切换结果。");
      return;
    }
    setPlaying(false);
    if (bundle.views[next]) activateView(bundle.views[next]);
    else setRequestedView(next);
  }
  function activateView(view: any) {
    const next = view.key;
    setRequestedView("");
    setKey(next);
    if (next !== "baseline") setCandidate(next);
    restoreInputs(view.native);
    setTime((t) => Math.min(t, view.stats.horizon));
    setPlaying(false);
    const url = new URL(location.href);
    if (next === "baseline") url.searchParams.delete("view");
    else url.searchParams.set("view", next);
    history.replaceState(null, "", navigationPreview ? url : url.search);
  }
  const sceneProps = {
    time,
    floor,
    selected: mode === "analysis" && activeHotspot ? "" : selected,
    onSelect: selectedObject,
    dimension,
    exploded,
    cutaway,
    heat,
    grid,
    people: people && !dirty,
    onPose: sync ? setPose : undefined,
    pose: sync ? pose : undefined,
    reset,
    labels,
    legend: materialKey,
    focus,
    editing: mode === "building",
    hotspot: mode === "analysis" ? activeHotspot : null,
    hotspotFocus,
  };
  const filtered = allObjects.filter(
    (o) =>
      !search ||
      `${o.name} ${o.source.id || ""}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );

  const sceneFileInput = <input ref={file} type="file" accept=".json,application/json" hidden onChange={importFile} />;
  const emptyLayoutDialog = layoutEditor && <NewBuilding source={layoutEditor} onCreate={applyLayout} onClose={() => setLayoutEditor(null)} />;
  const importScreen = buildingImport && <ImportBuilding
    scene={buildingImport.scene} initialFloor={buildingImport.floor} entry={buildingImport.entry}
    onApply={(next: any, fi: number) => {
      zoneTemplates.current = next.floors.map((f: any) => structuredClone(f.crowd.zones));
      addDraft(next); restoreInputs(next); setFloor(fi); setMode("building"); setSelected(`floor:${fi}`); setBuildingImport(null);
      if (navigationPreview) { setDraftRecovery(null); setHomeOpen(false); setRightOpen(false); }
      notify("图纸已放入草稿。可在二维视图中沿图描绘墙体。");
    }}
    onClose={() => setBuildingImport(null)}
    onJSON={() => { setBuildingImport(null); file.current?.click(); }}
  />;
  if (navigationPreview && importScreen) return <>{importScreen}{sceneFileInput}</>;
  if (navigationPreview && ifcSource) return <IfcPreview source={ifcSource} onClose={() => setIfcSource(null)} onApply={(next) => {
    zoneTemplates.current = [[], []];
    addDraft(next);
    restoreInputs(next);
    setFloor(0);
    setMode("building");
    setSelected("floor:0");
    setDraftRecovery(null);
    setIfcSource(null);
    setHomeOpen(false);
    setRightOpen(false);
    notify("IFC 草稿已生成。请在建筑页核对楼梯和疏散出口。");
  }} />;
  if (navigationPreview && homeOpen) {
    const resume = draftRecovery?.scene || native;
    const keepEditing = !!draftRecovery || dirty && !savedMatches;
    const plan = resume?.floors.map((level: any) => level.meta.floorplan).find(validPlan);
    return <><ProjectHome current={resume?.meta.name} version={keepEditing ? "布局草稿" : savedMatches ? `已保存 V${saved.meta.revision}` : "双层场馆"}
      planUrl={plan?.data_url} runs={runs} loading={loading} busy={!!busy} error={error} keepEditing={keepEditing}
      onResume={() => { switchMode("live"); setHomeOpen(false); }}
      onEdit={() => { switchMode("building"); setHomeOpen(false); }}
      onImport={() => openBuildingImport("new")} onIfc={openIfcImport} onEmpty={() => openLayoutEditor(true)}
      onArchive={(id) => openRun(id, "baseline", false, "analysis").then((opened) => { if (opened) setHomeOpen(false); })}
      onHistory={() => { setHomeOpen(false); setProjects(true); }}
      onRename={(name) => {
        if (!resume || resume.meta.name === name) return;
        const renamed = { ...resume, meta: { ...resume.meta, name } };
        const scope = `archflow.studio.fields.v1:${bundle?.run.run_id || "new"}:${key}`;
        try {
          const previousKey = `${scope}:${resume.meta.name}`;
          const previous = localStorage.getItem(previousKey);
          if (previous) {
            const nextKey = `${scope}:${name}`;
            const existing = JSON.parse(localStorage.getItem(nextKey) || "{}");
            localStorage.setItem(nextKey, JSON.stringify({ ...existing, ...JSON.parse(previous) }));
            localStorage.removeItem(previousKey);
          }
        } catch { setDraftStorageError("浏览器无法迁移未应用的属性，请核对属性后再保存。"); }
        addDraft(renamed);
        if (draftRecovery) {
          restoreInputs(resume);
          setFloor(draftRecovery.floor === 1 ? 1 : 0);
          if (typeof draftRecovery.selected === "string") setSelected(draftRecovery.selected);
        }
        setDraftRecovery(null);
        setMode("building");
        setHomeOpen(false);
        notify("场馆名称已更新到布局草稿，保存场景后会保留该名称。");
      }}
    />{emptyLayoutDialog}{sceneFileInput}</>;
  }
  function openProjectHome() {
    if (navigationPreview) { setPlaying(false); setHomeOpen(true); }
    else setProjects(true);
  }
  const archiveId = !loading && archiveRunId(bundle?.run, dirty);
  const archive = archiveId && <RunArchive key={archiveId} runId={archiveId} disabled={!!busy} />;
  const modeActive = (id: string) => id === "building" ? layoutModes.includes(mode)
    : id === "playback" ? ["playback", "analysis"].includes(mode) : mode === id;
  const showEmptyResults = navigationPreview && !bundle && !loading && resultModes.includes(mode) && !!native;

  return (
    <div
      className={
        "app " + (navigationPreview ? "navigation-workspace " : "") +
        (mode === "live" ? "live-mode " : "") +
        (!leftOpen ? "left-closed " : "") +
        (!rightOpen ? "right-closed" : "")
      }
    >
      <header className="project-bar">
        <button
          className="wordmark"
          onClick={openProjectHome}
          aria-label="返回你的场馆"
        >
          <span className="logo-mark">
            <i />
            <i />
            <i />
          </span>
          <b>流构</b>
          <span>ArchFlow</span>
        </button>
        <span className="project-separator" />
        <button className="project-name" onClick={openProjectHome}>
          {native?.meta.name || "双层场馆"} <ChevronDown size={13} />
        </button>
        <span className={"save-state " + (dirty && !savedMatches ? "draft" : "")}>
          <i />
          {dirty
            ? savedMatches
              ? `已保存 V${saved.meta.revision} · 待计算`
              : "布局草稿"
            : savedMatches
              ? `已另存 V${saved.meta.revision}`
              : "已归档结果"}
        </span>
        <div className="project-actions">
          <button className="history-shortcut" title="打开项目" aria-label="打开项目" onClick={() => setProjects(true)}>
            <FolderOpen size={17} />
          </button>
          {(!navigationPreview || ["building", "scenario"].includes(mode)) && <button className="quiet" onClick={save} disabled={!native || !!busy}>
            <Save size={15} />
            保存布局
          </button>}
          {(!navigationPreview || ["building", "scenario"].includes(mode)) && <button
            className="run-button"
            aria-label="运行仿真"
            onClick={prepareRun}
            disabled={!native || loading || !!busy}
          >
            {busy === "run" ? (
              <LoaderCircle size={15} className="spin" />
            ) : (
              <Play size={14} fill="currentColor" />
            )}
            {busy === "run" ? "正在计算" : runSuspended ? "继续计算设置" : "运行仿真"}
          </button>}
        </div>
      </header>
      <nav className="mode-bar" aria-label="工作模式">
        {(navigationPreview ? previewModes : modes).map(([id, label]) => (
          <button
            key={id}
            className={modeActive(id) ? "selected" : ""}
            onClick={() => switchMode(id)}
            aria-current={modeActive(id) ? "page" : undefined}
          >
            {label}
          </button>
        ))}
        <div className="mode-end">
          <button onClick={() => setHelp(true)} title="使用帮助">
            <Info size={15} />
            使用帮助
          </button>
        </div>
      </nav>
      {navigationPreview && layoutModes.includes(mode) && <nav className="result-navigation layout-navigation" aria-label="布局视图">
        <button onClick={() => switchMode("building")} aria-current={mode === "building" ? "page" : undefined}>建筑</button>
        <button onClick={() => switchMode("scenario")} aria-current={mode === "scenario" ? "page" : undefined}>人群与运行</button>
      </nav>}
      {navigationPreview && ["playback", "analysis"].includes(mode) && <nav className="result-navigation" aria-label="结果视图">
        <button onClick={() => switchMode("playback")} aria-current={mode === "playback" ? "page" : undefined}>回放</button>
        <button onClick={() => switchMode("analysis")} aria-current={mode === "analysis" ? "page" : undefined}>分析</button>
        {bundle && <button className="result-edit" onClick={() => switchMode("building")}>{draftRecovery ? "返回当前草稿" : "编辑本次布局"}</button>}
      </nav>}
      {error && (
        <div className="error-banner" role="alert">
          <Info size={16} />
          <span>{error}</span>{native && <button onClick={() => setProblemsOpen(true)}>查看原因与修改位置</button>}
          <button onClick={() => setError("")} aria-label="关闭错误">
            <X size={16} />
          </button>
        </div>
      )}
      {(draftRecovery || draftStorageError) && <div className="draft-recovery" role="status">{draftStorageError || `发现本浏览器未保存的布局草稿：${draftRecovery.scene?.meta?.name || "双层场馆"}`} {draftRecovery && <><button onClick={() => { const recovery = draftRecovery; addDraft(recovery.scene); restoreInputs(recovery.scene); setUndo(recovery.undo || []); setDraftBase(recovery.base || native); setDraftRecovery(null); setMode("building"); }}>恢复布局草稿</button><button onClick={() => setDraftRecovery(null)}>使用当前布局</button></>}</div>}
      {showEmptyResults && <EmptyResults mode={mode as "playback" | "analysis" | "compare"} onRun={beginEvaluation} onLive={() => switchMode("live")} onEdit={() => { switchMode("building"); setRightOpen(true); }} />}
      <div className="main-layout" style={showEmptyResults ? { display: "none" } : undefined}>
        <aside className="object-panel" aria-label="对象管理器">
          <div className="panel-title">
            <b>项目结构</b>
            <IconButton title="收起对象面板" onClick={() => setLeftOpen(false)}>
              <ChevronsLeft size={15} />
            </IconButton>
          </div>
          <div className="object-search">
            <Search size={14} />
            <input
              placeholder="查找对象"
              aria-label="查找对象"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <kbd>⌕</kbd>
          </div>
          <div className="tree-project">
            <Box size={17} />
            <b>{native?.meta.name || "双层场馆"}</b>
            <span>2 层</span>
          </div>
          <div className="tree-scroll">
            {native && (
              <>
                <div className="tree-section" style={{ marginTop: 0 }}>
                  垂直交通
                </div>
                <button
                  className={
                    "connector-row " + (selected === "stair" ? "active" : "")
                  }
                  onClick={() => selectedObject("stair")}
                >
                  <Spline size={15} />
                  <span>连接楼梯</span>
                  <small>ST-01</small>
                </button>
              </>
            )}
            {native &&
              [0, 1].map((fi) => (
                <div className="tree-floor" key={fi}>
                  <button
                    className={"floor-header" + (problemItems.some((p) => p.source === "当前布局" && (p.floor === fi || p.targets.some((id) => id.split(":")[1] === String(fi)))) ? " object-has-problem" : "")}
                    onClick={() =>
                      setExpanded((a) =>
                        a.includes(fi) ? a.filter((i) => i !== fi) : [...a, fi],
                      )
                    }
                  >
                    {expanded.includes(fi) ? (
                      <ChevronDown size={13} />
                    ) : (
                      <ChevronRight size={13} />
                    )}
                    <Layers size={15} />
                    <b>L{fi + 1}</b>
                    <span>{fi ? "二层空间" : "一层空间"}</span>
                    <span className="tree-count">
                      {filtered.filter((o) => o.floor === fi).length}
                    </span>
                  </button>
                  {expanded.includes(fi) && (
                    <div className="tree-items">
                      {filtered
                        .filter(
                          (o) =>
                            o.floor === fi &&
                            o.kind !== "wall" &&
                            o.kind !== "crowd" &&
                            o.kind !== "obstacle",
                        )
                        .map((o) => (
                          <button
                            key={o.id}
                            className={(selected === o.id ? "active" : "") + (issueTargets.has(o.id) ? " object-has-problem" : "")}
                            onClick={() => selectedObject(o.id)}
                          >
                            {o.kind === "exit" ? (
                              <DoorOpen size={14} />
                            ) : o.kind === "crowd" ? (
                              <Users size={14} />
                            ) : o.kind === "floor" ? (
                              <Square size={14} />
                            ) : (
                              <Box size={14} />
                            )}
                            <span>{o.name}</span>
                            <small>{o.source.id}</small>
                          </button>
                        ))}
                      {filtered.some(
                        (o) => o.floor === fi && o.kind === "crowd",
                      ) && (
                        <details className="structure-group">
                          <summary>
                            人群区域{" "}
                            <small>
                              {
                                filtered.filter(
                                  (o) => o.floor === fi && o.kind === "crowd",
                                ).length
                              }
                            </small>
                          </summary>
                          {filtered
                            .filter((o) => o.floor === fi && o.kind === "crowd")
                            .map((o) => (
                              <button
                                key={o.id}
                                className={(selected === o.id ? "active" : "") + (issueTargets.has(o.id) ? " object-has-problem" : "")}
                                onClick={() => selectedObject(o.id)}
                              >
                                <Users size={13} />
                                <span>{o.name}</span>
                                <small>{o.source.count} 人</small>
                              </button>
                            ))}
                        </details>
                      )}
                      {filtered.some(
                        (o) =>
                          o.floor === fi &&
                          ["wall", "obstacle"].includes(o.kind),
                      ) && (
                        <details className="structure-group">
                          <summary>
                            墙体与障碍{" "}
                            <small>
                              {
                                filtered.filter(
                                  (o) =>
                                    o.floor === fi &&
                                    ["wall", "obstacle"].includes(o.kind),
                                ).length
                              }
                            </small>
                          </summary>
                          {filtered
                            .filter(
                              (o) =>
                                o.floor === fi &&
                                ["wall", "obstacle"].includes(o.kind),
                            )
                            .map((o) => (
                              <button
                                key={o.id}
                                className={(selected === o.id ? "active" : "") + (issueTargets.has(o.id) ? " object-has-problem" : "")}
                                onClick={() => selectedObject(o.id)}
                              >
                                <Square size={13} />
                                <span>{o.name}</span>
                              </button>
                            ))}
                        </details>
                      )}
                    </div>
                  )}
                </div>
              ))}
            {native && mode !== "building" && (
              <>
                <div className="tree-section layer-heading">显示图层</div>
                <label className="layer-row">
                  <input
                    type="checkbox"
                    checked={people}
                    onChange={(e) => setPeople(e.target.checked)}
                    disabled={dirty}
                  />
                  <Users size={14} />
                  人群位置
                  <span className="layer-dot people-dot" />
                </label>
                <label className="layer-row">
                  <input
                    type="checkbox"
                    checked={heat}
                    onChange={loadHeat}
                    disabled={dirty}
                  />
                  <Grip size={14} />
                  密度图层
                  <span className="layer-dot heat-dot" />
                </label>
                <label className="layer-row">
                  <input
                    type="checkbox"
                    checked={grid}
                    onChange={(e) => setGrid(e.target.checked)}
                  />
                  <Map size={14} />
                  参考网格 <span className="layer-note">2 m</span>
                </label>
              </>
            )}
          </div>
          <div className="tree-footer">
            <span className="model-source">
              <i />
              STDDN / ONNX
            </span>
            <button onClick={() => setSource(true)}>
              数据与版本
              <ArrowUpRight size={13} />
            </button>
            <span>{dirty ? "当前布局草稿" : "双层仿真研究场景"}</span>
          </div>
        </aside>
        <main className={"workspace-center" + (editing ? " editing-workspace" : "")}>
          <div className="viewport-heading">
            <div>
              <span className="section-eyebrow">
                {comparing ? "方案比较" : dirty ? "建筑草稿" : "建筑仿真"}
              </span>
              <h1>
                {comparing
                  ? "比较布局方案"
                  : dirty
                    ? "修改布局，验证新的方案"
                    : native?.meta.name || "双层场馆"}
                <span>
                  {comparing ? "A / B" : dirty ? "未计算" : "L1 + L2"}
                </span>
              </h1>
            </div>
            <div className="view-heading-actions">
              {!leftOpen && (
                <IconButton title="打开对象面板" onClick={openLeft}>
                  <ChevronsRight size={16} />
                </IconButton>
              )}
              {!rightOpen && (
                <IconButton title="打开属性面板" onClick={openRight}>
                  <SlidersHorizontal size={16} />
                </IconButton>
              )}
              <button
                className="saved-indicator"
                onClick={() => setProjects(true)}
              >
                <Clock3 size={13} />
                {dirty ? "与旧结果独立" : "查看运行记录"}
              </button>
            </div>
          </div>
          {native && <VersionBar native={comparing ? candidateView?.native || bundle.native : native} draft={draft} saved={saved} run={bundle?.run} viewKey={comparing ? candidate || "baseline" : key} before={dirty ? draftBase || current?.native || native : bundle.native} draftFrom={draftFrom} unavailable={comparing && !candidateView} loading={comparing && !!pendingView} failed={!!viewFailure} onHistory={() => setProjects(true)} />}
          {comparing && !loading && comparison && <CandidateOverview key={bundle.run.run_id} runId={bundle.run.run_id}
            comparison={comparison} parameter={comparedParameter} selected={candidate} baselineTime={bundle.views.baseline.stats.complete}
            horizon={bundle.views.baseline.stats.horizon} selectedChanges={savedLayoutChanges?.length}
            disabled={!!busy} onSelect={(id) => { setPlaying(false); setCandidate(id); }} onRetry={(row) => prepareComparison(false, row)}>
            <PairedReview currentRunId={bundle.run.run_id} onOpen={() => setPlaying(false)} />
          </CandidateOverview>}
          {!["building", "scenario"].includes(mode) && <div className="canvas-toolbar">
            <div className="segmented" aria-label="视图类型">
              <button
                className={dimension === "3d" ? "active" : ""}
                onClick={() => setDimension("3d")}
              >
                <Box size={14} />
                3D
              </button>
              <button
                className={dimension === "2d" ? "active" : ""}
                onClick={() => {
                  setDimension("2d");
                  if (floor === -1) setFloor(0);
                }}
              >
                <Map size={14} />
                2D
              </button>
            </div>
            <span className="tool-divider" />
            <div className="floor-choice">
              <Layers size={14} />
              <select
                aria-label="查看楼层"
                value={floor}
                onChange={(e) => setFloor(Number(e.target.value))}
              >
                <option value={-1}>全部楼层</option>
                <option value={0}>L1 · 一层</option>
                <option value={1}>L2 · 二层</option>
              </select>
            </div>
            <span className="tool-divider" />
            <button
              className={exploded ? "tool-active" : ""}
              title="展开楼层"
              onClick={() => setExploded((v) => !v)}
              disabled={dimension === "2d" || floor !== -1}
            >
              <Layers size={14} />
              展开楼层
            </button>
            <button
              className={cutaway ? "tool-active" : ""}
              title="剖切视图"
              onClick={() => setCutaway((v) => !v)}
            >
              <Eye size={14} />
              剖切视图
            </button>
            <div className="toolbar-end">
              <IconButton
                title="构件标签"
                active={labels}
                onClick={() => setLabels((v) => !v)}
              >
                <Tags size={15} />
              </IconButton>
              <IconButton
                title="构件配色图例"
                active={materialKey}
                onClick={() => setMaterialKey((v) => !v)}
              >
                <Palette size={15} />
              </IconButton>
              <IconButton
                title="定位所选构件"
                onClick={() => {
                  if (object?.floor === 1 && floor === -1) setFloor(1);
                  else if (object && object.floor < 2 && floor !== -1)
                    setFloor(object.floor);
                  setFocus((v) => v + 1);
                }}
              >
                <Focus size={15} />
              </IconButton>
              {comparing && (
                <label className="sync-control">
                  <input
                    type="checkbox"
                    checked={sync}
                    onChange={(e) => setSync(e.target.checked)}
                  />
                  同步视图
                </label>
              )}
              <IconButton
                title="适应全场"
                onClick={() => setReset((r) => r + 1)}
              >
                <Maximize2 size={15} />
              </IconButton>
            </div>
          </div>}
          <section
            className={"viewports " + (editing ? "editing-viewports" : comparing ? "comparison" : "")}
            aria-label="建筑工作区"
          >
            {["building", "scenario"].includes(mode) && native && <LayoutEditor navigationPreview={navigationPreview} intent={mode as "building" | "scenario"} scene={native} selected={selected} floor={floor === 1 ? 1 : 0} onSelect={selectedObject} onFloor={setFloor} onChange={(next) => { addDraft(next); restoreInputs(next); }} properties={mode === "building" || object?.kind === "crowd" ? editorProperties : null} disabled={!!busy} scope={`${bundle?.run.run_id || "new"}:${key}:${native.meta.name}`} onFieldIssues={(pending, fields) => { setLayoutInputIssues(pending); setFieldProblems(fields); }} check={sceneCheck} onCheck={checkNow} onProblems={() => setProblemsOpen(true)} onUndo={undoDraft} onRedo={redoDraft} canUndo={undo.length > 0} canRedo={redo.length > 0} focusRequest={editorFocus} lastPassedScene={lastPassedScene} onRepair={applyRepair} onImport={() => openBuildingImport()} onNew={() => openLayoutEditor(true)} onOpenProperties={openRight} onStair={() => { setMode("building"); setSelected("stair"); setEditorFocus((v) => v + 1); openRight(); }} onPeople={() => { setMode("scenario"); setSelected(`floor:${floor === 1 ? 1 : 0}`); setEditorFocus((v) => v + 1); openRight(); }} />}
            {mode === "live" && native && <LiveWorkspace scene={native} sceneName={native.meta.name || "当前场馆"} onOpenLayout={() => switchMode("building")} onOpenHistory={() => setProjects(true)} />}
            {mode !== "live" && !["building", "scenario"].includes(mode) && <>
            {materialKey && (
              <div
                className="material-legend"
                role="note"
                aria-label="构件配色图例"
              >
                <header>
                  <b>{heat ? "分析视图" : "构件辨识"}</b>
                  <button
                    aria-label="关闭配色图例"
                    onClick={() => setMaterialKey(false)}
                  >
                    <X size={12} />
                  </button>
                </header>
                {heat ? (
                  <p>建筑配色已减弱。彩色图层表示密度，请看独立的数值图例。</p>
                ) : (
                  <div>
                    {materialLegend.map((item) => (
                      <span key={item.label}>
                        <i
                          style={{
                            background:
                              "#" + item.color.toString(16).padStart(6, "0"),
                          }}
                        />
                        {item.label}
                      </span>
                    ))}
                  </div>
                )}
                <small>材质仅帮助识别构件</small>
              </div>
            )}
            {loading ? (
              <div className="viewport-message" role="status">
                <LoaderCircle className="spin" size={27} />
                <h2>{loadingStage}</h2>
                <p>先显示原方案，选中候选后再读取对应轨迹</p>
              </div>
            ) : (
              native && (
                <>
                  <div className="viewport-cell">
                    <div className="viewport-label">
                      <i className="series-a" />
                      <strong>
                        {comparing
                          ? "A · 原方案"
                          : dirty
                            ? "布局草稿"
                            : key === "baseline"
                              ? "原方案"
                              : `方案 ${key}`}
                      </strong>
                      <span>{(comparing ? bundle.native : native).stair.width_m.toFixed(2)} m 楼梯</span>
                    </div>
                    <SceneView
                      {...sceneProps}
                      view={mainView}
                      geometryOnly={dirty || !mainView}
                      onHeatCell={!comparing && !dirty ? inspectHeatCell : undefined}
                      native={comparing ? bundle.native : native}
                      label="A"
                    />
                    <div className="viewport-caption">
                      {dimension === "3d" ? "轴测视图" : "正交平面"}
                      <span>·</span>
                      {floor === -1 ? "全部楼层" : `L${floor + 1}`}
                      {exploded && floor === -1 && (
                        <>
                          <span>·</span>展示间距 +5 m
                        </>
                      )}
                    </div>
                  </div>
                  {comparing && candidateView && (
                    <div className="viewport-cell">
                      <div className="viewport-label">
                        <i className="series-b" />
                        <strong>B · {candidate}</strong>
                        <span>
                          {candidateView.native.stair.width_m.toFixed(2)} m 楼梯
                        </span>
                      </div>
                      <SceneView
                        {...sceneProps}
                        view={candidateView}
                        native={candidateView.native}
                        pose={sync ? pose : undefined}
                        onPose={sync ? setPose : undefined}
                        label="B"
                      />
                      <div className="viewport-caption">
                        {comparable
                          ? "同条件 · 同时刻"
                          : "条件不同，不能直接比较"}
                        <span>·</span>
                        {format(time)} s
                      </div>
                    </div>
                  )}
                  {pendingView && <div className="view-request" role={viewFailure ? "alert" : "status"} data-testid="view-request">
                    {viewFailure ? <Info size={16} /> : <LoaderCircle size={16} className="spin" />}
                    <span>{viewFailure ? `方案 ${pendingView} 读取失败。当前画面已保留。${viewFailure}` : `正在读取方案 ${pendingView} 的轨迹和布局…`}</span>
                    {viewFailure && <button onClick={() => setViewAttempt(n => n + 1)}>重试读取</button>}
                    {!comparing && <button onClick={() => activateView(current)}>{viewFailure ? "关闭" : "取消切换"}</button>}
                  </div>}
                  <div className="canvas-tools">
                    <IconButton title="选择对象" active>
                      <MousePointer2 size={17} />
                    </IconButton>
                    <IconButton
                      title="旋转与平移：拖动画面，右键平移"
                      onClick={() =>
                        notify(
                          "拖动旋转，右键拖动平移，滚轮缩放；二维模式仅平移和缩放。",
                        )
                      }
                    >
                      <Move3d size={18} />
                    </IconButton>
                    <span />
                    <IconButton
                      title="重置视角"
                      onClick={() => setReset((r) => r + 1)}
                    >
                      <RotateCcw size={17} />
                    </IconButton>
                  </div>
                  <div className="orientation">
                    <span>N</span>
                    <svg width="46" height="46" viewBox="0 0 46 46">
                      <path
                        d="M23 8v27M23 35l15-8M23 35L8 27"
                        stroke="#8a9aa6"
                        fill="none"
                      />
                      <circle cx="23" cy="8" r="2" fill="#315cdd" />
                      <circle cx="38" cy="27" r="2" fill="#89969b" />
                    </svg>
                  </div>
                  {heat && (
                    <div className="heat-legend">
                      <span>当前帧扩散密度 · 人/m²</span>
                      <i
                        style={{
                          background: `linear-gradient(90deg,${densityStops.join(",")})`,
                        }}
                      />
                      <div>
                        <b>0 · 不着色</b>
                        <b>2+</b>
                      </div>
                      <small>保存帧 {frameAt(mainView.trajectory, time).time_s.toFixed(2)} s · 高斯扩散显示</small>
                      {!comparing && <small>点击热区可查当前热点</small>}
                    </div>
                  )}
                  {mode === "analysis" && activeHotspot && <div className="hotspot-focus-note"><b>已定位：{activeHotspot.label} · 网格 {activeHotspot.ix}, {activeHotspot.iy}</b><span>指示框标记所选网格，拖动时间轴查看过程。</span><button onClick={showHotspotDetails}>查看选中网格过程</button></div>}
                </>
              )
            )}
          </>}
          </section>
          {!dirty && !loading && current && (mode === "playback" || mode === "analysis") &&
            <EvacuationStatus view={current} present={counts!.present}
              disabled={!current.native || !!busy} onExtend={extendObservation} />}
          <div className="scene-status">
            <span>
              <span className="status-dot" />
              {mode === "building" ? "建筑编辑 · 当前楼层操作" : mode === "scenario" ? "人群配置 · 当前楼层操作" : dirty
                ? "草稿视图 · 旧结果未套用"
                : loading
                  ? "加载中"
                  : `已记录 ${mainView?.stats.initial || 0} 名人员 · 位置按保存帧显示`}
            </span>
            <button onClick={() => setSource(true)}>
              <Info size={12} />
              场景来源与显示说明
            </button>
          </div>
          {!["building", "scenario"].includes(mode) && <section
            className={"timeline-panel " + (dirty ? "disabled" : "")}
            aria-label="回放时间轴"
          >
            <div className="timeline-top">
              <div className="playback-buttons">
                <IconButton
                  title="回到开始"
                  onClick={() => {
                    setTime(0);
                    setPlaying(false);
                  }}
                  disabled={dirty}
                >
                  <SkipBack size={16} />
                </IconButton>
                <button
                  className="play-button"
                  aria-label={playing ? "暂停回放" : "播放回放"}
                  onClick={() => {
                    if (time >= maxTime) setTime(0);
                    setPlaying((v) => !v);
                  }}
                  disabled={dirty}
                >
                  {playing ? (
                    <Pause size={16} fill="currentColor" />
                  ) : (
                    <Play size={16} fill="currentColor" />
                  )}
                </button>
                <IconButton
                  title="下一记录帧"
                  disabled={dirty}
                  onClick={() => {
                    setPlaying(false);
                    const next = mainView?.trajectory.frames.find(
                      (f) => f.time_s > time + 1e-8,
                    );
                    if (next) setTime(next.time_s);
                  }}
                >
                  <SkipForward size={16} />
                </IconButton>
              </div>
              <span className="time-readout">
                <b data-testid="current-time">{dirty ? "—" : format(time)}</b>
                <small>
                  / {number(dirty ? native.floors[0].params.T : maxTime)} s
                </small>
              </span>
              <input
                aria-label="回放时刻"
                type="range"
                min={0}
                max={maxTime}
                step={0.08}
                value={dirty ? 0 : time}
                disabled={dirty}
                onChange={(e) => {
                  setPlaying(false);
                  setTime(Number(e.target.value));
                }}
              />
              <select
                aria-label="播放速度"
                value={speed}
                onChange={(e) => setSpeed(Number(e.target.value))}
              >
                {[0.25, 0.5, 1, 2, 4].map((v) => (
                  <option key={v} value={v}>
                    {v}×
                  </option>
                ))}
              </select>
            </div>
            <div className="chart-heading">
              <span>累计离场人数</span>
              <div>
                <span>
                  <i className="series-a" />
                  {comparing ? "A · 原方案" : "当前方案"}
                </span>
                {comparing && candidateView && (
                  <span>
                    <i className="series-b" />B · 修改方案
                  </span>
                )}
                <small>点击曲线定位时刻</small>
              </div>
            </div>
            {!dirty && current ? (
              <Curve
                views={
                  comparing
                    ? [
                        bundle.views.baseline,
                        ...(candidateView ? [candidateView] : []),
                      ]
                    : [current]
                }
                time={time}
                onTime={(t) => {
                  setTime(t);
                  setPlaying(false);
                }}
              />
            ) : (
              <div className="draft-timeline">
                <Clock3 size={17} />
                此布局还没有计算结果。校验并运行后，将显示对应回放和曲线。
              </div>
            )}
          </section>}
        </main>
        <aside className="properties" aria-label="属性与分析">
          <div className="panel-title">
            <b>
              {comparing
                ? "方案差异"
                : mode === "scenario"
                  ? "人群与场景"
                  : mode === "building"
                    ? "对象属性"
                    : mode === "analysis"
                      ? "空间分析"
                      : "仿真结果"}
            </b>
            <IconButton
              title="收起属性面板"
              onClick={() => setRightOpen(false)}
            >
              <PanelRightClose size={15} />
            </IconButton>
          </div>
          <div className="properties-scroll" ref={setEditorProperties}>
            {mode !== "building" && !(mode === "scenario" && object?.kind === "crowd") && native && (
              <>
                {mode === "scenario" ? (
                  <ScenarioSettings counts={[count0, count1]} horizon={horizon} zones={native.floors.map((f: any) => f.crowd?.zones || [])} templates={zoneTemplates.current} onCount={(floor, value) => floor ? setCount1(value) : setCount0(value)} onHorizon={setHorizon} onApply={editScenario} onValidate={validate} onZoneCount={editPopulationZone} onFocusZone={focusPopulationZone} busy={!!busy} />
                ) : (
                  <>
                    <div className="result-context">
                      <span className="tag">
                        {dirty ? "未计算" : "真实归档"}
                      </span>
                      <span>
                        {comparing
                          ? comparable ? "同条件比较" : "方案比较"
                          : key === "baseline"
                            ? "原方案 A"
                            : `方案 ${key}`}
                      </span>
                      <small>
                        {dirty
                          ? "请运行新的布局"
                          : `${mainView.stats.initial} 人 · ${number(mainView.stats.horizon)} s`}
                      </small>
                    </div>
                    {inspect && !dirty && !comparing && object && <PlaybackInspection view={current} object={object} onClose={() => setInspect(false)} />}
                    {dirty ? (
                      <div className="no-results">
                        <Clock3 size={25} />
                        <h3>布局已经修改</h3>
                        <p>
                          旧结果属于修改前的版本。请运行当前草稿，查看它自己的表现。
                        </p>
                        <button
                          className="outlined full"
                          onClick={() => setMode("building")}
                        >
                          返回建筑属性
                        </button>
                      </div>
                    ) : comparing && !bundle.run.comparison ? (
                      <div className="no-results">
                        <h3>当前方案已完成运行</h3>
                        <button className="outlined full" onClick={() => prepareComparison()} disabled={!!busy}>基于本次结果新建对比</button>
                        <button className="text-action" onClick={() => switchMode("analysis")}>先查看拥堵位置</button>
                      </div>
                    ) : comparing ? (
                      <>
                        <div className="property-section">
                          <h3>对比条件</h3>
                          <p className="property-note">{bundle.native.meta.name} · V{bundle.run.scene_revision} · {bundle.views.baseline.stats.initial} 人 · 观察 {number(bundle.views.baseline.stats.horizon)} s</p>
                          {bundle.run.baseline_run_id && <button className="text-action" disabled={!!busy} onClick={() => openRun(bundle.run.baseline_run_id, "baseline", false, "analysis")}>查看原方案运行记录</button>}
                          <button className="text-action" disabled={!!busy} onClick={() => prepareComparison()}>基于原方案再建对比</button>
                        </div>
                        {comparedParameter && comparedRow && comparisonTarget(comparedRow, comparedParameter) != null &&
                          <p className="property-note" data-testid="compared-change">{comparedParameter.label} · {number(comparedParameter.value)} → {number(comparisonTarget(comparedRow, comparedParameter))} {comparedParameter.unit}</p>}
                        {savedLayoutChanges && <div className="property-section comparison-changes">
                          <h3>{comparedRow.candidate_revision ? `布局 V${comparedRow.candidate_revision}` : "组合方案"}的改动</h3>
                          {savedLayoutChanges.map((change, i) => <p key={i}>{change.label}<span>{change.before} → {change.after} {change.unit}</span></p>)}
                        </div>}
                        {candidateView && comparable ? (
                          <>
                            <div className="comparison-summary">
                              <h2>
                                {candidateView.stats.complete != null &&
                                bundle.views.baseline.stats.complete != null &&
                                candidateView.stats.t90 != null &&
                                bundle.views.baseline.stats.t90 != null &&
                                candidateView.stats.complete >
                                  bundle.views.baseline.stats.complete &&
                                candidateView.stats.t90 <
                                  bundle.views.baseline.stats.t90
                                  ? "90% 的人离场更早，最后一人离场更晚"
                                  : "两案的离场和拥堵"}
                              </h2>
                              {(bundle.views.baseline.stats.remaining > 0 || candidateView.stats.remaining > 0) &&
                                <p>到 {number(bundle.views.baseline.stats.horizon)} 秒，原方案还剩 {bundle.views.baseline.stats.remaining} 人，修改后还剩 {candidateView.stats.remaining} 人。</p>}
                            </div>
                            <div className="delta-list">
                              <div>
                                <span>已离场</span>
                                <small>{bundle.views.baseline.stats.initial - bundle.views.baseline.stats.remaining} → {candidateView.stats.initial - candidateView.stats.remaining} 人</small>
                              </div>
                              <div>
                                <span>最终剩余</span>
                                <small>{bundle.views.baseline.stats.remaining} → {candidateView.stats.remaining} 人</small>
                              </div>
                              <div>
                                <span>累计拥堵量</span>
                                <small>{number(bundle.views.baseline.analysis.metrics.congestion_area_time.value)} → {number(candidateView.analysis.metrics.congestion_area_time.value)} m²·s</small>
                              </div>
                              {[
                                ["全部离场", "complete"],
                                ["90% 离场", "t90"],
                                ["95% 离场", "t95"],
                              ].map(([label, k]) => {
                                const a = bundle.views.baseline.stats[k],
                                  b = candidateView.stats[k],
                                  delta = a != null && b != null ? b - a : null;
                                return (
                                  <div key={k}>
                                    <span>{label}</span>
                                    <small>
                                      {format(a)} → {format(b)} s
                                    </small>
                                    <b
                                      className={
                                        delta == null
                                          ? ""
                                          : delta > 0
                                            ? "slower"
                                            : "faster"
                                      }
                                    >
                                      {delta == null
                                        ? "未完成"
                                        : `${delta > 0 ? "+" : ""}${delta.toFixed(2)} s`}
                                    </b>
                                  </div>
                                );
                              })}
                            </div>
                            <div className="tradeoff">
                              <Info size={15} />
                              <p>
                                请结合各项指标与修改量判断取舍。单次计算不等于现实建筑符合规范。
                              </p>
                            </div>
                            <DecisionPanel key={`${bundle.run.run_id}:${candidate}:${decision?.recorded_at || ""}`} bundle={bundle} candidate={candidate} decision={decision} error={decisionError} disabled={!!busy} onRecord={recordDecision} onExport={(value) => download("ArchFlow-方案比较.json", value)} />
                          </>
                        ) : pendingView ? (
                          <p className="property-note">{viewFailure ? "候选暂时无法读取，可在画面上重试或选择其他候选。" : "正在加载候选，暂时仅显示原方案。"}</p>
                        ) : (
                          <div className="no-results">
                            <Clock3 size={23} />
                            <h3>
                              {candidateView
                                ? "比较条件不一致"
                                : "这个方案没有计算结果"}
                            </h3>
                            <p>
                              {candidateView
                                ? "请核对初始人员、模型、时间范围和运行设置。"
                                : statusLabels[
                                    bundle.run.comparison?.candidates.find(
                                      (c) => c.candidate_id === candidate,
                                    )?.status
                                  ] + "。不会将未运行指标显示为零。"}
                            </p>
                          </div>
                        )}
                      </>
                    ) : mode === "analysis" ? (
                      <AnalysisPanel key={`${bundle.run.run_id}:${key}`} runId={bundle.run.run_id} view={current} time={time} heat={heat} selected={activeHotspot} onHeat={loadHeat} onLocate={locateHotspot} onClear={() => setHotspot(null)} onTime={(value) => { setTime(value); setPlaying(false); }} views={bundle.run.views} viewKey={key} onView={switchKey} onCompare={() => switchMode("compare")} onNewComparison={prepareComparison} busy={!!busy} />
                    ) : (
                      <>
                        <div className="primary-metric">
                          <Metric
                            label="全部离场时间"
                            value={format(current.stats.complete)}
                            unit={current.stats.complete != null ? "s" : ""}
                            sub="取自最后一次真实退出事件"
                          />
                        </div>
                        <div className="secondary-metrics">
                          <Metric
                            label="90% 离场时间"
                            value={format(current.stats.t90)}
                            unit={current.stats.t90 != null ? "s" : ""}
                          />
                          <Metric
                            label="最终剩余"
                            value={current.stats.remaining}
                            unit="人"
                          />
                        </div>
                        <div className="property-section">
                          <h3>
                            当前时刻 <span>{format(time)} s</span>
                          </h3>
                          <dl>
                            <dt>场内人数</dt>
                            <dd data-testid="present-count">
                              {counts.present} 人
                            </dd>
                            <dt>一层 / 二层 / 楼梯</dt>
                            <dd>{counts.split.join(" / ")}</dd>
                            <dt>累计离场</dt>
                            <dd>{counts.exited} 人</dd>
                          </dl>
                          <div className="progress-track">
                            <i
                              style={{
                                width: `${(counts.exited / current.stats.initial) * 100 || 0}%`,
                              }}
                            />
                          </div>
                          <p className="progress-caption">
                            {(
                              (counts.exited / current.stats.initial) * 100 || 0
                            ).toFixed(0)}
                            % 已离场 <span>共 {current.stats.initial} 人</span>
                          </p>
                        </div>
                          <div className="property-section">
                            <h3>选中构件</h3>
                            <p className="property-note">点选出口可查分段离场人数，点选楼梯可查跨层方向。</p>
                            <button
                              className="selected-object-row"
                              onClick={() => setMode("building")}
                            >
                              <Spline size={17} />
                              <div>
                                {object?.name}
                                <span>
                                  {object?.source.id || "ST-01"} ·{" "}
                                  {kindLabels[object?.kind]}
                                </span>
                              </div>
                              <ChevronRight size={14} />
                            </button>
                          </div>
                        <div className="property-section">
                          <h3>结果视图</h3>
                          <select
                            className="full-select"
                            aria-label="结果方案"
                            value={key}
                            onChange={(e) => switchKey(e.target.value)}
                          >
                            {bundle.run.views.map((k) => (
                              <option key={k} value={k}>
                                {k === "baseline"
                                  ? "原方案 A"
                                  : `修改方案 ${k}`}
                              </option>
                            ))}
                          </select>
                          <button
                            className="text-action"
                            onClick={() => bundle.run.comparison ? switchMode("compare") : prepareComparison()}
                            disabled={!!busy}
                          >
                            <GitCompareArrows size={14} />
                            {bundle.run.comparison ? "进入方案比较" : "基于本次结果新建对比"}
                            <ArrowUpRight size={12} />
                          </button>
                        </div>
                      </>
                    )}
                  </>
                )}
                <div className="property-source">
                  <span>计算来源</span>
                  <b>
                    {dirty ? (
                      "尚未产生新结果"
                    ) : (
                      <>
                        STDDN <span>· 已保存产物</span>
                      </>
                    )}
                  </b>
                  <button disabled={!bundle} onClick={() => setSource(true)}>
                    {dirty
                      ? "查看原归档的运行与模型"
                      : "查看运行、模型与输入版本"}
                    <ArrowUpRight size={12} />
                  </button>
                </div>
              </>
            )}
          </div>
        </aside>
      </div>
      <footer className="app-status">
        <span>
          <i />
          本地工作区 <span className="status-sep">/</span>{" "}
          {job
            ? `任务 ${runStatus(job) === "cancelled" ? "已取消" : statusLabels[job.status] || job.status}`
            : "计算与播放独立"}
        </span>
        <span>
          {importName || "单位：米 · 秒 · 人"}
          <span className="status-sep">/</span>ArchFlow Studio <b>0.1</b>
        </span>
      </footer>
      {toast && (
        <div className="toast" role="status">
          <Check size={16} />
          {toast}
          <button onClick={() => setToast("")} aria-label="关闭提示">
            <X size={14} />
          </button>
        </div>
      )}
      {job && taskVisible && <RunTaskPanel key={job.run_id} job={job} expanded={taskExpanded} connectionError={connectionError} openingError={openingError} onToggle={() => setTaskExpanded((v) => !v)} onDismiss={() => setTaskVisible(false)} onReconnect={() => watchTask(job.run_id)} onResults={taskResults} onAdjust={taskInput} onProblems={() => setProblemsOpen(true)} onControl={controlTask} onStopTracking={stopTracking} />}
      {job && !taskVisible && <button className="task-reopen" onClick={() => { setTaskVisible(true); setTaskExpanded(true); }}><Clock3 size={13} />查看上次任务</button>}
      {runSetup && !runSuspended && <RunSetup setup={runSetup} phase={runPhase} error={runError} uncertain={runUncertain} onHistory={() => { setRunSetup(null); setProjects(true); }} onClose={() => { if (!runPhase) setRunSetup(null); }} onStart={run} settings={runSettings} onSettings={setRunSettings} onProblems={() => setProblemsOpen(true)} onPeople={() => problemAction("scenario")} onObject={showComparisonObject} />}
      {problemsOpen && native && <ProblemsPanel reference={lastPassedScene} onRepair={applyRepair} scene={native} check={sceneCheck} issues={problemItems} checking={sceneCheck.state === "pending" || !!busy} onCheck={checkNow} onClose={() => setProblemsOpen(false)} onLocate={fixProblem} onAction={problemAction} />}
      {importScreen}
      {emptyLayoutDialog}
      {(projects || source || help) && (
        <div
          className="modal-backdrop"
          onClick={() => {
            setProjects(false);
            setSource(false);
            setHelp(false);
          }}
        >
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label={
              projects ? "项目与运行记录" : source ? "数据来源" : "使用帮助"
            }
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-title">
              <h2>
                {projects
                  ? "项目与运行记录"
                  : source
                    ? "数据来源与显示说明"
                    : "在场馆上开始工作"}
              </h2>
              <IconButton
                title="关闭窗口"
                onClick={() => {
                  setProjects(false);
                  setSource(false);
                  setHelp(false);
                }}
              >
                <X size={18} />
              </IconButton>
            </div>
            {projects ? (
              <>
                <p className="modal-description">
                  导出场景仅保存当前建筑与人群配置。打开一条已完成的计算记录后，可导出该次运行的归档。
                </p>
                <div className="project-modal-actions">
                  <button className="outlined" disabled={!!busy} onClick={() => openLayoutEditor(true)}>从双层模板新建</button>
                  <button
                    className="outlined"
                    onClick={() => openBuildingImport()}
                    disabled={!!busy}
                  >
                    <FileJson size={16} />
                    导入建筑
                  </button>
                  <button
                    className="outlined"
                    onClick={() => native && download("双层场景.json", native)}
                    disabled={!native}
                  >
                    <ArrowDownToLine size={16} />
                    导出场景
                  </button>
                  <button
                    className="outlined"
                    onClick={restoreSaved}
                    disabled={!!busy}
                  >
                    <FolderOpen size={16} />
                    恢复保存场景
                  </button>
                </div>
                {archive}
                <ArchiveReview onOpen={() => setPlaying(false)} />
                <PairedReview currentRunId={bundle?.run.run_id} onOpen={() => setPlaying(false)} />
                <VersionHistory runs={runs} currentRevision={savedMatches ? saved.meta.revision : null} currentRun={bundle?.run.run_id} disabled={!!busy} onOpenVersion={openVersion} onOpenRun={openRun}
                  onTask={id => {
                    if (dirty && !savedMatches && !sameLayout(native, draftBase)) { notify("请先保存或撤销草稿，再打开历史任务。"); return; }
                    followTask(id);
                  }} />
                <p className="property-note">
                  这里列出真实运行与保存的场景，尚未提供通用多项目管理。
                </p>
              </>
            ) : source && current ? (
              <>
                <p className="modal-description">
                  几何、轨迹和指标通过正式服务加载，并核对输入与产物关联。
                </p>
                <dl className="source-details">
                  <dt>运行编号</dt>
                  <dd>{bundle.run.run_id}</dd>
                  <dt>来源</dt>
                  <dd>STDDN 仿真 · {bundle.run.scene_name || "双层场景"}</dd>
                  <dt>当前产物</dt>
                  <dd>{key}</dd>
                  <dt>初始人员</dt>
                  <dd>{current.stats.initial} 人 · 保留稳定 ID</dd>
                  <dt>输入摘要</dt>
                  <dd>{current.trajectory.input_hash}</dd>
                  <dt>模型摘要</dt>
                  <dd>{current.trajectory.model_sha256}</dd>
                </dl>
                {archive}
                <ArchiveReview onOpen={() => setPlaying(false)} />
                <div className="source-explanation">
                  <h3>画面怎样对应数据</h3>
                  <p>
                    白模来自原场景墙线、设施和连接信息；墙体厚度与高度为显示假设，未增加新碰撞体。没有原始开洞数据的楼板不补造中庭。
                  </p>
                  <p>
                    展开楼层只增加 5 米显示偏移，实际层高仍为 3.5
                    米。楼梯按计算通行边界展示，设计宽度在属性中单列。
                  </p>
                  <p>
                    人员按保存帧显示，精确退出事件负责隐藏已离场人员。四肢动作仅为表现，不是行为模型或实测动作。
                  </p>
                  <p>
                    Studio 是默认工作台：在「实时」中观察连续入场；固定人群评估先运行布局，再在「结果」与「对比」中查看。
                  </p>
                </div>
              </>
            ) : (
              <>
                <p className="modal-description">
                  画面和选中对象会在模式切换时保留，无须按固定步骤翻页。
                </p>
                <ol className="help-list">
                  <li>
                    <b>先看实时，再做评估</b>
                    <span>
                      「实时」连续观察当前布局的逐帧人流；需要固定人群的回放、拥堵指标或方案对比时，先到「布局 → 人群与运行」运行一次评估。
                    </span>
                  </li>
                  <li>
                    <b>选中一个对象</b>
                    <span>
                      在「布局」中点击场馆里的楼梯、墙或出口，右侧查看对应属性；也可以从对象树定位。修改直接进入同一份草稿。
                    </span>
                  </li>
                  <li>
                    <b>回放与比较</b>
                    <span>
                      在「结果」中回放真实保存帧并查看热点，在「对比」中同步两方案视角与时刻。
                    </span>
                  </li>
                </ol>
              </>
            )}
          </section>
        </div>
      )}
      {sceneFileInput}
    </div>
  );
}
