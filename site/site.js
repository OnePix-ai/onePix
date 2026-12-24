const en = new URLSearchParams(location.search).get("lang") === "en";
const $ = selector => document.querySelector(selector);
const $$ = selector => Array.from(document.querySelectorAll(selector));

if (en) {
  document.documentElement.lang = "en";
  document.title = "onePix · Open-source AI video studio";
  $('meta[name="description"]').content = "Plan, generate and edit videos on your desktop or connect a local agent using the onePix CLI. Download for macOS and Windows.";
  for (const element of $$("[data-en]")) element.textContent = element.dataset.en;
  $(".guide").href = $(".guide").href.replace("-ZH.md", "-EN.md");
  $(".language").hreflang = "zh-CN";
  $("#preview").ariaLabel = "Workspace screenshot";
  for (const close of $$(".close")) close.ariaLabel = "Close";
}
function languageLink() {
  $(".language").href = (en ? "?lang=zh" : "?lang=en") + location.hash;
}
languageLink();
window.addEventListener("hashchange", languageLink);

const examples = en ? [
  ["Last Train · Short drama", "Storyboard a 30-second first episode of City Lights, titled Last Train. Start wide on two strangers separated by a pillar on a subway platform at dusk. A gust from the arriving train lifts an unsent letter. Move in as she recognizes her own handwriting. As the doors close, he holds the other half up to the glass. Show me the shots for approval before production."],
  ["Shoreline · Travel film", "Create a 20-second morning walk by the sea. Follow the walker from behind, drop to the footprints, then hold on a wave washing them away. Keep the horizon level and leave the bottom of the frame clear for captions."],
  ["Outside the Frame · Animation", "Storyboard a 15-second ink illustration on warm paper. Commuters carry empty frames past a small sapling. A boy kneels to straighten it. End with the tree framed by a passing commuter. Keep the palette and character design consistent."],
] : [
  ["末班车 · 剧情短片", "为《城市微光》第一集《末班车》设计 30 秒分镜。远景，黄昏的地铁站台上，两个陌生人被一根立柱隔开。列车进站，一封未寄出的信被风掀起。镜头推近，她认出了自己的笔迹。车门合上时，他隔着玻璃举起了另一半信纸。先给我看分镜，确认后再制作。"],
  ["海岸线 · 旅行短片", "拍一段 20 秒的清晨海岸散步。镜头从背后跟随，贴近沙滩上的脚印，再停下来看海浪抹去脚印。保持地平线稳定，画面下方给字幕留出空间。"],
  ["画框之外 · 手绘动画", "用暖白纸上的钢笔淡彩画一段 15 秒动画。上班的人各自抱着空画框走过，一个男孩蹲下扶正树苗。结尾让树苗刚好落进路人经过的画框。各镜头保持相同的配色和人物造型。"],
];

function picker(selector, select) {
  const buttons = $$(selector + " button");
  const activate = index => {
    buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(i === index)));
    select(buttons[index], index, buttons.length);
  };
  buttons.forEach((button, index) => {
    button.addEventListener("click", () => activate(index));
    button.addEventListener("keydown", event => {
      const delta = {ArrowRight: 1, ArrowLeft: -1, ArrowDown: 1, ArrowUp: -1}[event.key];
      if (!delta) return;
      event.preventDefault();
      const next = (index + buttons.length + delta) % buttons.length;
      activate(next);
      buttons[next].focus();
    });
  });
  activate(0);
}
const counter = (i, n) => [i + 1, n].map(num => String(num).padStart(2, "0")).join(" / ");
$$(".stills button").forEach((button, i) => button.ariaLabel = examples[i][0]);
picker(".stills", (button, i, n) => {
  $(".backdrop img").src = button.querySelector("img").src;
  $(".slate b").textContent = counter(i, n);
  $(".slate strong").textContent = $("#prompt-title").textContent = examples[i][0];
  $("#prompt p").textContent = examples[i][1];
});
picker(".tour", (button, i, n) => {
  const shot = $(".screen img");
  shot.alt = button.querySelector("span").textContent;
  shot.src = "assets/" + (en ? "en/" : "zh/") + button.dataset.screen + ".png";
  $(".screen").ariaLabel = (en ? "Enlarge " : "放大查看") + shot.alt;
  $("figcaption span").textContent = counter(i, n);
});
$(".prompt").onclick = () => $("#prompt").showModal();
$(".screen").onclick = () => {
  const shot = $(".screen img");
  $("#preview img").src = shot.src;
  $("#preview img").alt = shot.alt;
  $("#preview").showModal();
};
for (const dialog of $$("dialog")) {
  dialog.querySelector(".close").onclick = () => dialog.close();
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
  });
}

for (const button of $$(".copy")) {
  const label = button.querySelector("span");
  const original = label.textContent;
  let timeout;
  label.setAttribute("aria-live", "polite");
  button.addEventListener("click", async () => {
    const node = $(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(node.textContent);
      label.textContent = en ? "Copied" : "已复制";
    } catch {
      const selection = getSelection();
      selection.selectAllChildren(node);
      label.textContent = en ? "Selected · copy manually" : "已选中，请手动复制";
    }
    clearTimeout(timeout);
    timeout = setTimeout(() => { label.textContent = original; }, 2400);
  });
}
