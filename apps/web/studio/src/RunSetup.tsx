import { useEffect, useState } from "react";
import { ChevronRight, LoaderCircle, Play, Plus, X } from "lucide-react";
import { executionProblems, optimizationRequest, runParameters, runSummary } from "./run-model.mjs";
import { sceneChanges } from "./versions.mjs";
import { api, loadSavedVersions } from "./data";
import { objectsFor } from "./model.mjs";
import { objectCenter } from "./layout-editor.mjs";

export default function RunSetup({ setup, phase, error, uncertain, onHistory, onClose, onStart, onPeople, settings, onSettings, onProblems, onObject }: {
  setup: any; phase: string; error: string; uncertain: boolean; onHistory: () => void; onClose: () => void; onStart: (options: any, revisions?: number[]) => void; onPeople: () => void; settings: any; onSettings: (settings: any) => void; onProblems: () => void;
  onObject: (id: string) => void;
}) {
  const isComparison = !!setup.sourceRun;
  const versionMode = isComparison && !!settings.versionMode;
  const combinationMode = isComparison && !!settings.combinationMode;
  const [versions, setVersions] = useState<any[]>([]);
  const [older, setOlder] = useState<number | null>(null);
  const [versionLoading, setVersionLoading] = useState(false);
  const [versionError, setVersionError] = useState("");
  const revisions: number[] = settings.candidateRevisions ?? [0];
  const combination: string[] = settings.combination ?? [];
  const { objectId, selected, targets = [""], scan, maxRuns, limits } = settings;
  const available = isComparison ? runParameters(setup.scene, { manualExit: !scan }) : [];
  const combinationFields = available.filter(item => !item.manual && item.max > item.min);
  const combined = combinationFields.filter(item => combination.includes(item.id));
  const combinedBudgets = [...new Map(combined.map(item => [item.budget[0], item.budget])).values()];
  const parameters = available.filter((p) => p.objectId === objectId);
  const objects = isComparison ? objectsFor(setup.scene).filter((o) => ["exit", "passage", "facility", "stair"].includes(o.kind)) : [];
  if (setup.focus) {
    const { floor, x, localY } = setup.focus;
    const distances = new Map<string, number>(objects.map((object) => {
      if (object.kind === "stair" && floor === -1) return [object.id, 0];
      if (object.floor !== floor && object.kind !== "stair") return [object.id, Infinity];
      const center = object.kind === "stair"
        ? [object.source.x_m, floor === 1 ? object.source.upper_y_m : object.source.lower_y_m]
        : objectCenter(setup.scene, object.id);
      return [object.id, center?.every(Number.isFinite) ? Math.hypot(center[0] - x, center[1] - localY) : Infinity];
    }));
    objects.sort((a, b) => distances.get(a.id)! - distances.get(b.id)!);
  }
  const setMaxRuns = (maxRuns: string) => onSettings({ ...settings, maxRuns });
  const [inputError, setInputError] = useState("");
  const [resources, setResources] = useState<any>(null);
  useEffect(() => { let active = true; api("/api/health").then((health) => { if (active) setResources(health.execution_resources); }).catch(() => {}); return () => { active = false; }; }, []);
  async function readVersions(before?: number) {
    setVersionLoading(true);
    setVersionError("");
    try {
      const page = await loadSavedVersions(before);
      setVersions((existing) => before ? [...existing, ...page.versions] : page.versions);
      setOlder(page.older);
    } catch (error: any) {
      setVersionError(error.message);
    } finally {
      setVersionLoading(false);
    }
  }
  useEffect(() => {
    if (versionMode) void readVersions();
  }, [versionMode]);
  const parameter = parameters.find((p) => p.id === selected);
  const [budgetKey, budgetLabel, budgetUnit, budgetNote] = parameter?.budget || [];
  const budgetInput = parameter && <label className="run-field">{budgetLabel}<div><input aria-label="本次修改额度" type="number" min={0} step="any" value={limits[budgetKey]} disabled={!!phase} onChange={(e) => onSettings({ ...settings, limits: { ...limits, [budgetKey]: e.target.value } })} /><span>{budgetUnit}</span></div></label>;
  const summary = runSummary(setup.scene), changes = isComparison ? [] : sceneChanges(setup.before, setup.scene), locked = !!phase;
  const limitsProblems = executionProblems(setup.scene);
  function submit(e: any) {
    e.preventDefault(); setInputError("");
    if (versionMode) {
      if (revisions.every(revision => revision > 0)) onStart(null, revisions);
      return;
    }
    if (combinationMode) {
      try {
        const { max_runs, limits: budget } = optimizationRequest(setup.scene, combined[0].id, maxRuns, limits);
        onStart({ combination: combined.map(item => item.parameter), max_runs, limits: budget });
      } catch (e: any) { setInputError(e.message); }
      return;
    }
    try { onStart(isComparison ? optimizationRequest(setup.scene, selected, scan ? maxRuns : targets.length, limits, scan ? undefined : targets) : null); }
    catch (e: any) { setInputError(e.message); }
  }
  return <div className="modal-backdrop" onClick={() => !locked && onClose()}><section className="modal run-setup" role="dialog" aria-modal="true" aria-label="本次计算设置" onClick={(e) => e.stopPropagation()}>
    <div className="modal-title"><h2>{isComparison ? scan ? "参数试验" : "基于本次结果新建对比" : "运行当前方案"}</h2><button className="icon-button" aria-label="关闭计算设置" disabled={locked} onClick={onClose}><X size={18} /></button></div>
    <div className="run-input-summary" aria-label="本次输入摘要"><strong>{setup.scene.meta?.name || "当前布局"}{setup.savedRevision ? ` · V${setup.savedRevision}` : " · 开始后保存为新版本"}</strong><div><span>L1 · {summary.counts[0]} 人</span><span>L2 · {summary.counts[1]} 人</span><span>共 {summary.total} 人</span><span>观察 {summary.duration} s</span></div>{isComparison && <small>沿用原结果的起点、模型与观察时长。</small>}</div>
    {!isComparison && <p className="property-note"><strong>固定人群疏散</strong> · 只计算初始人员，中途不新增。持续入场请使用实时观察。</p>}
    {setup.extendedFrom != null && <p className="import-warning">观察时间从 {setup.extendedFrom} 秒延长至 {summary.duration} 秒。确认后保存新版本，按原布局和人数从 0 秒重算，保留原记录。</p>}
    {!isComparison && <p className="property-note" data-testid="execution-resource-note">人数和观察时长由你设定，规模越大、时段越长，计算和保存结果通常越耗时。后台按实际耗时、工作内存与结果存储预算保护机器；触发时说明原因，不改人数或时长。</p>}
    {resources && <details className="run-changes"><summary>当前计算资源预算</summary><p>整次任务实际运行最多 {resources.wall_timeout_s} 秒；人员交互工作空间估算最多 {resources.pair_workspace_mib} MiB，单方案分析工作空间估算最多 {resources.analysis_workspace_mib} MiB；结果最多保存 {resources.max_agent_records} 条人员记录、{resources.max_result_frames} 帧。资源预算可由服务配置调整，工作空间估算不等于整个进程内存。</p><p>触发资源保护时保留输入；当前不支持从中断现场续算，也不会把未完成计算当作完整结果。</p></details>}
    {!isComparison && <button className="text-action" type="button" onClick={onProblems}>查看当前输入的问题</button>}
    {limitsProblems.length > 0 && <div className="parameter-error" role="alert" data-testid="execution-limit-issues"><b>开始前需要调整人群设置</b>{limitsProblems.map((p) => <p key={p}>{p}</p>)}<button type="button" className="outlined full" onClick={onPeople}>前往人群页调整</button></div>}
    {changes.length > 0 && <details className="run-changes"><summary>相对打开的方案，主要修改 {changes.length} 项</summary>{changes.map((c, i) => <p key={i}>{c.label}<span>{c.before} → {c.after} {c.unit}</span></p>)}</details>}
    <form noValidate onSubmit={submit}>
      {isComparison && !setup.retry && <div className="comparison-method" role="group" aria-label="改动来源">
        <button className={`outlined ${!versionMode && !combinationMode ? "chosen" : ""}`} aria-pressed={!versionMode && !combinationMode} type="button" disabled={locked} onClick={() => { onSettings({ ...settings, versionMode: false, combinationMode: false }); setInputError(""); }}>调整一个参数</button>
        <button className={`outlined ${versionMode ? "chosen" : ""}`} aria-pressed={versionMode} type="button" disabled={locked} onClick={() => { onSettings({ ...settings, versionMode: true, combinationMode: false, scan: false }); setInputError(""); }}>选择已保存布局</button>
        <button className={`outlined ${combinationMode ? "chosen" : ""}`} aria-pressed={combinationMode} type="button" disabled={locked} onClick={() => { onSettings({ ...settings, versionMode: false, combinationMode: true, scan: false, maxRuns: "6" }); setInputError(""); }}>搜索组合改动</button>
      </div>}
      {versionMode && <div className="saved-comparison-input">
        {revisions.map((revision, index) => <div className="run-target" key={index}>
          <label className="run-field">对比布局{revisions.length > 1 && ` ${index + 1}`}<select aria-label={index === 0 ? "对比布局" : `对比布局 ${index + 1}`} value={revision || ""} disabled={locked || versionLoading}
            onChange={event => { onSettings({ ...settings, candidateRevisions: revisions.map((value, slot) => slot === index ? Number(event.target.value) : value) }); setInputError(""); }}>
            <option value="">{versionLoading ? "正在读取布局版本…" : "请选择布局版本"}</option>
            {versions.filter(version => version.meta.revision !== setup.confirmedRevision
              && (version.meta.revision === revision || !revisions.includes(version.meta.revision)))
              .map(version => <option value={version.meta.revision} key={version.meta.revision}>V{version.meta.revision} · {version.meta.name}</option>)}
          </select></label>
          {revisions.length > 1 && <button type="button" className="icon-button" aria-label={`移除布局 ${index + 1}`} disabled={locked}
            onClick={() => onSettings({ ...settings, candidateRevisions: revisions.filter((_, slot) => slot !== index) })}><X size={14} /></button>}
        </div>)}
        <button className="text-action" type="button" disabled={locked || revisions.length >= 6 || revisions.includes(0)}
          onClick={() => onSettings({ ...settings, candidateRevisions: [...revisions, 0] })}><Plus size={15} />再选一个布局</button>
        {!versionLoading && older != null && <button className="text-action" type="button" disabled={locked} onClick={() => readVersions(older)}>加载更早版本</button>}
        {versionError && <p className="parameter-error" role="alert">{versionError}</p>}
        {!versionLoading && !versionError && !versions.some((version) => version.meta.revision !== setup.confirmedRevision) && <p className="property-note">暂无其他版本。先在建筑页修改布局，再点「保存场景」。</p>}
        <p className="property-note">先保存修改过的建筑版本。对比沿用原方案的人群设置、起点及观察时长。</p>
        {versions.filter(version => revisions.includes(version.meta.revision)).map(selectedVersion => <div className="comparison-changes" key={selectedVersion.meta.revision}>
          <strong>V{selectedVersion.meta.revision} 的改动</strong>
          {sceneChanges(setup.scene, selectedVersion).map((change, index) => <p key={index}>{change.label}<span>{change.before} → {change.after} {change.unit}</span></p>)}
        </div>)}
      </div>}
      {combinationMode && <div className="saved-comparison-input">
        <p>选 2 至 3 个参数。系统在允许范围内组合取值，按计算次数和修改额度筛选后逐个仿真。</p>
        <fieldset className="paired-run-options" disabled={locked}><legend>一起调整的参数</legend>
          {combinationFields.map(item => <label key={item.id}><input type="checkbox" checked={combination.includes(item.id)}
            disabled={combination.length >= 3 && !combination.includes(item.id)} onChange={event => onSettings({ ...settings,
              combination: event.target.checked ? [...combination, item.id] : combination.filter(id => id !== item.id) })} />
            <span>{item.label} · {item.min}–{item.max} {item.unit}</span></label>)}
        </fieldset>
        <div className="run-settings-grid">
          <label className="run-field">候选最多执行数量<input type="number" min={1} max={6} step={1} value={maxRuns} disabled={locked} onChange={e => setMaxRuns(e.target.value)} /></label>
          {combinedBudgets.map(([key, label, unit]) => <label className="run-field" key={key}>{label}<div><input type="number" min={0} step="any" value={limits[key]}
            disabled={locked} onChange={event => onSettings({ ...settings, limits: { ...limits, [key]: event.target.value } })} /><span>{unit}</span></div></label>)}
        </div>
      </div>}
      {isComparison && !versionMode && !combinationMode && <>
        {setup.focus && <p className="run-parameter-range">{setup.focus.label} · {Number(setup.focus.start_time_s).toFixed(2)} s · 附近构件优先显示</p>}
        <label className="run-field">选择构件<select aria-label="选择构件" value={objectId} disabled={locked} onChange={(e) => {
          const id = e.target.value;
          const fields = available.filter((p) => p.objectId === id);
          onSettings({ ...settings, objectId: id, selected: fields[0]?.id || "", targets: [""] });
          setInputError("");
        }}><option value="">请选择构件</option>{objects.map((o) => <option key={o.id} value={o.id}>{o.floor < 2 ? `L${o.floor + 1} · ` : ""}{o.name} · {o.source.id || "楼梯"}</option>)}</select></label>
        {objectId && !parameters.length && <div className="parameter-error"><p>原方案中此构件没有允许调整的参数。可以选择其他构件，或查看此构件的设置。</p><button className="outlined full" type="button" disabled={locked} onClick={() => onObject(objectId)}>查看构件设置</button></div>}
        {parameter && <>
          <label className="run-field">调整参数<select aria-label="本次比较参数" value={selected} disabled={locked} onChange={(e) => { onSettings({ ...settings, selected: e.target.value, targets: [""] }); setInputError(""); }}>{parameters.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
          <p className="run-parameter-range">{parameter.manual ? "原开口宽度" : "原值"} {parameter.value} {parameter.unit}{!parameter.manual && ` · 允许范围 ${parameter.min}～${parameter.max} ${parameter.unit}`}</p>
          {scan ? <>
            <div className="run-settings-grid"><label className="run-field">候选最多执行数量<div><input type="number" min={1} max={6} step={1} value={maxRuns} disabled={locked} onChange={(e) => setMaxRuns(e.target.value)} /><span>个</span></div></label>{budgetInput}</div>
            <p className="property-note">{budgetNote}</p>
          </> : <>
            <div className="run-target-heading">
              <h3>目标值</h3>
              <button className="run-add-target" type="button" disabled={locked || targets.length >= 6} onClick={() => {
                onSettings({ ...settings, targets: [...targets, ""] });
                setInputError("");
              }}><Plus size={16} aria-hidden="true" />添加目标值</button>
            </div>
            {targets.map((target: string, index: number) => {
              const label = targets.length === 1 ? "目标值" : `目标值 ${index + 1}`;
              return <div className="run-target" key={index}>
                <label className="run-field">{targets.length > 1 && label}<div><input aria-label={label} type="number" min={parameter.min} max={parameter.max} step="any" value={target} disabled={locked} onChange={(e) => {
                  onSettings({ ...settings, targets: targets.map((value: string, i: number) => i === index ? e.target.value : value) });
                  setInputError("");
                }} /><span>{parameter.unit}</span></div></label>
                {targets.length > 1 && <button type="button" className="icon-button" aria-label={`移除${label}`} disabled={locked} onClick={() => {
                  onSettings({ ...settings, targets: targets.filter((_: string, i: number) => i !== index) });
                  setInputError("");
                }}><X size={14} /></button>}
              </div>;
            })}
            {targets.length >= 6 && <p className="property-note">已添加 6 个目标值。移除一项后可添加其他值。</p>}
            {parameter.manual && <p className="property-note">沿原开口起点调整宽度。提交后检查墙角、其他开口及通路。</p>}
            <details className="run-changes"><summary>{budgetLabel} {limits[budgetKey]} {budgetUnit}</summary>{budgetInput}<p>{budgetNote}</p></details>
          </>}
        </>}
        {!parameter?.manual && <button className="text-action" type="button" disabled={locked} onClick={() => {
          const fields = runParameters(setup.scene, { manualExit: scan }).filter((p) => p.objectId === objectId);
          onSettings({ ...settings, scan: !scan, selected: fields.some((p) => p.id === selected) ? selected : fields[0]?.id || "" });
          setInputError("");
        }}>{scan ? "返回单项对比" : "参数试验 · 自动生成多个取值"}</button>}
      </>}
      {(inputError || error) && <div className="parameter-error" role="alert">{inputError || error}<button type="button" className="outlined full" onClick={onProblems}>查看问题清单与修改位置</button></div>}
      {uncertain && <button type="button" className="outlined full" onClick={onHistory}>先查看计算记录</button>}
      {phase && <p className="run-starting" role="status"><LoaderCircle size={14} className="spin" />{phase}</p>}
      <div className="run-setup-actions"><button className="outlined" type="button" disabled={locked} onClick={onClose}>返回调整<ChevronRight size={13} /></button><button className="run-button" type="submit" disabled={locked || (isComparison && (versionMode ? revisions.includes(0) : combinationMode ? combined.length < 2 : !parameter)) || limitsProblems.length > 0}><Play size={14} />{isComparison ? "开始方案对比" : "检查并开始计算"}</button></div>
      {!isComparison && <p className="property-note">开始后检查几何、人群和楼层通路。校验失败时保留当前布局；计算开始后可刷新重新连接。</p>}
    </form>
  </section></div>;
}
