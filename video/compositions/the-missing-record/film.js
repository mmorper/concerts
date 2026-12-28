/* "The missing record": one film, two shapes. index.html is landscape; render.sh swaps its sides for the phone.
   Every position comes from the layout for that shape (L); every time is shared. Times are
   written at 96 bpm (0.625 s a beat) and the whole film plays at the page's data-bpm, the tempo of audio/song.mp3.
   The opening, which says what Now Spinning is, comes before all of that: OPEN beats, in real seconds. */
(() => {
  const root = document.getElementById("root");
  const W = +root.dataset.width, H = +root.dataset.height, tall = H > W;
  // The phone layout keeps words and buttons between y 220 and 1470, clear of app buttons and captions.
  const L = tall
    ? {
        wall: { left: 60, top: 800, size: 224, stepX: 246, stepY: 252, gap: [1, 1], rows: [[21, 8, 26, 2], [45, 44, 19], [42, 27, 18, 43], [41, 22, 46, 38]] }, lift: 660,
        title: [80, 288, 980, 112, "left"], titleB: [80, 427, 920, 54, "left"], deck0: [300, 1180, 480], tv0: [90, 625, 900],
        cap1: [80, 290, 920, 98, "left"], cap1b: [80, 530, 920, 60, "left"],
        disc: [40, 680, 860], arm: [980, 730, 580, 16, -5],
        cap2: [80, 290, 820, 112, "left"], cap2b: [80, 555, 860, 54, "left"],
        core: [540, 396, 350], spread: [430, 246],
        cap3: [80, 884, 940, 80, "left"], clues: [84, 1080, 76, 50],
        tv: [40, 380, 1000], cap4: [80, 1080, 920, 92, "left"], cap4b: [80, 1330, 920, 54, "left"],
        ask: [335, 395, 410], cap5: [0, 288, 1080, 72, "center"], remote: [457, 1260, 1.1],
        rec: [90, 330, 900, 116],
        big: [80, 220, 400], cap7: [80, 716, 940, 80, "left"], cap7b: [80, 900, 920, 52, "left"], nights: [80, 1064, 80, 50, 165],
        ring: [540, 860, 490], close: [0, 765, 1080, 108, "center"], bye: [0, 918, 1080, 53, "center"], credit: [1070, 32],
      }
    : {
        wall: { left: 80, top: 440, size: 236, stepX: 254, stepY: 282, gap: [1, 3], rows: [[21, 8, 26, 2, 42, 27, 18], [45, 41, 43, 19, 44, 22]] }, lift: 260,
        title: [0, 90, 1920, 116, "center"], titleB: [0, 248, 1920, 52, "center"], deck0: [170, 400, 560], tv0: [870, 410, 900],
        cap1: [0, 130, 1920, 90, "center"], cap1b: [0, 272, 1920, 62, "center"],
        disc: [860, 70, 940], arm: [1830, 120, 628, 11, -6],
        cap2: [120, 370, 760, 116, "left"], cap2b: [120, 660, 700, 52, "left"],
        core: [1330, 540, 430], spread: [470, 430],
        cap3: [120, 230, 640, 80, "left"], clues: [124, 480, 88, 48],
        tv: [370, 40, 1180], cap4: [0, 816, 1920, 88, "center"], cap4b: [0, 926, 1920, 48, "center"],
        tv5: [120, 56, 1240], cap5: [120, 872, 1300, 92, "left"], remote: [1560, 240, 1.15],
        rec: [0, 160, 1920, 130],
        big: [150, 190, 700], cap7: [970, 200, 850, 76, "left"], cap7b: [970, 400, 850, 50, "left"], nights: [970, 565, 84, 46, 160],
        ring: [960, 540, 460], close: [0, 428, 1920, 100, "center"], bye: [0, 572, 1920, 49, "center"], credit: [718, 30],
      };

  // The social version is the phone shape with its words moved: Instagram's own buttons and caption cover the top 14%,
  // the bottom 35% and 6% at each side (Meta's figures), so everything to read stays within x 65 to 1015, y 269 to 1248,
  // and left of x 930 low down, where the like and share buttons sit. Pictures may run outside.
  if (root.dataset.shape === "social") Object.assign(L, {
    wall: { ...L.wall, top: 780 }, lift: 640,
    title: [80, 342, 900, 108, "left"], titleB: [80, 478, 900, 52, "left"], deck0: [330, 1190, 420], tv0: [115, 680, 850],
    cap1: [80, 342, 900, 96, "left"], cap1b: [80, 576, 850, 56, "left"],
    disc: [40, 705, 860], arm: [980, 755, 580, 16, -5], cap2: [80, 342, 820, 104, "left"], cap2b: [80, 582, 860, 54, "left"],
    core: [540, 330, 290], spread: [430, 190], cap3: [80, 731, 900, 80, "left"], clues: [84, 930, 64, 46],
    tv: [70, 290, 940], cap4: [80, 930, 900, 90, "left"], cap4b: [80, 1160, 900, 52, "left"],
    ask: [370, 440, 340], askTop: 800, cap5: [0, 342, 1080, 72, "center"], remote: [457, 1205, 1.1], rec: [90, 342, 900, 116],
    big: [80, 280, 300], cap7: [80, 676, 900, 76, "left"], cap7b: [80, 852, 900, 50, "left"], nights: [80, 1000, 62, 46, 150],
  });

  // ── Building blocks ────────────────────────────────────────────────────────────
  const rng = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const el = (parent, css, html = "", cls = "") => {
    const d = document.createElement("div");
    d.style.cssText = css; d.className = cls; d.innerHTML = html; parent.appendChild(d); return d;
  };
  const box = (x, y, w, h) => `left:${x}px;top:${y}px;width:${w}px;height:${h}px;`;
  const words = ([x, y, w, size, align], text, cls) =>
    el(root, `left:${x}px;top:${y}px;width:${w}px;font-size:${size}px;text-align:${align};`, text.split(" ").map((t) => `<span class="w">${t}</span>`).join(" "), cls);
  // The Now Spinning name, shared with ../now-spinning. The pink dot is Now Spinning's alone.
  const lockup = ([x, y, w, size, align]) => el(root, `left:${x}px;top:${y}px;width:${w}px;font-size:${size}px;text-align:${align};white-space:nowrap`,
    `<span class="mk"><svg viewBox="-50 -50 100 100"><circle class="mr" r="44" fill="none" stroke="#c4b5fd" stroke-width="7" stroke-linecap="round" pathLength="100" stroke-dasharray="82 18"/><circle class="md" r="13" fill="#f472b6"/></svg></span><span class="w">Now</span> <span class="w">Spinning</span>`, "h");
  // The small label over a scene's main words, also shared: it says what the scene is about.
  const label = ([x, y, w, , align], text) => el(root, `left:${x}px;top:${y - (tall ? 66 : 56)}px;width:${w}px;font-size:${tall ? 34 : 30}px;text-align:${align}`, text, "eb");
  // Every line says who does what, for people who have never heard of any of this:
  // Now Spinning figures things out, the TV shows and asks, and the archive holds the concert nights.
  const HUE = 308;  // the TV app's colour for The Hurting, on the record's label
  // Real covers, from get-covers.py. 00 is The Hurting.
  const art = (i) => `<img src="covers/${String(i).padStart(2, "0")}.jpg" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover">`;
  const vinyl = (parent, x, y, size) => {
    const wrap = el(parent, box(x, y, size, size) + "border-radius:50%;box-shadow:0 30px 80px rgba(0,0,0,.6);");
    const grooves = Array.from({ length: 42 }, (_, i) => `<circle cx="290" cy="290" r="${112 + i * 4.2}" fill="none" stroke="#212127" stroke-width="1.1"/>`).join("");
    const disc = el(wrap, "inset:0;border-radius:50%;", `<svg style="inset:0" width="100%" height="100%" viewBox="0 0 580 580"><circle cx="290" cy="290" r="290" fill="#101012"/>${grooves}<circle cx="290" cy="290" r="107" fill="#0d0d0f"/><circle cx="290" cy="290" r="98" fill="hsl(${HUE},48%,43%)"/><circle cx="290" cy="290" r="70" fill="none" stroke="#fff" stroke-opacity=".25" stroke-width="2"/><rect x="236" y="222" width="108" height="9" rx="4" fill="#fff" fill-opacity=".55"/><rect x="256" y="240" width="68" height="6" rx="3" fill="#fff" fill-opacity=".35"/><circle cx="290" cy="290" r="7" fill="#0b0918"/></svg><div style="inset:0;border-radius:50%;background:conic-gradient(from 30deg,transparent 0 12%,rgba(255,255,255,.12) 16%,transparent 22% 62%,rgba(255,255,255,.08) 66%,transparent 72%)"></div>`);
    return { wrap, disc };
  };

  // ── The set, back to front ─────────────────────────────────────────────────────
  const glow = el(root, `left:${W * -0.25}px;top:${H * -0.2}px;width:${W * 1.5}px;height:${H}px;background:radial-gradient(closest-side,rgba(140,122,224,.34),transparent)`);

  // The closing constellation and ring, shared with ../now-spinning.
  const starR = rng(11), [rcx, rcy, rr] = L.ring;
  const pts = Array.from({ length: 96 }, () => [starR() * W, starR() * H, 4 + starR() * 15, ["#6366f1", "#c084fc", "#f472b6"][Math.floor(starR() * 3)]]).filter((p) => Math.hypot(p[0] - rcx, p[1] - rcy) > rr + 34);
  const near = (p) => pts.filter((q) => q !== p).sort((a, b) => (a[0] - p[0]) ** 2 + (a[1] - p[1]) ** 2 - (b[0] - p[0]) ** 2 - (b[1] - p[1]) ** 2).slice(0, 2).filter((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 330);
  const ringD = Array.from({ length: 121 }, (_, i) => { const t = -2.4 + (i / 120) * 5.6; return `${i ? "L" : "M"}${(rcx + rr * Math.cos(t)).toFixed(1)} ${(rcy + rr * Math.sin(t)).toFixed(1)}`; }).join("");
  // GSAP rounds strokeDashoffset to whole numbers, so a pathLength of 1 would pop in, not draw.
  const ringArc = `<g class="rg">${[[20, 0.13, "#c4b5fd"], [9.6, 0.26, "#c4b5fd"], [4, 1, "#e9e2ff"]].map(([sw, o, c]) => `<path pathLength="1000" d="${ringD}" fill="none" stroke="${c}" stroke-width="${sw}" stroke-opacity="${o}" stroke-linecap="round" stroke-dasharray="1000 1100"/>`).join("")}</g>`;
  const sky = el(root, "inset:0;opacity:0", `<svg width="${W}" height="${H}">${pts.map((p) => near(p).map((q) => `<line class="ln" x1="${p[0]}" y1="${p[1]}" x2="${q[0]}" y2="${q[1]}" stroke="#6366f1" stroke-width="2" stroke-opacity=".5"/>`).join("")).join("")}${pts.map((p) => `<circle class="st" cx="${p[0]}" cy="${p[1]}" r="${p[2]}" fill="${p[3]}"/>`).join("")}</svg>`);

  // The shelf: some of our records, covers facing out. One row is a record short: its records move apart to open a space.
  const wall = L.wall, [gapRow, gapCol] = wall.gap, shelf = el(root, "inset:0"), records = [], apart = [];
  const spot = (r, c) => box(wall.left + c * wall.stepX, wall.top + r * wall.stepY, wall.size, wall.size);
  wall.rows.forEach((row, r) => {
    row.forEach((n, c) => {
      const right = r === gapRow && c >= gapCol;
      const s = el(shelf, spot(r, right ? c + 1 : c) + "border-radius:4px;overflow:hidden;box-shadow:0 10px 24px rgba(0,0,0,.45)", art(n), "sp");
      s.dataset.near = r === gapRow && (c === gapCol - 1 || c === gapCol) ? 1 : 0;
      if (r === gapRow) apart.push([s, right ? -0.5 : 0.5]);
      records.push(s);
    });
    el(shelf, box(0, wall.top + r * wall.stepY + wall.size, W, 5) + "background:rgba(255,255,255,.22)");
  });
  const slot = { x: wall.left + gapCol * wall.stepX, y: wall.top + gapRow * wall.stepY, w: wall.size, h: wall.size };
  const gap = el(shelf, spot(gapRow, gapCol) + "border-radius:6px;border:6px dashed #e9e2ff;background:rgba(196,181,253,.16);box-shadow:0 0 60px 8px rgba(196,181,253,.55)");
  const flash = el(shelf, box(slot.x + slot.w / 2 - 260, slot.y + slot.h / 2 - 260, 520, 520) + "border-radius:50%;background:radial-gradient(closest-side,rgba(233,226,255,.9),rgba(196,181,253,.35) 40%,transparent)");

  // The record on the turntable.
  const deck = vinyl(root, ...L.disc);
  // Its arm turns on a post at the right, as on a real one, and has a shadow of its own so it can be seen to lift.
  const [ax, ay, al, aRest, aOff] = L.arm;
  const rig = el(root, "inset:0"), tube = box(ax - 9, ay - 90, 18, al + 90) + "transform-origin:50% 90px;border-radius:9px;";
  const head = (bg) => `<div style="left:-15px;bottom:-34px;width:46px;height:104px;border-radius:8px;transform:rotate(18deg);transform-origin:50% 20%;background:${bg}"></div><div style="left:-22px;top:-20px;width:62px;height:78px;border-radius:10px;background:${bg}"></div>`;
  const armShadow = el(rig, tube + "background:#000;filter:blur(9px)", head("#000"));
  el(rig, box(ax - 62, ay - 62, 124, 124) + "border-radius:50%;background:radial-gradient(circle at 38% 32%,#5a5478,#2a2640 60%,#1b1830);box-shadow:0 18px 40px rgba(0,0,0,.5)");
  const arm = el(rig, tube + "background:linear-gradient(90deg,#8f8aa6,#eceaf5 45%,#77728f)", head("linear-gradient(90deg,#2a2640,#4a4468 50%,#221f36)"));
  el(rig, box(ax - 26, ay - 26, 52, 52) + "border-radius:50%;background:radial-gradient(circle at 38% 32%,#eceaf5,#8f8aa6 70%)");

  // The records it might be.
  const [cx, cy, cs] = L.core, crowdR = rng(3), N = tall ? 30 : 40;
  // Covers with plain borders or black corners come last, so they lie on top: half hidden, they look blank.
  const plain = [11, 22, 5, 14, 10, 19, 12, 23, 27, 28, 36], rich = Array.from({ length: 40 }, (_, i) => i + 1).filter((i) => !plain.includes(i));
  const pick = [...rich.slice(-(N - plain.length)), ...plain];
  const crowd = el(root, "inset:0");
  const covers = Array.from({ length: N }, (_, i) => {
    const a = i * 2.39996, d = 0.62 + 0.42 * Math.sqrt(i / N), size = 130 + crowdR() * 90;
    const dx = Math.cos(a), dy = Math.sin(a);
    const c = el(crowd, box(cx + L.spread[0] * d * dx - size / 2, cy + L.spread[1] * d * dy - size / 2, size, size) + `border-radius:4px;overflow:hidden;box-shadow:0 14px 34px rgba(0,0,0,.45);`, art(pick[i]));
    return { c, dx, dy, rot: (crowdR() - 0.5) * 26, out: Math.floor(crowdR() * 1000) };
  });
  const rings = Array.from({ length: 5 }, () => el(root, box(cx - cs / 2, cy - cs / 2, cs, cs) + "border-radius:50%;border:5px solid #c4b5fd"));
  const core = vinyl(root, cx - cs / 2, cy - cs / 2, cs);

  // The TV. Its sleeve is the hero sleeve below, laid over the screen, so one record runs through the film.
  const tvAt = ([x, y, w]) => ({ x, y, scale: w / 1920 });
  const heroOn = ([x, y, w]) => ({ x: x + (120 * w) / 1920, y: y + (150 * w) / 1920, scaleX: w / 1920, scaleY: w / 1920 });
  const heroAt = ([x, y, size]) => ({ x, y, scaleX: size / 620, scaleY: size / 620 });
  const tv = el(root, "left:0;top:0;width:1920px;height:1080px;transform-origin:0 0");
  el(tv, "inset:-26px;border-radius:24px;background:#050409;box-shadow:0 0 260px 40px rgba(124,92,230,.45)");
  const screen = el(tv, "inset:0;overflow:hidden;background:radial-gradient(60% 55% at 50% 30%,rgba(140,122,224,.28),transparent 70%),linear-gradient(#181334,#1e1b4b 40%,#241253 78%,#2c1660)");
  const tvDisc = vinyl(screen, 320, 170, 580);
  const col = "left:930px;top:150px;width:930px;height:800px";
  const now = el(screen, col,
    `<div class="k" style="font-size:26px;left:36px">NOW SPINNING</div><div class="dot" style="left:0;top:8px;width:18px;height:18px;border-radius:50%;background:#f472b6"></div>
     <div class="h" style="top:62px;font-size:112px">Pale Shelter</div><div style="top:214px;font-size:44px;font-weight:600">Tears for Fears</div>
     <div class="offer" style="top:330px;width:930px;height:200px"><div class="b on" style="left:0;top:0;width:370px;height:96px;font-size:41px">Add to collection</div><div style="left:0;top:128px;font-size:48px;white-space:nowrap">New record? Looks like The Hurting.</div></div>`);
  const askHtml = `<div style="font-size:42px;font-weight:600;color:#c4b5fd">Add this to your collection?</div><div class="h" style="top:72px;font-size:112px;white-space:nowrap">The Hurting</div>
     <div style="top:222px;font-size:44px;font-weight:600">Tears for Fears</div><div class="i" style="top:282px;font-size:34px">1983</div><div class="i" style="top:380px;font-size:46px;white-space:nowrap">It isn’t in your Discogs collection.</div>
     <div class="b on addit" style="top:500px;left:0;width:190px;height:92px;font-size:36px">Add it</div><div class="b" style="top:500px;left:220px;width:210px;height:92px;font-size:36px">Not now</div><div class="b" style="top:500px;left:460px;width:220px;height:92px;font-size:36px">Not quite</div>`;
  const ask = tall
    ? el(root, `left:0;top:${L.askTop || 840}px;width:1080px;height:400px`, `<div style="width:1080px;text-align:center;font-size:50px;font-weight:600;color:#c4b5fd">Add this to your collection?</div><div class="h" style="top:76px;width:1080px;text-align:center;font-size:124px">The Hurting</div><div class="b on addit" style="left:400px;top:258px;width:280px;height:122px;border-radius:61px;font-size:52px">Add it</div>`)
    : el(screen, col, askHtml);
  const addIt = ask.querySelector(".addit");

  const [rx, ry, rs] = L.remote;
  const remote = el(root, box(rx, ry, 150 * rs, 520 * rs) + `border-radius:${40 * rs}px;background:linear-gradient(100deg,#dcd9e8,#8f8aa6);box-shadow:0 40px 90px rgba(0,0,0,.6)`,
    `<div style="left:${15 * rs}px;top:${40 * rs}px;width:${120 * rs}px;height:${120 * rs}px;border-radius:50%;background:#19162b"></div><div class="btn" style="left:${43 * rs}px;top:${68 * rs}px;width:${64 * rs}px;height:${64 * rs}px;border-radius:50%;background:#37315a"></div>
     <div style="left:${22 * rs}px;top:${190 * rs}px;width:${44 * rs}px;height:${44 * rs}px;border-radius:50%;background:#2a2640"></div><div style="left:${84 * rs}px;top:${190 * rs}px;width:${44 * rs}px;height:${44 * rs}px;border-radius:50%;background:#2a2640"></div>`);
  const btn = remote.querySelector(".btn");
  const pulses = [0, 1].map(() => el(remote, box(43 * rs, 68 * rs, 64 * rs, 64 * rs) + "border-radius:50%;border:6px solid #c4b5fd"));

  // The hero sleeve.
  const hero = el(root, "left:0;top:0;width:620px;height:620px;transform-origin:0 0;border-radius:6px;overflow:hidden;box-shadow:0 34px 80px rgba(0,0,0,.6);" , art(0));

  // The opening: a record playing, and the TV beside it. Its title look and motion match the Now Spinning film's.
  const intro = el(root, "inset:0");
  const [dx0, dy0, ds0] = L.deck0, [tx0, ty0, tw0] = L.tv0;
  const deck0 = vinyl(intro, dx0, dy0, ds0);
  const tv0 = el(intro, `left:${tx0}px;top:${ty0}px;width:1920px;height:1080px;transform-origin:0 0`);
  el(tv0, "inset:-26px;border-radius:24px;background:#050409;box-shadow:0 0 260px 40px rgba(124,92,230,.45)");
  el(tv0, "inset:0;background:radial-gradient(60% 55% at 50% 30%,rgba(140,122,224,.28),transparent 70%),linear-gradient(#181334,#1e1b4b 40%,#241253 78%,#2c1660)");
  // It shows only the Now Spinning mark, as in that film's opening, so no band but this record's is ever named.
  const on0 = el(tv0, "inset:0;overflow:hidden;background:radial-gradient(circle at 50% 50%,#7c5ce6 0,#4c36a8 34%,#2a1c6b 68%,#1c1249 100%)",
    `<svg style="position:absolute;inset:0;width:100%;height:100%" viewBox="-160 -90 320 180"><circle class="hum" r="46" fill="none" stroke="#e9e2ff" stroke-width="1.6"/><circle r="46" fill="#c4b5fd" fill-opacity=".1"/><circle class="mr" r="40" fill="none" stroke="#e9e2ff" stroke-width="6.4" stroke-linecap="round" pathLength="100" stroke-dasharray="82 18" style="filter:drop-shadow(0 0 7px rgba(196,181,253,.9))"/><circle class="md" r="12" fill="#f472b6" style="filter:drop-shadow(0 0 6px rgba(244,114,182,.9))"/></svg>`);
  const c0 = words(L.title, "Now Spinning", "h"), c0b = words(L.titleB, "When a record’s on, the TV shows what’s\u00a0playing.", "i");

  // The words.
  const c1 = words(L.cap1, "Now Spinning keeps a\u00a0list of our\u00a0records.", "h"), c1b = words(L.cap1b, "The new one isn’t on it\u00a0yet.", "i");
  const c2 = words(L.cap2, "We put the new\u00a0one\u00a0on.", "h"), c2b = words(L.cap2b, "Same as any other\u00a0record.", "i");
  const c3 = words(L.cap3, "Which album has all these\u00a0songs?", "h");
  const [qx, qy, qs, qf] = L.clues;
  const clues = ["Suffer the Children", "Watch Me Bleed", "Change", "Mad World", "Pale Shelter"].map((t, i) =>
    el(root, `left:${qx}px;top:${qy + i * qs}px;font-size:${qf}px;line-height:1.2;font-weight:600;white-space:nowrap;padding-left:${qf * 1.2}px`, `<div class="cd" style="left:0;top:${qf * 0.36}px;width:${qf * 0.5}px;height:${qf * 0.5}px;border-radius:50%;background:#c4b5fd;box-shadow:0 0 26px #c4b5fd"></div>${t}`));
  const c4 = words(L.cap4, "Now Spinning thinks it’s\u00a0The\u00a0Hurting.", "h"), c4b = words(L.cap4b, "The first Tears for Fears\u00a0album.", "i");
  const c5 = words(L.cap5, "The TV asks first. We say yes.", "h");
  const eb = {
    open: label(L.title, "A project at home"), c1: label(L.cap1, "A new record"), c2: label(L.cap2, "Playing a new record"),
    c3: label(L.cap3, "Now Spinning works out the album"), c4: label(L.cap4, "After five songs"), c5: label(L.cap5, "Adding it to the list"),
    rec: label([...L.rec, "center"], "Added to our records"), c7: label(L.cap7, "Tears for Fears, live"), close: label(L.close, "Made for our living room"),
  };
  const rec = el(root, `left:${L.rec[0]}px;top:${L.rec[1]}px;width:${L.rec[2]}px;font-size:${L.rec[3]}px;text-align:center`, "That makes 228\u00a0records.", "h");
  const c7 = words(L.cap7, "Four of their shows are in\u00a0our concert\u00a0archive.", "h"), c7b = words(L.cap7b, "When we play the record, the TV shows those nights\u00a0too.", "i");
  const [nx, ny, ns, nf, nw] = L.nights;
  const thread = el(root, box(nx + 8, ny + nf * 0.6, 4, ns * 3) + "background:#c084fc;transform-origin:50% 0");
  const nights = [["1985", "Pacific Amphitheatre"], ["1993", "Universal Amphitheater"], ["2005", "Universal Amphitheater"], ["2022", "Kia Forum"]].map(([y, v], i) =>
    el(root, `left:${nx}px;top:${ny + i * ns}px;font-size:${nf}px;line-height:1.2;white-space:nowrap;width:850px;height:${ns}px`, `<div class="nd" style="left:0;top:${nf * 0.6 - 10}px;width:20px;height:20px;border-radius:50%;background:#c084fc;box-shadow:0 0 24px #c084fc"></div><div style="left:56px;color:#c4b5fd;font-weight:600">${y}</div><div style="left:${56 + nw}px">${v}</div>`));
  const bye = lockup(L.close), c8 = words(L.bye, "Now it knows The\u00a0Hurting\u00a0too.", "i");
  const ring = el(root, "inset:0", `<svg width="${W}" height="${H}">${ringArc}</svg>`);
  const credit = el(root, `left:0;top:${L.credit[0]}px;width:${W}px;font-size:${L.credit[1]}px;text-align:center;line-height:1.6`, `Now Spinning, part of the Morperhaus Concert Archives<br><b style="font-weight:600;color:#c4b5fd">concerts.morperhaus.org</b>`);

  // ── The timeline ───────────────────────────────────────────────────────────────
  const tl = gsap.timeline({ paused: true });
  const say = (node, at, gap = 0.09) => tl.fromTo(node.querySelectorAll(".w"), { opacity: 0, y: 34 }, { opacity: 1, y: 0, duration: 0.6, ease: "power3.out", stagger: gap, immediateRender: true }, at);
  const show = (node, at, from = {}, to = {}) => tl.fromTo(node, { opacity: 0, ...from }, { opacity: 1, duration: 0.6, ease: "power3.out", immediateRender: true, ...to }, at);
  const tag = (node, at) => tl.fromTo(node, { opacity: 0 }, { opacity: 1, duration: 0.45, ease: "none", immediateRender: true }, at);
  const hush = (nodes, at, d = 0.35) => tl.to(nodes, { opacity: 0, duration: d, ease: "power1.in" }, at);
  const spin = (disc, from, secs) => tl.fromTo(disc, { rotation: 0 }, { rotation: 171.4 * secs, duration: secs, ease: "none", immediateRender: false }, from);

  tl.fromTo(glow, { xPercent: -6 }, { xPercent: 6, duration: 57.5, ease: "sine.inOut" }, 0);

  // 0:00 The gap
  tl.fromTo(records, { opacity: 0, y: 40 }, { opacity: 1, y: 0, duration: 0.6, ease: "power3.out", stagger: 0.06, immediateRender: true }, 0.1);
  // "Isn't on it yet": the records move apart to leave the space.
  apart.forEach(([s, by]) => tl.fromTo(s, { x: by * wall.stepX }, { x: 0, duration: 0.9, ease: "power3.inOut", immediateRender: true }, 3.2));
  tag(eb.c1, 0.60); say(c1, 0.9); say(c1b, 2.9, 0.07);
  tl.fromTo(gap, { opacity: 0 }, { opacity: 1, duration: 0.7, immediateRender: true }, 3.6);
  tl.to(gap, { opacity: 0.55, duration: 0.6, yoyo: true, repeat: 3, ease: "sine.inOut" }, 4.6);
  gsap.set(flash, { opacity: 0 });
  hush([eb.c1, c1, c1b], 6.5);
  gsap.set(shelf, { transformOrigin: `${slot.x + slot.w / 2}px ${slot.y + slot.h / 2}px` });
  tl.to(shelf, { scale: 4, duration: 1.1, ease: "power3.in" }, 6.5);
  tl.to(shelf, { opacity: 0, duration: 0.4 }, 7.2);

  // 0:07 The needle
  tl.fromTo(deck.wrap, { x: tall ? 0 : 1250, y: tall ? 1350 : 0 }, { x: 0, y: 0, duration: 1.3, ease: "power3.out", immediateRender: true }, 7.3);
  spin(deck.disc, 7.3, 6);
  // The arm swings in over the edge, lowers onto the first groove on the needle's beat, and follows the groove in.
  const from = { x: tall ? 0 : 1250, y: tall ? 1350 : 0 }, both = [arm, armShadow];
  tl.fromTo(rig, from, { x: 0, y: 0, duration: 1.3, ease: "power3.out", immediateRender: true }, 7.3);
  gsap.set(both, { rotation: aOff }); gsap.set(armShadow, { x: -34, y: 44, opacity: 0.3 });
  tl.to(both, { rotation: aRest, duration: 0.95, ease: "power2.inOut" }, 8.35);
  tl.fromTo(arm, { scale: 1.035 }, { scale: 1, duration: 0.4, ease: "power2.in", immediateRender: true }, 9.29);
  tl.to(armShadow, { x: -7, y: 9, opacity: 0.55, duration: 0.4, ease: "power2.in" }, 9.29);
  tl.to(both, { rotation: aRest + 0.9, duration: 2.3, ease: "none" }, 9.69);
  tl.to(arm, { scale: 1.035, duration: 0.2 }, 11.99); tl.to(armShadow, { x: -34, y: 44, opacity: 0.3, duration: 0.2 }, 11.99);
  tl.to(both, { rotation: aOff, duration: 0.45, ease: "power2.in" }, 12.05);
  tl.to(rig, { opacity: 0, duration: 0.35 }, 12.25);
  tag(eb.c2, 7.90); say(c2, 8.2); say(c2b, 10);
  hush([eb.c2, c2, c2b], 12.1);
  const k = cs / L.disc[2];
  tl.to(deck.wrap, { x: cx - (L.disc[0] + L.disc[2] / 2), y: cy - (L.disc[1] + L.disc[2] / 2), scale: k, duration: 0.9, ease: "power3.inOut" }, 12.2);
  tl.set(deck.wrap, { opacity: 0 }, 13.1);

  // 0:12 The clues
  gsap.set(core.wrap, { opacity: 0 }); tl.set(core.wrap, { opacity: 1 }, 13.1);
  spin(core.disc, 13.1, 9);
  gsap.set(rings, { opacity: 0 });
  covers.forEach(({ c, dx, dy, rot }, i) => tl.fromTo(c, { opacity: 0, scale: 0.2, x: -dx * 200, y: -dy * 200, rotation: 0 }, { opacity: 1, scale: 1, x: 0, y: 0, rotation: rot, duration: 0.8, ease: "back.out(1.4)", immediateRender: true }, 12.9 + i * 0.012));
  tag(eb.c3, 12.60); say(c3, 12.9);
  // On the phone the words sit under the covers, so there they leave sideways and up.
  const order = [...covers].sort((a, b) => a.out - b.out);
  clues.forEach((c, i) => {
    const at = 14.375 + i * 1.25;
    show(c, at, { x: -40 }, { x: 0, duration: 0.45 });
    tl.fromTo(c.querySelector(".cd"), { scale: 0 }, { scale: 1, duration: 0.5, ease: "back.out(3)", immediateRender: true }, at);
    tl.fromTo(rings[i], { opacity: 0.9, scale: 1 }, { opacity: 0, scale: 2.7, duration: 1.1, ease: "power2.out", immediateRender: false }, at);
    order.slice(i * (N / 5), (i + 1) * (N / 5)).forEach(({ c, dx, dy, rot }, j) =>
      tl.to(c, { x: tall ? (dx < 0 ? -700 : 700) : dx * 420, y: tall ? Math.min(0, dy) * 420 - 60 : dy * 420 + 160, rotation: rot * 4, opacity: 0, scale: 0.7, duration: 0.85, ease: "power2.in" }, at + 0.05 + j * 0.03));
  });
  // The fifth song settles it: the sleeve lands on beat 44 of the film, where the music lifts.
  gsap.set(hero, { ...heroAt([cx - cs / 2, cy - cs / 2, cs]), opacity: 0 });
  tl.fromTo(hero, { x: cx - cs / 2 - cs * 0.9 }, { x: cx - cs / 2, duration: 0.45, ease: "power2.in", immediateRender: false }, 19.57);
  tl.to(hero, { opacity: 1, duration: 0.2 }, 19.57);
  hush([eb.c3, c3, ...clues], 22.0);

  // 0:22 The hunch
  const T4 = L.tv, h4 = heroOn(T4), z = 2.2;
  tl.set(core.wrap, { opacity: 0 }, 22.5);
  tl.to(hero, { ...h4, duration: 1.2, ease: "power3.inOut" }, 22.4);
  tl.fromTo(tv, { opacity: 0 }, { opacity: 1, duration: 0.7, immediateRender: true }, 22.7);
  tl.fromTo(tv, { x: h4.x - 120 * h4.scaleX * z, y: h4.y - 150 * h4.scaleX * z, scale: h4.scaleX * z }, { ...tvAt(T4), duration: 0.95, ease: "power3.out", immediateRender: true }, 22.65);
  spin(tvDisc.disc, 22.5, 7.5);
  show(tvDisc.wrap, 23.45, { x: -180 }, { x: 0, duration: 0.8 });
  show(now, 23.6, { x: 40 }, { x: 0 });
  show(now.querySelector(".offer"), 25, { y: 20 }, { y: 0 });
  tl.fromTo(now.querySelector(".b"), { scale: 1 }, { scale: 1.06, duration: 0.3, yoyo: true, repeat: 3, ease: "sine.inOut", immediateRender: false }, 25.6);
  tl.to(now.querySelector(".dot"), { opacity: 0.3, duration: 0.625, yoyo: true, repeat: 9, ease: "sine.inOut" }, 23.75);
  tag(eb.c4, 22.70); say(c4, 23.8); say(c4b, 26.4);
  hush([eb.c4, c4, c4b], 29.7);

  // 0:30 The question. The record has ended.
  tl.to(now, { opacity: 0, duration: 0.4 }, 29.9);
  if (tall) {
    const h5 = heroAt(L.ask);
    tl.to(hero, { ...h5, duration: 1.1, ease: "power3.inOut" }, 30.2);
    tl.to(tv, { x: h5.x - 120 * h5.scaleX, y: h5.y - 150 * h5.scaleX, scale: h5.scaleX, duration: 1.1, ease: "power3.inOut" }, 30.2);
    tl.to(tv, { opacity: 0, duration: 0.5 }, 30.7);
  } else {
    tl.to(hero, { ...heroOn(L.tv5), duration: 1.1, ease: "power3.inOut" }, 30.2);
    tl.to(tv, { ...tvAt(L.tv5), duration: 1.1, ease: "power3.inOut" }, 30.2);
    tl.to(tvDisc.wrap, { x: -100, duration: 0.9, ease: "power2.inOut" }, 30.2);
  }
  show(ask, 31.1, { y: 30 }, { y: 0 });
  const said = c5.querySelectorAll(".w");
  tag(eb.c5, 30.70);
  tl.fromTo([...said].slice(0, 4), { opacity: 0, y: 34 }, { opacity: 1, y: 0, duration: 0.6, stagger: 0.09, ease: "power3.out", immediateRender: true }, 31.0);
  tl.fromTo([...said].slice(4), { opacity: 0, y: 34 }, { opacity: 1, y: 0, duration: 0.6, stagger: 0.12, ease: "power3.out", immediateRender: true }, 33.6);
  tl.fromTo(remote, { y: tall ? 460 : 900, opacity: 0 }, { y: 0, opacity: 1, duration: 1, ease: "power3.out", immediateRender: true }, 32.2);
  tl.fromTo(btn, { backgroundColor: "#37315a" }, { backgroundColor: "#c4b5fd", duration: 0.45, yoyo: true, repeat: 1, immediateRender: false }, 33.9);

  // 0:35 One press
  tl.to([btn, addIt], { scale: 0.86, duration: 0.09, yoyo: true, repeat: 1 }, 34.93);
  tl.to(remote, { scale: 0.985, duration: 0.09, yoyo: true, repeat: 1 }, 34.93);
  tl.set(btn, { backgroundColor: "#ffffff" }, 35);
  gsap.set(pulses, { opacity: 0 });
  pulses.forEach((p, i) => tl.fromTo(p, { opacity: 1, scale: 1 }, { opacity: 0, scale: 7, duration: 0.9, ease: "power2.out", immediateRender: false }, 35 + i * 0.14));
  hush([eb.c5, c5, remote, ask], 35.45, 0.4);
  if (!tall) tl.to(tv, { opacity: 0, scale: (L.tv5[2] / 1920) * 0.94, duration: 0.5, ease: "power2.in" }, 35.45);

  // The record leaves the screen, and drops into the gap. The press has already added it.
  tag(eb.rec, 35.75);
  const lift = [slot.x + slot.w / 2 - 140, L.lift, 280];
  tl.to(hero, { ...heroAt(lift), duration: 0.95, ease: "power3.inOut" }, 35.35);
  tl.set(shelf, { scale: 1, y: 160 }, 35.4);
  tl.to(shelf, { opacity: 1, y: 0, duration: 0.8, ease: "power3.out" }, 35.6);
  tl.set(gap, { opacity: 0.9 }, 35.4);
  tl.to(hero, { x: slot.x, scaleX: slot.w / 620, scaleY: slot.h / 620, y: lift[1] + 40, duration: 0.6, ease: "power2.inOut" }, 36.4);
  tl.to(hero, { y: slot.y, duration: 0.42, ease: "power3.in" }, 37.08);
  tl.set(gap, { opacity: 0 }, 37.5);
  tl.fromTo(flash, { opacity: 1, scale: 0.4 }, { opacity: 0, scale: 2.4, duration: 1.4, ease: "power2.out", immediateRender: false }, 37.5);
  tl.to(shelf, { y: 9, duration: 0.07, yoyo: true, repeat: 1 }, 37.5);
  records.filter((s) => +s.dataset.near > 0).forEach((s) => tl.fromTo(s, { y: 0 }, { y: -26, duration: 0.14, yoyo: true, repeat: 1, ease: "power2.out", immediateRender: false }, 37.52));
  show(rec, 37.5, { scale: 0.8 }, { scale: 1, duration: 0.7, ease: "back.out(1.8)" });
  hush([eb.rec, rec], 42.1);

  // 0:42 The surprise
  tl.to(shelf, { opacity: 0, duration: 0.6 }, 42.3);
  tl.to(hero, { ...heroAt(L.big), duration: 1.2, ease: "power3.inOut" }, 42.3);
  tag(eb.c7, 42.80); say(c7, 43.1); say(c7b, 44.4);
  tl.fromTo(thread, { scaleY: 0 }, { scaleY: 1, duration: 1.875, ease: "none", immediateRender: true }, 45);
  nights.forEach((n, i) => {
    show(n, 45 + i * 0.625, { x: 30 }, { x: 0, duration: 0.45 });
    tl.fromTo(n.querySelector(".nd"), { scale: 0 }, { scale: 1, duration: 0.5, ease: "back.out(3)", immediateRender: true }, 45 + i * 0.625);
  });
  hush([eb.c7, c7, c7b, thread, ...nights], 49.7);
  tl.to(hero, { x: W / 2, y: H / 2, scaleX: 0.01, scaleY: 0.01, duration: 0.75, ease: "power3.in" }, 49.6);
  tl.set(hero, { opacity: 0 }, 50.35);

  window.__timelines = window.__timelines || {};
  const film = gsap.timeline({ paused: true });
  const bpm = +root.dataset.bpm || 112;
  tl.paused(false).timeScale(bpm / 96);
  const BEAT = 60 / bpm, OPEN = 12 * BEAT;
  film.add(tl, OPEN);
  const up = (nodes, at, gap) => film.fromTo(nodes, { opacity: 0, y: 34 }, { opacity: 1, y: 0, duration: 0.6, ease: "power3.out", stagger: gap, immediateRender: true }, at);
  const sayName = (node, at, until) => {
    up(node.querySelectorAll(".w"), at + 0.15, 0.12); spinMark(node, at, until);
  };
  const spinMark = (node, at, until) => {
    if (node.querySelector(".mk")) film.fromTo(node.querySelector(".mk"), { opacity: 0, scale: 0.4 }, { opacity: 1, scale: 1, duration: 0.6, ease: "back.out(1.6)", immediateRender: true }, at);
    film.fromTo(node.querySelector(".mr"), { rotation: 0, svgOrigin: "0 0" }, { rotation: 200 * (until - at), svgOrigin: "0 0", duration: until - at, ease: "none" }, at);
    film.fromTo(node.querySelector(".md"), { scale: 1, svgOrigin: "0 0" }, { scale: 1.25, svgOrigin: "0 0", duration: BEAT / 2, repeat: 2 * Math.floor((until - at) / BEAT) - 3, yoyo: true, ease: "sine.inOut" }, at + BEAT);
  };
  const tagIn = (node, at) => film.fromTo(node, { opacity: 0 }, { opacity: 1, duration: 0.4, ease: "none", immediateRender: true }, at);
  tagIn(eb.open, 0); up(c0.querySelectorAll(".w"), 0.25, 0.12); spinMark(on0, 0, OPEN); up(c0b.querySelectorAll(".w"), 1.1, 0.08);
  film.fromTo(deck0.wrap, { opacity: 0, scale: 0.9 }, { opacity: 1, scale: 1, duration: 0.7, ease: "power3.out", immediateRender: true }, 0.05);
  film.fromTo(deck0.disc, { rotation: 0 }, { rotation: 200 * OPEN, duration: OPEN, ease: "none", immediateRender: true }, 0);
  film.fromTo(tv0, { opacity: 0, scale: (tw0 / 1920) * 0.94 }, { opacity: 1, scale: tw0 / 1920, duration: 0.7, ease: "power3.out", immediateRender: true }, 2 * BEAT);
  film.fromTo(on0, { opacity: 0 }, { opacity: 1, duration: 0.3, immediateRender: true }, 2 * BEAT);
  for (let i = 0; i < 4; i++) film.fromTo(on0.querySelector(".hum"), { attr: { r: 46 }, opacity: 0.55 }, { attr: { r: 84 }, opacity: 0, duration: 0.95, ease: "power1.out", immediateRender: i === 0 }, (4 + i * 2) * BEAT);
  film.to([intro, eb.open, c0, c0b], { opacity: 0, duration: 0.5, ease: "power1.in" }, OPEN - 0.6);
  film.fromTo(shelf, { opacity: 0 }, { opacity: 1, duration: 0.4, immediateRender: true }, OPEN - 0.1);

  // The close, from beat 92: the same shot as the Now Spinning film's.
  const END = +root.dataset.duration, C = 92 * BEAT;
  gsap.set(sky, { opacity: 0.34 });
  film.fromTo(sky.querySelectorAll(".st"), { x: (i) => rcx - pts[i][0], y: (i) => rcy - pts[i][1], opacity: 0 }, { x: 0, y: 0, opacity: 1, duration: 1.5, ease: "power3.out", stagger: { amount: 0.3 }, immediateRender: true }, C + 0.1);
  film.fromTo(sky.querySelectorAll(".ln"), { opacity: 0 }, { opacity: 1, duration: 1.2, stagger: { amount: 0.8 }, immediateRender: true }, C + 1.2);
  film.fromTo(ring.querySelectorAll("path"), { strokeDashoffset: 1050 }, { strokeDashoffset: 0, duration: 1.4, ease: "power2.out", immediateRender: true }, C);
  film.fromTo(ring.querySelector(".rg"), { rotation: 0, svgOrigin: `${rcx} ${rcy}` }, { rotation: 57 * (END - C), svgOrigin: `${rcx} ${rcy}`, duration: END - C, ease: "none", immediateRender: true }, C);
  tagIn(eb.close, C); sayName(bye, C + 0.2, END); up(c8.querySelectorAll(".w"), C + 1.2, 0.1);
  film.fromTo(credit, { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.8, ease: "power3.out", immediateRender: true }, C + 2.2);
  window.__timelines[root.dataset.compositionId] = film;
})();
