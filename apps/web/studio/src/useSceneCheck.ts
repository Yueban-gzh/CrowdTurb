import { useEffect, useRef, useState } from "react";
import { api } from "./data";

export default function useSceneCheck(scene: any, enabled: boolean, paused: boolean, scope = "") {
  const [result, setResult] = useState<any>({ scene: null, state: "idle", message: "尚未检查当前布局" });
  const sequence = useRef(0), controller = useRef<AbortController | null>(null);
  const [lastPassed, setLastPassed] = useState<any>(null);
  async function checkNow() {
    if (!scene) return null;
    controller.current?.abort(); controller.current = new AbortController();
    const id = ++sequence.current, signal = controller.current.signal;
    setResult({ scene, state: "pending", message: "正在检查当前布局…" });
    try {
      const data = await api("/api/workbench/scene/validate", { scene }, signal);
      if (id === sequence.current) { setResult({ scene, state: "valid", message: "当前布局检查通过；初始起点检查通过", problems: data.problems || [], population: data.initial_population, time: Date.now() }); setLastPassed({ scope, scene }); }
      return data.scene;
    } catch (error: any) {
      if (!signal.aborted && id === sequence.current) setResult({ scene, state: error.code !== "resource_budget_exceeded" && (error.status === 422 || error.status === 400) ? "invalid" : "unavailable", errorCode: error.code, message: error.message, time: Date.now() });
      return null;
    }
  }
  useEffect(() => {
    if (!enabled || paused || !scene) return;
    const timer = setTimeout(checkNow, 700);
    return () => { clearTimeout(timer); sequence.current++; controller.current?.abort(); };
  }, [scene, enabled, paused, scope]);
  useEffect(() => () => controller.current?.abort(), []);
  return { check: result.scene === scene ? result : { state: enabled && !paused ? "pending" : "idle", message: enabled && !paused ? "等待检查当前布局" : "当前修改尚未检查" }, checkNow, lastPassedScene: lastPassed?.scope === scope ? lastPassed.scene : null };
}
