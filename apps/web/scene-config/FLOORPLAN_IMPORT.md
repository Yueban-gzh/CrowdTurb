# A 模块：平面图导入、场景编辑与识别草稿交接（v0.3）

状态：A-local v0.3 工作流已实现，待 A/E 联合评审；不改变共享场景契约，也不改变 C/D 的计算输入语义。
适用编辑器：`apps/web/scene-config/editor/editor.html`。场景格式仍为 A-local `0.3`，图片与标定信息保存在 `meta.floorplan`，不参与栅格化或仿真哈希。

## 1. 首版图片输入要求

### 1.1 支持范围

只接受**一张清晰、正俯视、单层建筑平面图**，包括消防疏散图、展馆布置图和简单建筑平面图。

| 项目 | A 的首版要求 |
| --- | --- |
| 文件格式 | PNG 或 JPG/JPEG；不接受 WebP、GIF、HEIC、PDF、CAD/BIM 文件 |
| 文件大小 | 不超过 8 MiB |
| 图像尺寸 | 长边至少 1200 px、短边至少 600 px；长边不超过 6000 px |
| 视角 | 正俯视或接近正俯视，无透视畸变、广角畸变和明显倾斜 |
| 楼层 | 仅单层；多楼层拼图、上下叠层图留到后续版本 |
| 边界 | 建筑外边界完整可见，四角尽量完整，不能被裁掉 |
| 比例 | 图中至少有一段已知真实长度，且两个端点可明确点击；建议使用尺寸线、比例尺或门宽 |
| 清晰度 | 墙线、门、开口和障碍边界可辨认；无大面积阴影、反光、模糊或涂改 |
| 标注 | 允许尺寸文字和图例，但不能遮挡需要识别的墙线或开口 |
| 背景 | 允许纯色背景和少量图例；深底浅线或浅底深线均可，由编辑器调整透明度叠加 |

### 1.2 不支持的情况

- 现场照片、视频帧、手绘草图、卫星图或带明显透视的图片。
- 多楼层图、楼层拼接图、局部放大图与主图混排。
- 无法确认真实长度的图片；没有比例尺时只能得到任意单位，不能生成米制场景。
- 外边界缺失、墙体断裂到无法判断连通、开口被遮挡的图片。
- 复杂 CAD/BIM、IFC、DWG、PDF 矢量文件；本版只做图片导入，CAD/BIM 留到后续。
- 超过尺寸或文件大小限制的图片；请先在外部工具压缩或裁剪。

A 只定义输入门槛，不承诺自动识别准确率。E 的识别结果必须标记置信度和待确认项，A 页面提供原图叠加校正。

## 2. 页面操作顺序

1. 点击“导入平面图”，选择受支持的 PNG/JPG。
2. 使用“标定比例尺”模式，在图上点击两个已知长度的端点，并填写真实距离（米）。
3. 如建筑在图中旋转，填写旋转角度或使用 90° 快捷按钮；A 会保持图片像素与米制坐标的仿射对应。
4. 使用“设为场地原点”模式点击场地左下角；A 自动把裁剪区域平移到非负米制坐标。
5. 使用“裁剪”模式拖出保留区域，或“重置裁剪”保留整张图。
6. 加载 E 输出的识别草稿 JSON；A 将墙体、边界开口、固定障碍和设施转换为带稳定 ID 的场景对象。
7. 在原图叠加中创建、选择、拖动、编辑或删除墙体、固定障碍、设施、出口和通道，补齐人群区与优化权限。
8. 校验并保存场景 JSON；重新打开时恢复图片、标定、裁剪、旋转和对象对应关系。重新加载草稿会替换墙体、出口、障碍、设施和人群区，但保留已有通道和仍有效的优化变量。

编辑器中的缩放和平移只改变视图，不改变标定；裁剪和旋转会更新场地尺寸，但不会破坏图片坐标到场景坐标的映射。

## 3. 标定数据

图片信息保存在 `meta.floorplan`，结构如下。`data_url` 使单个场景 JSON 在重新打开时仍能恢复原图预览。原始文件尺寸和格式始终保留；当内嵌图片过大时，A 会生成不超过约 900 KiB 的缩放预览，但所有标定、裁剪和识别草稿坐标仍使用原图像素坐标。

```json
{
  "format": "crowdturb.floorplan-image.v1",
  "file_name": "floorplan.png",
  "media_type": "image/png",
  "size_bytes": 2400000,
  "width_px": 1600,
  "height_px": 1000,
  "data_url": "data:image/webp;base64,...",
  "storage_width_px": 1600,
  "storage_height_px": 1000,
  "storage_media_type": "image/webp",
  "storage_bytes": 820000,
  "calibration": {
    "point_a_px": [220, 820],
    "point_b_px": [620, 820],
    "real_distance_m": 10.0,
    "pixels_per_meter": 40.0,
    "origin_px": [220, 820],
    "rotation_deg": 0.0,
    "width_px": 1600,
    "height_px": 1000
  },
  "crop_px": [0, 0, 1600, 1000],
  "object_map": [
    {
      "draft_id": "W1",
      "scene_type": "wall",
      "scene_ref": {"kind": "wall", "ids": ["W1-1"]},
      "source_region_px": [100, 160, 140, 840],
      "confidence": 0.96,
      "needs_review": false
    }
  ],
  "imported_at": "2026-11-30T00:00:00.000Z"
}
```

