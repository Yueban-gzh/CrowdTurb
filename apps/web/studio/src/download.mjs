export function downloadBlob(name, blob) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  try {
    link.href = url;
    link.download = name;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function archiveRunId(run, dirty) {
  if (dirty || run?.status !== "succeeded" || run.source !== "stddn") return null;
  return run.run_id || null;
}

export async function fetchRunArchive(runId, signal) {
  const response = await fetch(`/api/workbench/runs/${encodeURIComponent(runId)}/archive`, { signal });
  const type = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (!response.ok) {
    const data = type === "application/json" ? await response.json().catch(() => null) : null;
    throw new Error(data?.error?.message || `归档请求失败 (${response.status})，请稍后重试。`);
  }
  const filename = `crowdturb-${runId}.zip`;
  const attachment = response.headers.get("Content-Disposition")?.match(/filename="?([^";]+)"?/i);
  if (type !== "application/zip" || (attachment && attachment[1] !== filename)) {
    await response.body?.cancel();
    throw new Error("服务未返回本次运行的 ZIP 归档，请核对服务版本。");
  }
  const blob = await response.blob();
  if (!blob.size) throw new Error("运行归档为空，请重试。");
  return { filename, blob };
}
