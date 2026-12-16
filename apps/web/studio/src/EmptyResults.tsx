import { BarChart3, Clock3, GitCompareArrows, Play, Radio } from "lucide-react";

type Props = {
  mode: "playback" | "analysis" | "compare";
  onRun: () => void;
  onLive: () => void;
  onEdit: () => void;
};

/**
 * Explicit gate for result workspaces before any fixed-population evaluation
 * exists. Viewers should never have to guess why a result tab is empty.
 */
export default function EmptyResults({ mode, onRun, onLive, onEdit }: Props) {
  const compare = mode === "compare";
  const analysis = mode === "analysis";
  const Icon = compare ? GitCompareArrows : analysis ? BarChart3 : Clock3;
  return (
    <section className="empty-results" aria-label={compare ? "方案对比空状态" : "结果空状态"}>
      <div className="empty-results-card">
        <span className="empty-results-icon"><Icon size={24} /></span>
        <p className="empty-results-kicker">{compare ? "方案对比" : analysis ? "结果 · 分析" : "结果 · 回放"}</p>
        <h2>{compare ? "还没有可以对比的方案" : "还没有固定人群的计算结果"}</h2>
        <p className="empty-results-copy">
          {compare
            ? "先完成一次固定人群评估，再基于原方案生成修改方案，并在相同人数和观察时间下比较。"
            : "实时观察展示连续入场，不保存完整轨迹。固定人群在一段时间内的疏散表现（回放与拥堵分析）需要先运行一次评估。"}
        </p>
        <div className="empty-results-actions">
          <button type="button" className="empty-primary" onClick={onRun}>
            <Play size={14} fill="currentColor" /> 运行当前布局
          </button>
          {compare
            ? <button type="button" className="outlined" onClick={onEdit}>返回布局修改</button>
            : <button type="button" className="outlined" onClick={onLive}><Radio size={14} /> 返回实时观察</button>}
        </div>
        <p className="empty-results-hint">
          {compare
            ? "计算完成后，结果页会保留真实回放与指标，并可继续生成对比方案。"
            : "运行入口在「布局 → 人群与运行」，也可以用这里的按钮直接打开本次计算设置。"}
        </p>
      </div>
    </section>
  );
}
