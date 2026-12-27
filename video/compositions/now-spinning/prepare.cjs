// Collects the pictures the film uses into photos/ and tv/, which git ignores: album covers stay out of the repo.
//   node prepare.cjs
// tv/ is the real Now Spinning screen (public/now-spinning.html) photographed showing each answer in screens.json,
// which holds what workers/now-spinning's lookup() returned for the three records.
// The owner says "Hold Me Now" was also played on 1985-11-02, a night with no setlist in the archive, so that night was
// added to the song before asking.
const fs = require("fs"), http = require("http"), path = require("path"), puppeteer = require("puppeteer");
const pub = path.resolve(__dirname, "../../../public"), at = (...p) => path.join(__dirname, ...p);
const page = `<!DOCTYPE html><style>*{margin:0}iframe{border:0;width:1920px;height:1080px;display:block}</style><iframe id=f src="/now-spinning.html?embed"></iframe>
<script>const go=()=>f.contentWindow.postMessage({type:'now-spinning:show',state:STATE,mirrored:false},location.origin);addEventListener('message',go);f.onload=go</script>`;
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json" };
// Written whole, then renamed, so a render running alongside never reads half a picture.
const shoot = async (tab, name) => { const tmp = at("tv", `.${name}-${process.pid}.jpg`); await tab.screenshot({ path: tmp, type: "jpeg", quality: 92 }); fs.renameSync(tmp, at("tv", `${name}.jpg`)); };
(async () => {
  fs.mkdirSync(at("photos"), { recursive: true }); fs.mkdirSync(at("tv"), { recursive: true });
  for (const n of ["04", "06", "09", "10"]) fs.copyFileSync(path.join(pub, `images/shows/2026-09-16-thompson-twins-${n}.jpg`), at("photos", `2026-09-16-thompson-twins-${n}.jpg`));
  fs.copyFileSync(path.join(pub, "images/venues/irvinemeadows-1.jpg"), at("photos", "irvinemeadows-1.jpg"));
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
      const images = []; let asked = 0;
      tab.on("request", (q) => q.resourceType() === "image" && asked++);
      tab.on("requestfinished", (q) => q.resourceType() === "image" && images.push(q.response().status()));
      tab.on("requestfailed", (q) => q.resourceType() === "image" && images.push(0));
      await tab.goto(`http://127.0.0.1:${server.address().port}/film-screen?s=${k}`, { waitUntil: "load", timeout: 40000 });
      // The page draws a plain sleeve until the real cover arrives, so wait for the cover itself, then every other picture.
      await tab.frames()[1].waitForFunction(() => { const c = document.querySelector("#sleeve img"); return c && c.complete && c.naturalWidth > 100; }, { timeout: 30000 })
        .catch(() => { throw new Error(`The ${k} screen has no album cover`); });
      for (let i = 0; i < 60 && images.length < asked; i++) await new Promise((r) => setTimeout(r, 500));
      if (images.length < asked || images.some((s) => !s || s >= 400)) throw new Error(`The ${k} screen has a missing picture (${images.length} of ${asked} loaded: ${images.join(", ")})`);
      await new Promise((r) => setTimeout(r, 3500));   // the screen's own fades
      await shoot(tab, k);
      if (!hero) continue;
      await tab.frames()[1].addStyleTag({ content: ".deck,.info,.strip{opacity:0!important;transition:none!important}" });
      await new Promise((r) => setTimeout(r, 300));
      await shoot(tab, "bg");
    }
  } finally { await browser.close(); server.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