`storage_*` 只描述内嵌预览，不改变 `width_px` / `height_px` 的原图坐标系。这样可在 E 当前 2 MiB JSON 请求体限制内保存常见场景，同时避免把 8 MiB 原图直接 Base64 写入场景。预览缩放不会改变比例尺、裁剪、出口或设施坐标。

坐标约定：

- 图片坐标 `[u, v]` 为原图像素坐标，原点在左上角，`u` 向右，`v` 向下。
- 场景坐标为米，原点在场地左下角，`x` 向右，`y` 向上。
- `rotation_deg` 表示场景 `+x` 轴相对图片 `+u` 轴的顺时针角度。
- 两点距离只用于确定 `pixels_per_meter`，不要求比例尺方向与建筑轴线平行。
- 裁剪矩形使用原图像素坐标；视图缩放和平移不写入标定。

转换公式：

```text
dx = u - origin_u
dy = v - origin_v
x = (cosθ · dx + sinθ · dy) / pixels_per_meter
y = (sinθ · dx - cosθ · dy) / pixels_per_meter
```

## 4. E → A 图像解析草稿

草稿格式为 `crowdturb.floorplan-draft.v1`，所有几何坐标必须使用**原图像素坐标**，不要提前转成米。Schema 见 `schema/floorplan_draft.schema.json`，样例见 `scenes/floorplan_draft_example.json`。

```json
{
  "format": "crowdturb.floorplan-draft.v1",
  "source": {
    "image_name": "floorplan.png",
    "image_width_px": 1600,
    "image_height_px": 1000,
    "image_sha256": "可选，原图 SHA-256"
  },
  "objects": [
    {
      "id": "W1",
      "type": "wall",
      "name": "西侧外墙",
      "points": [[120, 180], [120, 820]],
      "source_region": [100, 160, 140, 840],
      "confidence": 0.96,
      "needs_review": false
    }
  ],
  "notes": ["E 的识别说明；不得把 Mock 标成真实识别结果"]
}
```

### 4.1 对象类型

| `type` | 必填几何 | A 的转换 |
| --- | --- | --- |
| `boundary` | `polygon` | 确定场地范围；A 自动平移到非负坐标 |
| `wall` | `points`（折线） | 拆成带稳定 ID 的 `geometry.walls` 墙段对象 |
| `opening` | `points`（两端点） | 仅边界开口转为 `exits`；内部门洞要求 E 已从墙线中留空 |
| `obstacle` | `polygon` | 转为带稳定 ID 的轴对齐固定障碍矩形；非轴对齐轮廓用包围盒并标记近似 |
| `facility` | `polygon` | 转为可旋转矩形设施；默认不可移动，页面授予权限 |
| `zone` | `polygon` | 可选人群区，必须提供 `count`，`profile` 默认 `standing` |

每个对象都必须有稳定 `id`、`source_region`、`confidence` 和 `needs_review`。A 在 `meta.floorplan.object_map` 中保留草稿 ID、场景对象引用、原图区域和近似说明，供叠加校正与追溯。墙体对象使用 `{id,name,a,b}`，旧场景的四数数组 `[x1,y1,x2,y2]` 仍可加载，并在编辑器保存时规范化为稳定 ID 对象；固定障碍也使用稳定 ID，旧场景缺失 ID 时由编辑器补齐。

### 4.2 E 的输出约束

- 墙体按实际墙线输出，门洞位置不要重复画成墙。
- 只有位于场地外边界上的开口才标记为 `opening_type: "exit"`。
- 不确定的对象设置 `needs_review: true`，不要用猜测值伪装成高置信度结果。
- 不得输出多楼层、照片还原或 CAD/BIM 解析结果冒充本版图片识别。
- 草稿来源、模型版本和识别时间应写入 `notes` 或由 E 的任务记录保存。

### 4.3 页面校正、对象映射与重载

- 墙体和固定障碍使用稳定 ID；编辑器可创建、选择、拖动、精修坐标和删除它们。拖拽只改变场景几何，不改变图片标定。
- 手动新建的对象会写入 `object_map`，标记 `manual: true`；编辑已有对象会写入 `status: "modified"`、`needs_review: true` 和 `modified_at`。
- 删除已映射对象不会删除历史记录，而是标记 `missing: true` 和 `status: "missing"`，便于追溯原图识别结果。
- 未转换的内部门洞、过小对象等保留在 `object_map` 中并标记 `unconverted: true`，不会静默丢失。
- 重新加载草稿会替换墙体、出口、障碍、设施和人群区；已有通道和仍有效的优化变量保留，失效变量会被清理。
- Python 同时接受旧墙体数组和 v0.3 墙体对象，两种格式产生相同栅格结果；重复墙体 ID、重复障碍 ID 和非法墙段会被拒绝。

## 5. A 的接收与校正边界

A 负责：图片显示、标定、坐标转换、草稿转场景对象、稳定 ID 对应、叠加校正、通道与优化权限、场景校验和保存。
E 负责：图片上传服务、识别任务、草稿生产、持久化和任务编排。
B 负责：在需要时展示确认后的场景和原图叠加，不重算 A 的几何。
C/D 负责：消费确认后的场景/掩码并完成仿真、候选搜索和比较。

本版不实现自动识别算法，也不把识别草稿直接当作已验收场景；必须经过页面校正和 A 的几何校验。
