export function installFloorplans(form, showEditor) {
  const {floor, choose, image, upload, editOriginal, saveDraft, draft, editDraft, parse, loadParsed} = form.elements;
  const status = form.querySelector("[role=status]");
  const parseStatus = form.querySelector("[data-parse-status]");
  const original = form.querySelector("a");
  const endpoint = "/api/workbench/floorplans";
  const saved = new Map();
  let uploading = false;
  let parseTimer;
  let parseRequest = 0;
  let parsedDraft = null;

  async function readJson(url, options) {
    const response = await fetch(url, options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message || `HTTP ${response.status}`);
    return data;
  }

  function showSaved() {
    const current = saved.get(Number(floor.value));
    original.hidden = !current;
    editOriginal.disabled = saveDraft.disabled = editDraft.disabled = !current;
    if (current) original.href = current.original_url;
    status.textContent = current ? `已保存 ${current.file_name} · ${current.width_px} × ${current.height_px} px` : "";
    checkParse(current);
  }

  async function withSelectedImage(action) {
    const current = saved.get(Number(floor.value));
    if (!current || uploading) return;
    uploading = true;
    for (const field of [floor, choose, upload, editOriginal, saveDraft, editDraft]) field.disabled = true;
    try {
      status.textContent = await action(current);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      uploading = floor.disabled = choose.disabled = false;
      upload.disabled = !image.files.length;
      editOriginal.disabled = saveDraft.disabled = editDraft.disabled = false;
    }
  }

  function draftUrl(current) {
    return `${endpoint}/${current.image_id}/draft`;
  }

  async function checkParse(current, start = false) {
    clearTimeout(parseTimer);
    const request = ++parseRequest;
    parsedDraft = null;
    parse.disabled = loadParsed.disabled = true;
    parseStatus.textContent = start ? "正在提交识别任务…" : "";
    if (!current) return;
    try {
      const {job} = await readJson(`${endpoint}/${current.image_id}/parse`, start ? {
        method: "POST", headers: {"Content-Type": "application/json"}, body: "{}",
      } : undefined);
      if (request !== parseRequest) return;
      if (job?.status === "queued" || job?.status === "running") {
        parseStatus.textContent = job.status === "queued" ? "墙线识别排队中…" : "正在识别墙线…";
        parseTimer = setTimeout(() => checkParse(current), 700);
        return;
      }
      parsedDraft = job?.draft ?? null;
      loadParsed.disabled = !parsedDraft;
      if (parsedDraft) parseStatus.textContent = `检测到 ${parsedDraft.objects.length} 条待确认线段`;
      if (job?.status === "failed") parseStatus.textContent = job.error;
    } catch (error) {
      if (request === parseRequest) parseStatus.textContent = error.message;
    }
    if (request === parseRequest) parse.disabled = false;
  }

  parse.addEventListener("click", () => checkParse(saved.get(Number(floor.value)), true));
  loadParsed.addEventListener("click", () => withSelectedImage(current => {
    if (!parsedDraft) throw new Error("识别结果尚未就绪。");
    sendFile(current, "draftIn", new File([JSON.stringify(parsedDraft)], "recognized-walls.json", {type: "application/json"}));
    return "已送入楼层编辑器，请校正墙线并补录出口。";
  }));

  function sendFile(current, inputId, file) {
    const frame = showEditor(String(current.floor_index));
    const input = frame.contentDocument?.getElementById(inputId);
    if (!input) throw new Error("当前工作台尚未加载支持导图的 A 编辑器。");
    if (inputId === "draftIn") {
      const plan = frame.contentWindow.floorplanMeta?.();
      if (!plan?.calibration) throw new Error("请先将对应原图送入编辑器并完成比例尺标定。");
      if (plan.file_name !== current.file_name || plan.width_px !== current.width_px || plan.height_px !== current.height_px) {
        throw new Error("编辑器中的图片与所选草稿的原图不一致。");
      }
    }
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", {bubbles: true}));
  }

  editOriginal.addEventListener("click", () => withSelectedImage(async current => {
    const response = await fetch(current.original_url);
    if (!response.ok) throw new Error("无法读取保存的原图。");
    sendFile(current, "imageIn", new File([await response.blob()], current.file_name, {type: current.media_type}));
    return "原图已交给楼层编辑器，请在编辑器中标定比例尺。";
  }));

  saveDraft.addEventListener("click", () => draft.click());
  draft.addEventListener("change", () => {
    const file = draft.files[0];
    draft.value = "";
    if (!file) return;
    withSelectedImage(async current => {
      if (file.size > 2 * 1024 * 1024) throw new Error("草稿须不超过 2 MiB。");
      await readJson(draftUrl(current), {
        method: "POST", headers: {"Content-Type": "application/json"}, body: file,
      });
      return "外部草稿已保存。完成比例尺标定后，可以加载到编辑器。";
    });
  });

  editDraft.addEventListener("click", () => withSelectedImage(async current => {
    const {draft: document} = await readJson(draftUrl(current));
    sendFile(current, "draftIn", new File([JSON.stringify(document)], "floorplan-draft.json", {type: "application/json"}));
    return "草稿已交给楼层编辑器，请检查编辑器的转换结果。";
  }));

  choose.addEventListener("click", () => image.click());
  image.addEventListener("change", () => {
    upload.disabled = !image.files.length;
    status.textContent = image.files[0]?.name ?? "";
  });
  floor.addEventListener("change", () => {
    image.value = "";
    upload.disabled = true;
    showSaved();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const file = image.files[0];
    if (!file || uploading) return;
    uploading = true;
    floor.disabled = choose.disabled = upload.disabled = true;
    editOriginal.disabled = saveDraft.disabled = editDraft.disabled = true;
    status.textContent = "正在保存原图…";
    try {
      const query = new URLSearchParams({floor: floor.value, filename: file.name});
      const response = await fetch(`${endpoint}?${query}`, {method: "POST", body: file});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error.message);
      saved.set(result.image.floor_index, result.image);
      image.value = "";
      showSaved();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      uploading = floor.disabled = choose.disabled = false;
      upload.disabled = !image.files.length;
      editOriginal.disabled = saveDraft.disabled = editDraft.disabled = !saved.has(Number(floor.value));
    }
  });

  fetch(endpoint).then(async response => {
    if (!response.ok) throw new Error("无法读取已保存的平面图。");
    const {images} = await response.json();
    for (const record of images) {
      if (!saved.has(record.floor_index)) saved.set(record.floor_index, record);
    }
    if (!uploading && !image.files.length) showSaved();
  }).catch(error => {
    if (!uploading && !image.files.length) status.textContent = error.message;
  });
}
