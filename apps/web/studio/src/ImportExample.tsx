import { useState } from "react";
import archiveFirst from "./assets/floorplans/archive-first.jpg?url";
import archiveSecond from "./assets/floorplans/archive-second.jpg?url";
import cadExport from "./assets/floorplans/cad-export.png?url";
import digitalPlan from "./assets/floorplans/digital-plan.jpg?url";
import evacuation from "./assets/floorplans/evacuation.jpg?url";
import venueGuide from "./assets/floorplans/venue-guide.jpg?url";
import postedPlan from "./assets/floorplans/posted-plan.jpg?url";
import handDrawn from "./assets/floorplans/hand-drawn.jpg?url";

export type FloorplanExample = {
  title: string;
  url: string;
  filename: string;
  pageId: number;
  credit: string;
  license: "公有领域" | "CC0" | "CC BY-SA 3.0";
  note: string;
  scale?: string;
  changes: string;
};

const groups: { label: string; examples: FloorplanExample[] }[] = [
  { label: "扫描蓝图", examples: [
    {
      title: "McCabe College 一层测绘图", url: archiveFirst, filename: "McCabe-一层.jpg",
      pageId: 33653891, credit: "John Pettit / HABS", license: "公有领域", changes: "裁切、缩放、转 JPG",
      note: "门洞、楼梯和比例尺清楚可读。这里有同一栋建筑的两层图，可以配对练习。",
      scale: "点下方 METERS 比例尺的 0 和 3，填写 3 米。",
    },
    {
      title: "McCabe College 二层测绘图", url: archiveSecond, filename: "McCabe-二层.jpg",
      pageId: 33583907, credit: "Susan Tillack、John Pettit / HABS", license: "公有领域", changes: "裁切、缩放、转 JPG",
      note: "先分别给两层标定，再在两张图上选同一个楼梯角点对齐。",
      scale: "点下方 METERS 比例尺的 0 和 3，填写 3 米。",
    },
  ] },
  { label: "CAD / PDF 导出图", examples: [{
    title: "Virginia’s Farmhouse 一层设计图", url: cadExport, filename: "Farmhouse-一层.png",
    pageId: 38548966, credit: "Jay Osborne（Amatect）", license: "CC BY-SA 3.0", changes: "从 PDF 裁出一层平面并转 PNG",
    note: "从公开设计图套取出一层。自己的 CAD 或 PDF 可先导出单层为 PNG。",
    scale: "点上方 32 英尺尺寸线的两端，填写 9.7536 米。",
  }] },
  { label: "电子平面简图", examples: [{
    title: "Kamala Narayana 建筑平面", url: digitalPlan, filename: "Kamala-Narayana-平面.jpg",
    pageId: 129456429, credit: "Ms Sarah Welch", license: "CC0", changes: "缩放、重新编码",
    note: "线条简洁的电子图也可以。先核对墙、柱、入口和可走通道。",
  }] },
  { label: "消防疏散图", examples: [{
    title: "Building 910 一层疏散路线图", url: evacuation, filename: "Building-910-一层疏散图.jpg",
    pageId: 125263598, credit: "美国海岸警卫队 / 美国国家档案馆", license: "公有领域", changes: "裁切、缩放、转 JPG",
    note: "图片可以保留疏散箭头、灭火器符号和文字。画墙与出口时以实际几何为准。",
  }] },
  { label: "场馆导览 / 布置图", examples: [{
    title: "美国自然历史博物馆一层导览（1945）", url: venueGuide, filename: "自然历史博物馆-一层导览.jpg",
    pageId: 43554347, credit: "American Museum of Natural History / Internet Archive Book Images", license: "公有领域", changes: "缩放、重新编码",
    note: "导览和展位图可参考空间布局。图上简化的通道或墙需要看原始图纸核对。",
  }] },
  { label: "纸图正拍照", examples: [{
    title: "新界乡议局大楼一层疏散图实拍", url: postedPlan, filename: "纸图实拍-一层.jpg",
    pageId: 21698526, credit: "Langsmu260", license: "CC BY-SA 3.0", changes: "裁切、缩放、重新编码",
    note: "镜头尽量正对纸面，检查线条是否清晰、边缘是否变形。",
  }] },
  { label: "手绘平面草图", examples: [{
    title: "Richard Upjohn 手绘平面草图（约 1839 年）", url: handDrawn, filename: "Upjohn-手绘平面草图.jpg",
    pageId: 34399721, credit: "Richard Upjohn / Avery Library / HABS", license: "公有领域", changes: "从档案照片裁出平面部分，旋正并转 JPG",
    note: "用自己的草图建模时，请补齐边界和门洞，并用多处测量核对草图比例。",
  }] },
];

export async function exampleFile(example: FloorplanExample) {
  const response = await fetch(example.url);
  if (!response.ok) throw new Error("示例图暂时无法加载，请重试。");
  const blob = await response.blob();
  const type = example.filename.endsWith(".png") ? "image/png" : "image/jpeg";
  return new File([blob], example.filename, { type });
}

export default function ImportExample({ busy, onUse }: { busy: boolean; onUse: (example: FloorplanExample) => void }) {
  const [selected, setSelected] = useState(0);
  const [sheet, setSheet] = useState(0);
  const group = groups[selected];
  const example = group.examples[sheet];
  const source = "https://commons.wikimedia.org/wiki/Special:Redirect/page/" + example.pageId;

  return <aside className="import-example" aria-label="平面图选图示例">
    <div className="import-example-heading"><h3>真实图纸示例</h3><p>选择和你的图纸最接近的一类。</p></div>
    <div className="import-sample-picker" role="group" aria-label="示例图纸类型">
      {groups.map(({ label }, i) => <button key={label} disabled={busy} aria-pressed={selected === i} onClick={() => { setSelected(i); setSheet(0); }}>{label}</button>)}
    </div>
    {group.examples.length > 1 && <div className="import-sample-picker" role="group" aria-label="示例楼层">
      {group.examples.map(({ pageId }, i) => <button key={pageId} disabled={busy} aria-pressed={sheet === i} onClick={() => setSheet(i)}>{i === 0 ? "一层图" : "二层图"}</button>)}
    </div>}
    <figure>
      <a href={example.url} target="_blank" rel="noopener" aria-label={"查看大图：" + example.title}><img src={example.url} alt={example.title} /></a>
      <figcaption><b>{example.title}</b><a href={example.url} target="_blank" rel="noopener">查看大图</a></figcaption>
    </figure>
    <p>{example.note}</p>
    <div className="import-example-scale"><b>{example.scale ? "图上有已知尺寸" : "需补可靠尺寸"}</b><span>{example.scale || "标定前请从现场测量或原始测绘图取得一段真实长度。"}</span></div>
    <button className="outlined full" disabled={busy} onClick={() => onUse(example)}>用这张示例练习导入</button>
    <small className="import-example-credit">{example.credit} · <a href={source} target="_blank" rel="noopener">原图与许可</a> · {example.license === "CC BY-SA 3.0" ? <a href="https://creativecommons.org/licenses/by-sa/3.0/" target="_blank" rel="noopener">{example.license}</a> : example.license} · {example.changes}</small>
  </aside>;
}
