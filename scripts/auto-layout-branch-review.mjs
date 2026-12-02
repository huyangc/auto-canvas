import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { JSDOM } from "jsdom";

// node scripts/auto-layout-branch-review.mjs manifest.json review.html
// Each case names two formal scene SVGs in the same schematic coordinates
// and an explicit detail viewBox [x, y, width, height] common to all panels.
const [manifestFile, outputFile] = process.argv.slice(2);
if (!manifestFile || !outputFile)
  throw Error("Expected manifest.json and review.html");
const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
const seen = new Set();
function box(values) {
  if (
    !Array.isArray(values) ||
    values.length !== 4 ||
    !values.every(Number.isFinite) ||
    values[2] <= 0 ||
    values[3] <= 0
  )
    throw Error("Invalid SVG viewBox");
  return values;
}
function scene(path) {
  const xml = new JSDOM(
    readFileSync(resolve(dirname(manifestFile), path), "utf8"),
    { contentType: "image/svg+xml" },
  );
  const svg = xml.window.document.documentElement;
  if (svg.localName !== "svg" || !svg.querySelector('g[data-layer="symbols"]'))
    throw Error("Expected a formal scene SVG");
  return {
    svg,
    bounds: box(
      svg
        .getAttribute("viewBox")
        .trim()
        .split(/[\s,]+/)
        .map(Number),
    ),
  };
}
function content(svg, bounds) {
  const copy = svg.cloneNode(true);
  copy.removeAttribute("width");
  copy.removeAttribute("height");
  copy.setAttribute("viewBox", bounds.join(" "));
  return (
    "data:image/svg+xml;base64," +
    Buffer.from(copy.outerHTML).toString("base64")
  );
}
const cases = manifest.cases.map(
  ({
    id,
    title,
    source,
    baseline,
    candidate,
    detail,
    focus = "",
    rcReadings,
    geometryNote,
  }) => {
    if (
      typeof id !== "string" ||
      !id ||
      seen.has(id) ||
      typeof title !== "string" ||
      typeof focus !== "string"
    )
      throw Error("Invalid case");
    seen.add(id);
    const a = scene(baseline),
      b = scene(candidate);
    const original = source ? scene(source) : undefined;
    const boxes = [a.bounds, b.bounds];
    if (original) boxes.push(original.bounds);
    const x = Math.min(...boxes.map((box) => box[0]));
    const y = Math.min(...boxes.map((box) => box[1]));
    const full = [
      x,
      y,
      Math.max(...boxes.map((box) => box[0] + box[2])) - x,
      Math.max(...boxes.map((box) => box[1] + box[3])) - y,
    ];
    // The middle panel isolates the poses used in the delivered drawing,
    // including an incumbent retained after a trial was declined.
    const seats = b.svg.cloneNode(true);
    for (const group of seats.querySelectorAll("g[data-layer]")) {
      const layer = group.getAttribute("data-layer");
      if (!["formal", "symbols", "annotations"].includes(layer)) group.remove();
      if (layer === "annotations")
        for (const child of [...group.children])
          if (child.getAttribute("data-kind") !== "instance-label")
            child.remove();
    }
    const panels = original
      ? [original.svg, a.svg, b.svg]
      : [a.svg, seats, b.svg];
    return {
      id,
      title,
      focus,
      rcReadings,
      geometryNote,
      withSource: original ? true : undefined,
      identical: a.svg.outerHTML === b.svg.outerHTML,
      full: panels.map((svg) => content(svg, full)),
      detail: panels.map((svg) => content(svg, box(detail))),
    };
  },
);
if (!cases.length) throw Error("Empty review");
const version = createHash("sha256")
  .update(JSON.stringify(cases))
  .digest("hex");
