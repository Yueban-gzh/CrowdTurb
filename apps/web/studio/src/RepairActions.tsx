import { useState } from "react";
import { fitKnownLimits, restoreObjectProposal } from "./constraints.mjs";

const value = (v) => Array.isArray(v) ? v.some(Array.isArray) ? "区域顶点" : v.join(", ") : String(v);
export default function RepairActions({ scene, reference, ids, onRepair, disabled = false }: any) {
  const [feedback, setFeedback] = useState("");
  const options = [...new Set(ids as string[])].flatMap((id) => {
    try { return [fitKnownLimits(scene, id), restoreObjectProposal(scene, reference, id)].filter(Boolean); } catch { return []; }
  });
  if (!options.length) return null;
  return <section className="repair-actions" aria-label="可用修正"><p>可直接尝试以下修正，先完整检查，通过才写入草稿；应用后可撤销。</p>{options.map((proposal: any, i) => <div key={`${proposal.id}:${i}`}><b>{proposal.title}</b><ul>{proposal.changes.map((change, j) => <li key={j}>{change.label}：{value(change.before)} → {value(change.after)} {change.unit}</li>)}</ul><button className="outlined" disabled={disabled} onClick={async () => { setFeedback("正在完整检查建议布局…"); setFeedback(await onRepair(proposal)); }}>{proposal.title === "按已知范围修正" ? "按此范围修正并检查" : "恢复此构件并检查"}</button></div>)}{feedback && <p role="status">{feedback}</p>}</section>;
}
