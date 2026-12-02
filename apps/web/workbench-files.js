"use strict";

export function installSceneFiles({readScene, applyScene, validate, resetScene, setBusy, status, ready, confirmReplace}) {
  const file = document.getElementById("scene-file");
  const notice = document.getElementById("scene-file-status");
  async function action(work) {
    setBusy(true);
    try { await ready(); await work(); }
    catch (error) {
      notice.textContent = error.message;
      status("场景操作失败", error.message, "error");
    } finally { setBusy(false); file.value = ""; }
  }
  document.getElementById("scene-import").addEventListener("click", () => file.click());
  file.addEventListener("change", () => {
    const chosen = file.files[0];
    if (!chosen) return;
    action(async () => {
      if (chosen.size > 2 * 1024 * 1024) throw new Error("场景文件超过 2 MiB。");
      const scene = JSON.parse(await chosen.text());
      const result = await validate(scene);
      if (!confirmReplace()) return;
      applyScene(result.scene);
      notice.textContent = `已导入 ${chosen.name}`;
      status("场景已导入", "两层、楼梯、人群与参数已恢复；尚未重新评估。");
    });
  });
  document.getElementById("scene-export").addEventListener("click", () => action(async () => {
    const result = await validate(await readScene());
    const blob = new Blob([JSON.stringify(result.scene, null, 2)], {type: "application/json"});
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "crowdturb-building.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notice.textContent = "已导出完整双层场景";
  }));
  document.getElementById("scene-reset").addEventListener("click", () => {
    if (confirm("恢复默认双层示例？当前未保存的编辑将被替换。")) {
      action(async () => { applyScene(await resetScene()); notice.textContent = "已恢复示例"; });
    }
  });
}
