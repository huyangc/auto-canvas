import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

// This function runs in the exported offline HTML. Keep its state local to one reader.
function review({ cases, versions }, sheetId) {
  const get = (id) => document.getElementById(id);
  const random = (n) =>
    Math.floor((crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32) * n);
  function shuffle(items) {
    for (let i = items.length - 1; i > 0; i--) {
      const j = random(i + 1);
      [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
  }
  // Balance the version shown first independently from its side in the comparison.
  const balanced = () => {
    const start = random(2);
    return shuffle(cases.map((_, i) => (i + start) % 2));
  };
  const order = shuffle([...cases]),
    left = balanced(),
    first = balanced();
  const variants = ["baseline", "candidate"],
    results = [];
  let index = 0,
    stage = "start",
    activeAt = null,
    activeMs = 0,
    response;
  function pause() {
    if (activeAt !== null) activeMs += performance.now() - activeAt;
    activeAt = null;
  }
  function resume() {
    if (
      stage === "read" &&
      !document.hidden &&
      document.hasFocus() &&
      activeAt === null
    )
      activeAt = performance.now();
  }
  document.addEventListener("visibilitychange", () =>
    document.hidden ? pause() : resume(),
  );
  window.addEventListener("blur", pause);
  window.addEventListener("focus", resume);
  function panel(name) {
    stage = name;
    for (const div of document.querySelectorAll("section"))
      div.hidden = div.id !== name;
    get("progress").textContent =
      index === order.length ? "已完成" : index + 1 + " / " + order.length;
    get("name").textContent = order[index]?.title ?? "读图记录";
    get("task").textContent = ["read", "compare"].includes(name)
      ? order[index].question
      : "";
  }
  function setImage(id, variant) {
    const img = get(id);
    img.src = "data:image/svg+xml;base64," + order[index][variants[variant]];
    return img.decode().then(
      () => true,
      () => false,
    );
  }
  get("begin").onclick = async () => {
    get("begin").disabled = true;
    get("skip").disabled = true;
    get("error").textContent = "";
    const loaded = await setImage("single", first[index]);
    get("begin").disabled = false;
    get("skip").disabled = false;
    if (!loaded) {
      get("error").textContent = "图纸加载失败。可以重试或跳过本题。";
      return;
    }
    activeMs = 0;
    panel("read");
    resume();
    get("answer").focus();
  };
  get("reading").onsubmit = async (e) => {
    e.preventDefault();
    if (stage !== "read" || !get("answer").value.trim()) return;
    pause();
    const c = order[index];
    const answer = get("answer").value.trim();
    const norm = (s) => s.normalize("NFKC").trim().toLowerCase();
    response = {
      id: c.id,
      first: variants[first[index]],
      left: variants[left[index]],
      question: c.question,
      answer,
      correct: c.answers.some((s) => norm(s) === norm(answer)),
      activeSeconds: Math.round(activeMs / 100) / 10,
    };
    await loadPair();
  };
  async function loadPair() {
    panel("loading");
    const loaded = await Promise.all([
      setImage("imgA", left[index]),
      setImage("imgB", 1 - left[index]),
    ]);
    if (loaded.every(Boolean)) panel("compare");
    else panel("pairError");
  }
  get("retryPair").onclick = loadPair;
  get("skipPair").onclick = () => {
    results.push({ ...response, comparisonSkipped: "image-error" });
    next();
  };
  get("vote").onsubmit = (e) => {
    e.preventDefault();
    const choice = new FormData(e.target).get("choice");
    if (stage !== "compare" || !choice) return;
    results.push({
      ...response,
      choice,
      preference:
        choice === "A"
          ? variants[left[index]]
          : choice === "B"
            ? variants[1 - left[index]]
            : choice,
      reason: get("reason").value.trim(),
    });
    next();
  };
  function next() {
    pause();
    index++;
    response = undefined;
    get("error").textContent = "";
    get("vote").reset();
    get("reading").reset();
    panel(index === order.length ? "done" : "start");
    if (index === order.length) {
      for (const [i, c] of order.entries()) {
        const line = document.createElement("li");
        line.textContent =
          c.title +
          "　答案 " +
          c.answers[0] +
          "　A " +
          versions[variants[left[i]]] +
          "　B " +
          versions[variants[1 - left[i]]] +
          (c.baseline === c.candidate ? "　两图文件相同" : "") +
          (results[i].skipped ? "　已跳过" : "") +
          (results[i].comparisonSkipped ? "　已跳过两图比较" : "");
        get("key").append(line);
      }
    }
  }
  get("skip").onclick = () => {
    results.push({
      id: order[index].id,
      skipped: true,
      first: variants[first[index]],
      left: variants[left[index]],
    });
    next();
  };
  for (const img of document.querySelectorAll("figure img")) {
    img.parentElement.onclick = () => {
      get("detail").src = img.src;
      get("zoom").showModal();
      get("zoom").scrollTop = 0;
      get("zoom").scrollLeft = 0;
    };
  }
  get("close").onclick = () => get("zoom").close();
  get("export").onclick = () => {
    const blob = new Blob(
      [
        JSON.stringify(
          {
            format: "auto-layout-reading-review/v1",
            sheetId,
            versions,
            results,
          },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = "reading-review-" + sheetId.slice(0, 8) + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  panel("start");
}

const [manifestPath, outputPath] = process.argv.slice(2);
if (!manifestPath || !outputPath)
  throw Error(
    "Usage: node scripts/auto-layout-reading-review.mjs <manifest.json> <output.html>",
  );
const { cases, versions = { baseline: "基线", candidate: "候选" } } =
  JSON.parse(readFileSync(manifestPath, "utf8"));
if (!Array.isArray(cases) || !cases.length)
  throw Error("Expected a non-empty cases array");
const ids = new Set();
const content = cases.map((c) => {
  if (
    !["id", "title", "question", "baseline", "candidate"].every(
      (k) => typeof c[k] === "string" && c[k].trim(),
    ) ||
    !Array.isArray(c.answers) ||
    !c.answers.length ||
    !c.answers.every((s) => typeof s === "string" && s.trim()) ||
    ids.has(c.id)
  )
    throw Error(
      "Each case needs a unique id, title, question, accepted answers and both SVG paths",
    );
  ids.add(c.id);
  const source = (k) =>
    readFileSync(resolve(dirname(manifestPath), c[k])).toString("base64");
  return {
    id: c.id,
    title: c.title,
    question: c.question,
    answers: c.answers,
    baseline: source("baseline"),
    candidate: source("candidate"),
  };
});
if (
  !["baseline", "candidate"].every(
    (k) => typeof versions?.[k] === "string" && versions[k].trim(),
  )
)
  throw Error("Expected two version labels");
const data = JSON.stringify({ cases: content, versions }).replaceAll(
  "<",
  "\\u003c",
);
const sheetId = createHash("sha256").update(data).digest("hex");
const image = (id, label) =>
  `<figure><button type="button" aria-label="放大${label}"><img id="${id}" alt="${label}"></button></figure>`;
writeFileSync(
  outputPath,
  `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>电路读图盲评</title>
<style>*{box-sizing:border-box}body{margin:24px auto;padding:0 20px;max-width:1600px;color:#163b35;background:#f3f6f4;font:16px/1.6 system-ui,sans-serif}header,.bar{display:flex;align-items:baseline;justify-content:space-between;gap:1rem}h1{font-size:24px}figure{margin:0}figure button{padding:8px;width:100%;background:white;border:1px solid #a6bcb1;cursor:zoom-in}figure img{width:100%;height:50vh;object-fit:contain}button,input,textarea{font:inherit}button{cursor:pointer}.pair{display:grid;grid-template-columns:1fr 1fr;gap:10px}.submit{background:#205a4d;color:white;border:0;border-radius:4px;padding:6px 18px}textarea{width:min(100%,550px)}label{margin-right:16px}dialog{width:96vw;height:95vh;max-width:none}dialog img{display:block;width:150%;min-width:1300px}dialog button{position:sticky;top:0;left:0}p{margin:8px 0 16px}[hidden]{display:none!important}@media(max-width:650px){.pair{grid-template-columns:1fr}figure img{height:34vh}}</style>
<header><h1 id="name"></h1><span id="progress"></span></header><p id="task"></p>
<section id="start"><p>先看一张图，回答一个连线问题。随后比较两张图完成同一任务的难易。每组都会重新分配图片，点图可放大。完成全部题目后导出记录；刷新页面会重新开始。</p><button id="begin" class="submit">开始本题</button> <button id="skip">跳过本题</button><p role="alert" id="error"></p></section>
<section id="read" hidden>${image("single", "电路图")}<form id="reading"><p><label>答案 <input id="answer" required autocomplete="off" placeholder="不确定可填写“不确定”"></label><button class="submit">提交并看两张图</button></p></form></section>
<section id="loading" hidden>正在加载对照图…</section>
<section id="pairError" hidden><p role="alert">对照图加载失败。首次答案和用时已保留。</p><button id="retryPair" class="submit">重试加载对照图</button> <button id="skipPair">跳过两图比较</button></section>
<section id="compare" hidden><div class="pair"><div><b>A</b>${image("imgA", "图 A")}</div><div><b>B</b>${image("imgB", "图 B")}</div></div><form id="vote"><p>如果再做一次这道题，你更愿意使用哪张图？</p>${[
    ["A", "图 A"],
    ["B", "图 B"],
    ["tie", "相当"],
    ["unsure", "无法判断"],
  ]
    .map(
      ([v, t]) =>
        `<label><input required type="radio" name="choice" value="${v}">${t}</label>`,
    )
    .join(
      "",
    )}<p><label>依据（可选）<br><textarea id="reason" rows="2" placeholder="哪条线、哪组器件影响了判断？"></textarea></label></p><button class="submit">记录并继续</button></form></section>
<section id="done" hidden><p>记录包含每题的首次读图答案、前台用时、版本分配和偏好。没有自动上传。</p><button id="export" class="submit">导出本次记录</button><details><summary>查看答案和版本分配</summary><ul id="key"></ul></details></section>
<dialog id="zoom"><button id="close">关闭</button><img id="detail" alt="放大图"></dialog><script>(${review.toString()})(${data},${JSON.stringify(sheetId)})</script></html>`,
);
