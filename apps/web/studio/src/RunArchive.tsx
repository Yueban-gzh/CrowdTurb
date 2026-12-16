import { useEffect, useId, useRef, useState } from "react";
import { FileArchive, LoaderCircle } from "lucide-react";
import { downloadBlob, fetchRunArchive } from "./download.mjs";

export default function RunArchive({ runId, disabled }: { runId: string; disabled: boolean }) {
  const description = useId();
  const pending = useRef<AbortController | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "started">("idle");
  const [error, setError] = useState("");
  const loading = state === "loading";
  useEffect(() => () => pending.current?.abort(), []);

  async function exportArchive() {
    if (pending.current || disabled) return;
    const controller = new AbortController();
    pending.current = controller;
    setState("loading");
    setError("");
    try {
      const { filename, blob } = await fetchRunArchive(runId, controller.signal);
      if (controller.signal.aborted) return;
      downloadBlob(filename, blob);
      setState("started");
    } catch (e) {
      if (controller.signal.aborted) return;
      setState("idle");
      setError(e instanceof TypeError ? "下载中断，请检查本地服务后重试。" : e.message);
    } finally {
      pending.current = null;
    }
  }

  return <div className="run-archive archive-action">
    <div id={description}>
      <strong>当前计算 · {runId}</strong>
      <p>ZIP 包含本次场景、各已计算方案的完整轨迹与离场事件、分析和复现信息。如有对比结果，也会一并导出。</p>
    </div>
    <button type="button" className="outlined" onClick={exportArchive} disabled={disabled || loading}
      aria-busy={loading} aria-describedby={description}>
      {loading ? <LoaderCircle size={16} className="spin" aria-hidden /> : <FileArchive size={16} aria-hidden />}
      {loading ? "正在导出…" : "导出运行归档"}
    </button>
    {error && <p className="parameter-error" role="alert">{error}</p>}
    <p role="status">{loading ? "正在准备归档，请保持窗口打开。" : state === "started" ? "已发起下载，请查看浏览器下载列表。" : ""}</p>
  </div>;
}