function review(cases, version) {
  const key = "auto-layout-branch-review/" + version;
  const answers = Object.create(null);
  try {
    Object.assign(answers, JSON.parse(localStorage.getItem(key)));
  } catch {}
  const el = (tag, text) => {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = text;
    return n;
  };
  function save() {
    try {
      localStorage.setItem(key, JSON.stringify(answers));
    } catch {
      document.querySelector("#storage").textContent =
        "当前浏览器无法保存到本地，请导出记录。";
    }
  }
  const main = document.querySelector("main"),
    nav = document.querySelector("nav");
  for (const c of cases) {
    const section = el("section");
    section.id = "case-" + c.id;
    const link = el("a", c.title);
    link.href = "#" + encodeURIComponent(section.id);
    nav.append(link);
    main.append(section);
    section.append(el("h2", c.title));
    if (c.identical) section.append(el("p", "基线与本轮最终成图相同。"));
    for (const [view, title] of [
      ["full", "整图"],
      ["detail", "局部"],
    ]) {
      const field = el("div");
      field.className = "panel-set";
      section.append(
        el(
          "h3",
          view === "detail" && c.focus ? title + " · " + c.focus : title,
        ),
        field,
      );
      const labels = c.withSource
        ? ["输入工程", "基线最终布线", "本轮最终布线"]
        : ["基线", "本轮器件摆放", "本轮最终布线"];
      for (const [i, label] of labels.entries()) {
        const fig = el("figure"),
          img = el("img");
        img.src = c[view][i];
        img.alt = c.title + " · " + title + " · " + label;
        fig.append(el("figcaption", label), img);
        field.append(fig);
      }
    }
    if (c.rcReadings?.length) {
      const details = el("details");
      details.append(el("summary", "查看逐支路测量"));
      details.append(
        el(
          "p",
          (c.withSource
            ? "数值按输入工程 → 基线 → 最终图排列，几何比较使用输入和最终图。"
            : "数值按基线 → 最终图排列。") +
            "中心间距按横向和纵向相距的网格数相加。",
        ),
      );
      const table = el("table");
      const headings = table.createTHead().insertRow();
      for (const heading of [
        "支路",
        "内线折点",
        "中心间距（格）",
        "摆放和内线",
      ]) {
        const th = el("th", heading);
        th.scope = "col";
        headings.append(th);
      }
      const body = table.createTBody();
      for (const {
        label,
        source,
        before,
        after,
        sameGeometry,
      } of c.rcReadings) {
        const row = body.insertRow();
        const name = el("th", label);
        name.scope = "row";
        row.append(name);
        const pair = (key) =>
          (source ? [source, before, after] : [before, after])
            .map((r) => r[key] ?? "无法测量")
            .join(" → ");
        row.insertCell().textContent = pair("bends");
        row.insertCell().textContent = pair("spacingGrid");
        row.insertCell().textContent =
          sameGeometry == null
            ? "内线无法核对"
            : sameGeometry
              ? "位置、朝向和内线相同"
              : "有变化";
      }
      details.append(table);
      if (c.geometryNote) details.append(el("p", c.geometryNote));
      section.append(details);
    }
    const controls = el("fieldset"),
      choice = el("select"),
      note = el("textarea"),
      clear = el("button", "清除此例记录");
    controls.append(el("legend", "你的观感"));
    section.append(controls);
    const stored = answers[c.id] ?? {};
    for (const [val, label] of [
      ["", "未选择"],
      ["baseline", "更喜欢基线"],
      ["candidate", "更喜欢本轮"],
      ["tie", "差不多"],
    ]) {
      const option = el("option", label);
      option.value = val;
      choice.append(option);
    }
    choice.value = stored.preference ?? "";
    note.value = stored.note ?? "";
    note.placeholder = "哪一块更顺眼或更乱？可留空";
    const preference = el("label", "整体偏好 "),
      comment = el("label", "备注 ");
    preference.append(choice);
    comment.append(note);
    controls.append(preference, comment, clear);
    function update() {
      answers[c.id] = { preference: choice.value, note: note.value };
      save();
    }
    choice.onchange = update;
    note.oninput = update;
    clear.onclick = () => {
      choice.value = "";
      note.value = "";
      delete answers[c.id];
      save();
    };
  }
  document.querySelector("#export").onclick = () => {
    const blob = new Blob(
      [
        JSON.stringify(
          {
            version,
            results: cases
              .filter((c) => Object.hasOwn(answers, c.id))
              .map((c) => ({ id: c.id, ...answers[c.id] })),
          },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    );
    const link = el("a");
    link.href = URL.createObjectURL(blob);
    link.download = "branch-review-" + version.slice(0, 8) + ".json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
}
const sourceNote = cases.some((c) => c.withSource)
  ? "标有输入工程的案例并排显示三张已布线图。"
  : "";
const data = JSON.stringify(cases).replaceAll("<", "\\u003c");
writeFileSync(
  outputFile,
  `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>局部支路摆放对照</title><style>
*{box-sizing:border-box}body{font:16px/1.45 system-ui,sans-serif;color:#18222c;margin:0 auto;padding:18px;max-width:2100px}nav{display:flex;gap:14px;flex-wrap:wrap}a{color:#125782}section{border-top:1px solid #bbc4cc;margin-top:28px}h3,figcaption{font-size:1rem}figure{margin:0;min-width:0}figure img{width:100%;display:block;border:1px solid #cbd3d9}figcaption{font-weight:600}.panel-set{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}fieldset{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin:14px 0}textarea{vertical-align:middle;width:24em;max-width:100%}button,select,textarea{font:inherit}summary{cursor:pointer}table{border-collapse:collapse}th,td{padding:.25em .65em;text-align:left;border-bottom:1px solid #cbd3d9}@media(max-width:700px){.panel-set{grid-template-columns:1fr}}</style>
<h1>局部支路摆放对照</h1><p>每例三列使用同一坐标和比例。器件摆放列取自本轮最终图，只显示器件和位号。${sourceNote}局部图在三列中放大相同区域。</p>
<nav></nav><p id="storage">偏好和备注可随时修改。请导出记录以便分享。</p><button id="export">导出当前记录</button><main></main>
<script>(${review.toString()})(${data},${JSON.stringify(version)})</script></html>`,
);
