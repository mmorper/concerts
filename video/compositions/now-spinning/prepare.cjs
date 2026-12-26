// Collects the pictures the film uses into photos/ and tv/, which git ignores: album covers stay out of the repo.
//   node prepare.cjs
// tv/ is the real Now Spinning screen (public/now-spinning.html) photographed showing each answer in screens.json,
// which holds what workers/now-spinning's lookup() returned for the three records.
const fs = require("fs"), http = require("http"), path = require("path"), puppeteer = require("puppeteer");
const pub = path.resolve(__dirname, "../../../public"), at = (...p) => path.join(__dirname, ...p);
const page = `<!DOCTYPE html><style>*{margin:0}iframe{border:0;width:1920px;height:1080px;display:block}</style><iframe id=f src="/now-spinning.html?embed"></iframe>
<script>const go=()=>f.contentWindow.postMessage({type:'now-spinning:show',state:STATE,mirrored:false},location.origin);addEventListener('message',go);f.onload=go</script>`;
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json" };
(async () => {
  fs.mkdirSync(at("photos"), { recursive: true }); fs.mkdirSync(at("tv"), { recursive: true });
  for (const n of ["04", "06", "09", "10"]) fs.copyFileSync(path.join(pub, `images/shows/2026-09-16-thompson-twins-${n}.jpg`), at("photos", `2026-09-16-thompson-twins-${n}.jpg`));
  const screens = JSON.parse(fs.readFileSync(at("screens.json"), "utf8"));
  const server = http.createServer((q, r) => {
    const u = new URL(q.url, "http://x"), file = path.join(pub, path.normalize(decodeURIComponent(u.pathname)));
    if (u.pathname === "/film-screen") { r.setHeader("content-type", types[".html"]); return r.end(page.replace("STATE", () => JSON.stringify(screens[u.searchParams.get("s")]).replace(/</g, "\\u003c"))); }
    if (!file.startsWith(pub) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { r.statusCode = 404; return r.end(); }
    r.setHeader("content-type", types[path.extname(file)] || "application/octet-stream"); fs.createReadStream(file).pipe(r);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await puppeteer.launch().catch(() => puppeteer.launch({ channel: "chrome" }));
  try {
    for (const k of Object.keys(screens)) {
      const tab = await browser.newPage(), hero = k === "hold";
      await tab.setViewport({ width: 1920, height: 1080, deviceScaleFactor: hero ? 2 : 1 });
      const images = [];
      tab.on("requestfinished", (q) => q.resourceType() === "image" && images.push(q.response().status()));
      tab.on("requestfailed", (q) => q.resourceType() === "image" && images.push(0));
      await tab.goto(`http://127.0.0.1:${server.address().port}/film-screen?s=${k}`, { waitUntil: "networkidle2", timeout: 40000 });
      await new Promise((r) => setTimeout(r, 3500));
      if (!images.length || images.some((s) => !s || s >= 400)) throw new Error(`The ${k} screen has a missing picture (${images.join(", ") || "none loaded"})`);
      await tab.screenshot({ path: at("tv", `${k}.jpg`), type: "jpeg", quality: 92 });
      if (!hero) continue;
      await tab.frames()[1].addStyleTag({ content: ".deck,.info,.strip{opacity:0!important;transition:none!important}" });
      await new Promise((r) => setTimeout(r, 300));
      await tab.screenshot({ path: at("tv", "bg.jpg"), type: "jpeg", quality: 92 });
    }
  } finally { await browser.close(); server.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
