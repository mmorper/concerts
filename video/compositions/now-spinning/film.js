/* "Now Spinning": one film, two shapes. Every position comes from the layout for the shape (L);
   every time is shared, in seconds at 120 bpm, so each half second is a beat. The page's data-bpm plays it at the song's tempo. */
(() => {
  const root = document.getElementById("root");
  const W = +root.dataset.width, H = +root.dataset.height, tall = H > W;
  const L = tall
    ? {
        ask: [80, 226, 960, 104, "left"], when0: [80, 586, 920, 54, "left"], title: [80, 226, 960, 112, "left"], line: [80, 365, 920, 50, "left"], tv0: [130, 590, 820], disc0: [499, 1335, 215], solo: [483, 1090, 300],
        disc: [466, 1080, 380], cap1: [80, 230, 920, 150, "left"],
        disc2: [0, 1540, 560], amp: 150, wavy: 0.058, flow: 230, ticks: [80, 790, 920], cap2: [80, 300, 940, 112, "left"],
        cap3: [80, 300, 920, 92, "left"], cloud: [60, 1090, 960, 330], name: [70, 960, 940], artist: [0, 1210, 1080, 58, "center"],
        cap4: [80, 230, 940, 80, "left"], axis: 1410, col: 24,
        year: [70, 700, 330], when: [80, 1175, 56], base: 1120,
        photo: [0, 0, 1080, 1920], fade: "linear-gradient(#000 60%,transparent 96%)", year2: [70, 980, 330], when2: [80, 1452, 56], cap6: [80, 1536, 920, 62, "left"], base2: 1400,
        tv: [40, 700, 1000], push: [-928, 700, 2040], art: [308, 236, 464], cap7: [80, 230, 920, 88, "left"], cap7b: [80, 450, 920, 50, "left"],
        ring: [540, 860, 490], close: [0, 765, 1080, 108, "center"], bye: [0, 915, 1080, 46, "center"], credit: [1070, 32],
        from1: [80, 690], from2: [80, 970], eb: [34, 66],
      }
    : {
        ask: [0, 128, 1920, 80, "center"], when0: [0, 262, 1920, 52, "center"], title: [0, 104, 1920, 116, "center"], line: [0, 262, 1920, 50, "center"], tv0: [960, 420, 800], disc0: [470, 675, 250], solo: [908, 690, 268],
        disc: [1215, 545, 430], cap1: [110, 390, 620, 126, "left"],
        disc2: [60, 1160, 620], amp: 160, wavy: 0.046, flow: 330, ticks: [560, 940, 1240], cap2: [760, 150, 1100, 100, "left"],
        cap3: [120, 130, 1100, 112, "left"], cloud: [120, 730, 1680, 300], name: [360, 440, 1200], artist: [0, 740, 1920, 54, "center"],
        cap4: [120, 130, 1740, 80, "left"], axis: 850, col: 34,
        year: [220, 290, 420], when: [350, 905, 48], base: 860,
        photo: [670, 0, 1250, 1080], fade: "linear-gradient(90deg,transparent,#000 46%)", year2: [120, 330, 330], when2: [350, 905, 48], cap6: [120, 170, 620, 62, "left"], base2: 860,
        tv: [330, 50, 1260], push: [270, 0, 1380], cap7: [0, 874, 1920, 66, "center"], cap7b: [0, 972, 1920, 44, "center"],
        ring: [960, 540, 460], close: [0, 428, 1920, 100, "center"], bye: [0, 574, 1920, 44, "center"], credit: [718, 30],
        from1: [236, 316], from2: [120, 100], eb: [30, 56],
      };
  // The social version is the phone shape with its words moved: Instagram's own buttons and caption cover the top 14%,
  // the bottom 35% and 6% at each side (Meta's figures), so everything to read stays within x 65 to 1015, y 269 to 1248,
  // and left of x 930 low down, where the like and share buttons sit. Pictures may run outside.
  const social = root.dataset.shape === "social";
  if (social) Object.assign(L, {
    ask: [80, 342, 900, 100, "left"], when0: [80, 686, 900, 54, "left"], title: [80, 342, 900, 108, "left"], line: [80, 478, 900, 50, "left"], tv0: [190, 670, 700], disc0: [504, 1300, 190], solo: [497, 1080, 225],
    disc: [475, 1075, 340], cap1: [80, 342, 900, 140, "left"],
    disc2: [0, 1500, 560], ticks: [80, 770, 900], cap2: [80, 342, 900, 104, "left"],
    cap3: [80, 342, 900, 90, "left"], cloud: [60, 920, 960, 330], name: [80, 800, 860], artist: [0, 1030, 1080, 58, "center"],
    cap4: [80, 342, 900, 76, "left"], axis: 1130,
    year: [70, 670, 330], when: [80, 1145, 56], base: 1090, from1: [80, 660],
    photo: [0, -200, 1080, 1920], year2: [70, 718, 270], when2: [80, 1096, 50], cap6: [80, 1168, 850, 56, "left"], base2: 1062, from2: [80, 695],
    tv: [70, 725, 940], push: [-929, 360, 2130], art: [775, 402, 225], cap7: [80, 342, 900, 88, "left"], cap7b: [80, 554, 900, 48, "left"],
  });
  const V = "#c4b5fd", PINK = "#f472b6", PALE = "#e9e2ff";

  // ── Building blocks ────────────────────────────────────────────────────────────
  const rng = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const el = (parent, css, html = "", cls = "") => { const d = document.createElement("div"); d.style.cssText = css; d.className = cls; d.innerHTML = html; parent.appendChild(d); return d; };
  const box = (x, y, w, h) => `left:${x}px;top:${y}px;width:${w}px;height:${h}px;`;
  const words = ([x, y, w, size, align], text, cls = "h") =>
    el(root, `left:${x}px;top:${y}px;width:${w}px;font-size:${size}px;text-align:${align};`, text.split("\n").map((l) => l.split(" ").map((t) => `<span class="w">${t}</span>`).join(" ")).join("<br>"), cls);
  // The eyebrow: a small label above the main words saying where we are, so any paused frame makes sense by itself.
  // The same in both films. Over a photo it gets a dark ground (.tag).
  const eyebrow = ([x, y, w, , align], text) => el(root, `left:${x}px;top:${y - L.eb[1]}px;width:${w}px;font-size:${L.eb[0]}px;text-align:${align};white-space:nowrap`, text, "k");
  const svg = (parent, inner) => { const d = el(parent, "inset:0", `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="overflow:visible">${inner}</svg>`); return d; };
  // The thread: one glowing line that runs through the whole film. GSAP rounds dash offsets to whole numbers, so a line
  // counts as 1000 long; at 1 it would jump from nothing to complete.
  const thread = (cls, d, w = 5) => [[w * 5, 0.13, V], [w * 2.4, 0.26, V], [w, 1, PALE]].map(([sw, o, c]) => `<path class="${cls}" pathLength="1000" d="${d}" fill="none" stroke="${c}" stroke-width="${sw}" stroke-opacity="${o}" stroke-linecap="round" stroke-dasharray="1000 1100"/>`).join("");

  // The Now Spinning name: a turning record with the TV app's pink dot at its centre, then the words. The pink dot
  // belongs to Now Spinning only.
  const lockup = ([x, y, w, size, align]) => el(root, `left:${x}px;top:${y}px;width:${w}px;font-size:${size}px;text-align:${align};white-space:nowrap`,
    `<span class="mk"><svg viewBox="-50 -50 100 100"><circle class="mr" r="44" fill="none" stroke="${V}" stroke-width="7" stroke-linecap="round" pathLength="100" stroke-dasharray="82 18"/><circle class="md" r="13" fill="${PINK}"/></svg></span><span class="w">Now</span> <span class="w">Spinning</span>`, "h");
  const onPhoto = ([x, y], text) => el(root, `left:${x}px;top:${y}px;font-size:${L.eb[0]}px;white-space:nowrap`, text, "k tag");

  // ── The set, back to front ─────────────────────────────────────────────────────
  const glow = el(root, `left:${W * -0.25}px;top:${H * -0.2}px;width:${W * 1.5}px;height:${H}px;background:radial-gradient(closest-side,rgba(140,122,224,.34),transparent)`);

  // The closing constellation, shared with "The missing record".
  const starR = rng(11), [rcx, rcy, rr] = L.ring;
  const pts = Array.from({ length: 96 }, () => [starR() * W, starR() * H, 4 + starR() * 15, ["#6366f1", "#c084fc", "#f472b6"][Math.floor(starR() * 3)]]).filter((p) => Math.hypot(p[0] - rcx, p[1] - rcy) > rr + 34);
  const near = (p) => pts.filter((q) => q !== p).sort((a, b) => (a[0] - p[0]) ** 2 + (a[1] - p[1]) ** 2 - (b[0] - p[0]) ** 2 - (b[1] - p[1]) ** 2).slice(0, 2).filter((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 330);
  const sky = svg(root, pts.map((p) => near(p).map((q) => `<line class="ln" x1="${p[0]}" y1="${p[1]}" x2="${q[0]}" y2="${q[1]}" stroke="#6366f1" stroke-width="2" stroke-opacity=".5"/>`).join("")).join("") + pts.map((p) => `<circle class="st" cx="${p[0]}" cy="${p[1]}" r="${p[2]}" fill="${p[3]}"/>`).join(""));

  // The record. The lit groove sits still under the needle while the record turns.
  // LAND is where the needle meets the groove, given the arm below; the played groove trails away from it.
  const [dx, dy, dr] = L.disc, G = 0.8, LAND = -0.032;
  // The opening's turntable is drawn on the record's own 1000-unit grid, so it can sit under it at any size.
  const plinth = el(root, "left:0;top:0;width:1000px;height:1000px;transform-origin:500px 500px", `<div style="left:-60px;top:-70px;width:1310px;height:1140px;border-radius:56px;background:linear-gradient(160deg,#4a4470,#272243 60%,#1d1936);box-shadow:0 60px 160px rgba(0,0,0,.55),inset 0 3px 0 rgba(255,255,255,.16)"></div><div style="left:1035px;top:5px;width:170px;height:170px;border-radius:50%;background:#1a1730;box-shadow:inset 0 0 0 10px #3a3560"></div>`);
  const deck = el(root, `left:0;top:0;width:1000px;height:1000px;transform-origin:500px 500px`);
  el(deck, "inset:0;border-radius:50%;box-shadow:0 30px 90px rgba(0,0,0,.6)");
  const grooves = Array.from({ length: 58 }, (_, i) => `<circle cx="500" cy="500" r="${186 + i * 5.3}" fill="none" stroke="#24232c" stroke-width="1.3"/>`).join("");
  const disc = el(deck, "inset:0;border-radius:50%", `<svg style="inset:0" width="1000" height="1000"><circle cx="500" cy="500" r="500" fill="#101012"/>${grooves}<circle cx="500" cy="500" r="184" fill="#0d0d0f"/><circle cx="500" cy="500" r="168" fill="hsl(255,52%,52%)"/><circle cx="500" cy="500" r="122" fill="none" stroke="#fff" stroke-opacity=".25" stroke-width="3"/><rect x="408" y="382" width="184" height="15" rx="7" fill="#fff" fill-opacity=".55"/><rect x="440" y="412" width="120" height="10" rx="5" fill="#fff" fill-opacity=".35"/><circle cx="500" cy="500" r="12" fill="#0b0918"/></svg>`);
  const sheen = el(deck, "inset:0;border-radius:50%;background:conic-gradient(from 30deg,transparent 0 12%,rgba(255,255,255,.12) 16%,transparent 22% 62%,rgba(255,255,255,.08) 66%,transparent 72%)");
  const R = 500 * G, arc = (a, b, r) => { let d = ""; for (let i = 0; i <= 60; i++) { const t = a + ((b - a) * i) / 60; d += `${i ? "L" : "M"}${(500 + r * Math.cos(t)).toFixed(1)} ${(500 + r * Math.sin(t)).toFixed(1)}`; } return d; };
  const lit = el(deck, "inset:0", `<svg width="1000" height="1000" style="overflow:visible">${thread("lit", arc(LAND, LAND + 1.7, R), 5)}</svg>`);
  // The arm pivots at the back right, hangs straight down off the record at 0 degrees and plays at PLAY degrees.
  const PLAY = 29, armAt = (css, body) => `<div style="left:1109px;top:90px;width:22px;height:420px;transform-origin:11px 0;border-radius:11px;${css}"><div style="left:-17px;bottom:-34px;width:56px;height:104px;border-radius:9px;${body}"></div></div>`;
  const arm0 = el(root, "left:0;top:0;width:1000px;height:1000px;transform-origin:500px 500px", armAt("background:#000;opacity:.42;filter:blur(9px)", "background:#000") + armAt("background:linear-gradient(90deg,#8f8aa6,#eceaf5 45%,#77728f)", "background:linear-gradient(90deg,#2a2640,#5a5482 50%,#221f36)"));
  const [shade, arm] = arm0.children;
  const deckAt = ([x, y, r]) => ({ x: x - 500, y: y - 500, scale: r / 500 });

  const needle = [dx + dr * G * Math.cos(LAND), dy + dr * G * Math.sin(LAND)];
  const spark = el(root, box(needle[0] - 90, needle[1] - 90, 180, 180) + `border-radius:50%;background:radial-gradient(closest-side,${PINK},rgba(244,114,182,.25) 40%,transparent)`);

  // The sound: it follows the record's groove in from the left, leaves it at the top and streams across to the right. The
  // line is worked out afresh for every moment, so it is already moving as it arrives and never stops until it breaks into dots.
  const wx0 = L.disc2[0], wr = L.disc2[2] * G, y0 = L.disc2[1] - wr, X0 = -30, IN = 6.5, OUT = 11.55, SWEEP = 0.7, CROSS = 3, SOFT = 220;
  const step = (u) => { u = Math.max(0, Math.min(1, u)); return u * u * (3 - 2 * u); };
  const headAt = (t) => X0 + ((W + SOFT * 2 - X0) * (t - IN)) / CROSS, tailAt = (t) => X0 - SOFT + ((W + SOFT - X0) * (t - OUT)) / SWEEP;
  const waveAt = (x, t) => {
    if (x < wx0) return L.disc2[1] - Math.sqrt(wr * wr - (x - wx0) ** 2);
    const u = (x - L.flow * (t - IN)) * L.wavy, swell = 0.66 + 0.34 * Math.sin(u * 0.21 + 0.6) * Math.cos(u * 0.083);
    return y0 + L.amp * swell * step((x - wx0) / 260) * step((headAt(t) - x) / (SOFT * 2)) * Math.sin(u + 1.1 * Math.sin(u * 0.37));
  };
  const lw = (4 * L.disc2[2]) / 500, wave = svg(root, [[lw * 4, 0.3, V, lw * 1.9], [lw * 1.8, 0.4, V, lw * 0.7], [lw, 1, PALE, 0]].map(([sw, o, c, b]) => `<path class="wave" d="" fill="none" stroke="${c}" stroke-width="${sw}" stroke-opacity="${o}" stroke-linejoin="round" stroke-linecap="round"${b ? ` style="filter:blur(${b.toFixed(1)}px)"` : ""}/>`).join(""));
  const lines = wave.querySelectorAll(".wave");
  const stream = { now: IN, get t() { return this.now; }, set t(t) {
    this.now = t; const h = headAt(t), k = tailAt(t), gone = t > OUT; let d = `M${X0} ${waveAt(X0, t).toFixed(2)}`;
    for (let x = X0 + 3; x < Math.max(X0 + 4, Math.min(W + 40, h)); x += 3) d += `L${x} ${waveAt(x, t).toFixed(2)}`;
    lines.forEach((n) => n.setAttribute("d", d));
    wave.style.maskImage = wave.style.webkitMaskImage = gone ? `linear-gradient(90deg,transparent ${k}px,#000 ${k + SOFT}px)` : `linear-gradient(90deg,#000 ${h - SOFT}px,transparent ${h}px)`;
  } };
  const [tx, ty, tw] = L.ticks;
  const ticks = Array.from({ length: 12 }, (_, i) => el(root, box(tx + (i * tw) / 11 - 8, ty, 16, 16) + `border-radius:50%;background:${PALE};box-shadow:0 0 26px ${V}`));

  // The dots: first the sound, then its fingerprint, then the song's name, then every concert.
  const { name, em, shows } = window.FILM, dotR = rng(84), N = name.length, SZ = 14;
  const [kx, ky, kw, kh] = L.cloud, [nx, ny, nw] = L.name;
  const hubs = Array.from({ length: 44 }, (_, i) => { const u = (i + 0.5) / 44; return [kx + u * kw, ky + (dotR() - 0.5) * kh * (0.4 + 0.6 * Math.sin(Math.PI * u)) * 1.5]; });
  let web = "";
  hubs.forEach((a, i) => { for (let j = i + 1; j < Math.min(44, i + 5); j++) if (dotR() < 0.42) web += `<line class="wb" x1="${a[0]}" y1="${a[1]}" x2="${hubs[j][0]}" y2="${hubs[j][1]}" stroke="${V}" stroke-width="2" stroke-opacity=".45"/>`; });
  const net = svg(root, web);
  const colX = (k) => (tall ? 90 + (k / 103) * (social ? 800 : 900) : 140 + (k / 103) * 1640), stepY = tall ? 34 : 34;
  const SHOW = shows.map(([d, k, n]) => [colX(k), L.axis - (n - 1) * stepY - 12]);
  const at = (d) => shows.findIndex((s) => s[0] === d);
  // Which dot becomes which concert: spread them across the name so the flight is even.
  const claim = new Map(); shows.forEach((_, i) => claim.set(Math.floor((i * N) / shows.length), i));
  const field = el(root, "inset:0");
  const dots = name.map(([u, v], i) => {
    const x = wx0 + 60 + ((i + 0.5) / N) * (W - wx0 - 60), hub = hubs[Math.floor(((i + 0.5) / N) * 44)], isHub = i % Math.floor(N / 44) === 0, a = dotR() * 6.283, r = isHub ? 0 : 12 + dotR() * 62, s = claim.get(i);
    return { n: el(field, `left:${-SZ / 2}px;top:${-SZ / 2}px;width:${SZ}px;height:${SZ}px;border-radius:50%;background:${PALE}`),
      at: OUT + ((x - X0 + SOFT / 2) / (W + SOFT - X0)) * SWEEP, x, print: [hub[0] + r * Math.cos(a), hub[1] + r * Math.sin(a)], size: isHub ? 2 : 0.35 + dotR() * 0.4, name: [nx + u * nw, ny + v * nw], show: s };
  });
  const title = el(root, `left:${nx}px;top:${ny}px;width:${nw + 60}px;font-size:${em * nw}px;line-height:1.333;letter-spacing:0;white-space:nowrap`, "Hold Me Now", "h");
  const artist = words(L.artist, "Thompson Twins", "i");
  const A = SHOW[at("1984-05-12")], M = SHOW[at("1985-11-02")], B = SHOW[at("2026-09-16")], top = social ? 730 : tall ? 640 : 330;
  const halo = [A, M, B].map(([x, y]) => el(root, box(x - 60, y - 60, 120, 120) + `border-radius:50%;background:radial-gradient(closest-side,#fff 0 22%,rgba(196,181,253,.55) 26%,transparent)`));
  // From the first night to the second, right beside it, and from there across to the third.
  const bow = (P, Q, h, u) => `M${P}C${P[0] + (Q[0] - P[0]) * u} ${h} ${Q[0] - (Q[0] - P[0]) * u} ${h} ${Q}`;
  const link = svg(root, thread("hop", bow(A, M, Math.min(A[1], M[1]) - 90, 0.05), 4) + thread("link", bow(M, B, top, 0.16), 4));
  const yr = [["1984", A[0], tall ? "left" : "center"], ["2026", B[0], tall ? "right" : "center"]].map(([t, x, al]) => el(root, `left:${tall ? (al === "left" ? 80 : social ? 610 : 700) : x - 150}px;top:${L.axis + 34}px;width:300px;text-align:${al};font-size:${tall ? 50 : 42}px;font-weight:600`, t));

  // 1984, 1985, the race, and Glasgow.
  const [px, py, pw, ph] = L.photo;
  // Irvine Meadows. The archive's photo is from its sponsor-banner years, so only the stage and crowd between the
  // banners show (from x, y in the photo, z times life size), tinted to read as a place remembered, not that night.
  const [mw, mh, mz, mx, my, mfade] = tall ? [1080, 1250, 2, 443, 112, "linear-gradient(#000 62%,transparent 98%)"] : [1250, 1080, 1.84, 374, 112, "linear-gradient(90deg,transparent,#000 50%)"];
  const meadows = el(root, box(tall ? 0 : 670, 0, mw, mh) + `overflow:hidden;-webkit-mask-image:${mfade};mask-image:${mfade};-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat`);
  const venue = el(meadows, "inset:0;isolation:isolate", `<div style="inset:0;background:url(photos/irvinemeadows-1.jpg) ${-mx * mz}px ${-my * mz}px/${1422 * mz}px ${800 * mz}px;filter:grayscale(1) contrast(1.15) brightness(.95)"></div><div style="inset:0;background:#8d7fc4;mix-blend-mode:color"></div><div style="inset:0;background:#a78bfa;mix-blend-mode:soft-light;opacity:.5"></div><div style="inset:0;background:linear-gradient(rgba(24,17,56,.1),rgba(24,17,56,.45))"></div>`);
  const frame = el(root, box(px, py, pw, ph) + `overflow:hidden;-webkit-mask-image:${L.fade};mask-image:${L.fade};-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat`);
  const photos = ["04", "06", "09", "10"].map((n, i) => el(frame, `inset:0;background:url(photos/2026-09-16-thompson-twins-${n}.jpg) 50% ${["42%", "20%", "30%", "38%"][i]}/cover`));
  if (tall) el(frame, "inset:0;background:linear-gradient(transparent 45%,rgba(24,17,56,.88) 74%)");
  const flash = el(root, "inset:0;background:radial-gradient(closest-side,#fff,rgba(196,181,253,.7) 45%,rgba(196,181,253,.2))");
  const big = el(root, `left:${L.year[0]}px;top:${L.year[1]}px;font-size:${L.year[2]}px;line-height:1.15;font-feature-settings:'lnum';white-space:nowrap`, "", "h");
  const years = Array.from({ length: 43 }, (_, i) => el(big, "left:0;top:0;opacity:0", String(1984 + i)));
  const when = el(root, `left:${L.when[0]}px;top:${L.when[1]}px;font-size:${L.when[2]}px;font-weight:600;white-space:nowrap`, "May 12 · Irvine Meadows");
  const whenB = el(root, when.style.cssText, "November 2 · Irvine Meadows");
  const when2 = el(root, `left:${L.when2[0]}px;top:${L.when2[1]}px;font-size:${L.when2[2]}px;font-weight:600;white-space:nowrap`, "September 16 · Glasgow");
  const base = svg(root, thread("base", `M-40 ${L.base}L${W + 40} ${L.base}`, 5));
  const bx = tall ? 130 : 300, bead = el(root, box(bx - 60, L.base - 60, 120, 120) + `border-radius:50%;background:radial-gradient(closest-side,#fff 0 30%,rgba(196,181,253,.45) 34% 78%,transparent 80%)`);
  const streakR = rng(5), streaks = Array.from({ length: 26 }, () => el(root, box(0, streakR() * H, 260 + streakR() * 620, 3 + streakR() * 4) + `border-radius:4px;background:linear-gradient(90deg,transparent,${V})`));

  // The TV: the app's own screen, shown a part at a time (tv/ comes from prepare.cjs).
  const tv = el(root, "left:0;top:0;width:1920px;height:1080px;transform-origin:0 0");
  el(tv, "inset:-22px;border-radius:22px;background:#050409;box-shadow:0 0 260px 50px rgba(124,92,230,.5)");
  const screen = el(tv, "inset:0;overflow:hidden;background:url(tv/bg.jpg) 0 0/1920px 1080px");
  const part = (x, y, w, h) => el(screen, box(x, y, w, h) + `background:url(tv/hold.jpg) ${-x}px ${-y}px/1920px 1080px`);
  const sleeve = part(20, 60, 860, 790), songP = part(900, 140, 1000, 320), rule = part(900, 460, 1000, 68), count = part(900, 528, 205, 300), story = part(1105, 528, 795, 145), nights = part(1105, 673, 795, 180), strip = part(60, 851, 1000, 200), brand = part(1500, 930, 400, 120);
  const thumb = [120, 874, 104, 130];

  // The opening, shared in shape with "The missing record": the everyday question first, then the name and what it does.
  const e00 = eyebrow(L.ask, "AT HOME, WITH A RECORD ON"), q0 = words(L.ask, "How many times have we heard this song\u00a0live?"), q1 = words(L.when0, "Between the two of\u00a0us.", "i");
  const e0 = eyebrow(L.title, "A PROJECT AT HOME");
  const c0 = words(L.title, "Now Spinning"), c00 = words(L.line, "When we play a record, the TV tells us if we\u2019ve heard that song\u00a0live.", "i");
  const [vx, vy, vw] = L.tv0, vh = (vw * 9) / 16, [ox, oy, or] = L.disc0;
  const tv0 = el(root, box(vx, vy, vw, vh), `<div style="inset:-12px;border-radius:14px;background:#050409"></div>`);
  // The first time we see the TV it shows only the Now Spinning mark. What it says about a record is kept for the end.
  const on0 = el(tv0, "inset:0;overflow:hidden;background:radial-gradient(circle at 50% 50%,#7c5ce6 0,#4c36a8 34%,#2a1c6b 68%,#1c1249 100%);box-shadow:0 0 150px 24px rgba(124,92,230,.5)",
    `<svg style="position:absolute;inset:0;width:100%;height:100%" viewBox="-160 -90 320 180"><circle class="hum" r="46" fill="none" stroke="${PALE}" stroke-width="1.6"/><circle r="46" fill="#c4b5fd" fill-opacity=".1"/><circle class="mr" r="40" fill="none" stroke="${PALE}" stroke-width="6.4" stroke-linecap="round" pathLength="100" stroke-dasharray="82 18" style="filter:drop-shadow(0 0 7px rgba(196,181,253,.9))"/><circle class="md" r="12" fill="${PINK}" style="filter:drop-shadow(0 0 6px rgba(244,114,182,.9))"/></svg>`);

  // The words.
  const c1 = words(L.cap1, "We put a record\u00a0on."), e1 = eyebrow(L.cap1, "HOW IT STARTS");
  const c2 = words(L.cap2, "Twelve seconds of the song is all it\u00a0takes."), e2 = eyebrow(L.cap2, "AS THE RECORD PLAYS");
  const c3 = words(L.cap3, "Now Spinning works out what\u2019s\u00a0playing."), e3 = eyebrow(L.cap3, "NAMING THE SONG");
  const c4 = words(L.cap4, "Every dot is a concert one or both of us went\u00a0to."), e4 = eyebrow(L.cap4, "LOOKING THROUGH OUR CONCERT ARCHIVE");
  const c6 = words(L.cap6, "Still playing it, 42\u00a0years\u00a0later.", "i");
  const c7 = words(L.cap7, "Three times, between the two of\u00a0us."), c7b = words(L.cap7b, "The TV shows each night, with photos from\u00a0Glasgow.", "i"), e7 = eyebrow(L.cap7, "ON THE LIVING ROOM TV");
  const ring = svg(root, `<g class="rg">${thread("ring", Array.from({ length: 121 }, (_, i) => { const t = -2.4 + (i / 120) * 5.6; return `${i ? "L" : "M"}${(rcx + rr * Math.cos(t)).toFixed(1)} ${(rcy + rr * Math.sin(t)).toFixed(1)}`; }).join(""), 4)}</g>`);
  const from1 = onPhoto(L.from1, "FIRST TIME HEARING IT LIVE"), from1b = onPhoto(L.from1, "SECOND TIME HEARING IT LIVE"), from2 = onPhoto(L.from2, "THIRD TIME HEARING IT LIVE");
  const bye = lockup(L.close), c9 = words(L.bye, "It comes on whenever we play a\u00a0record.", "i"), e9 = eyebrow(L.close, "MADE FOR OUR LIVING ROOM");
  const credit = el(root, `left:0;top:${L.credit[0]}px;width:${W}px;font-size:${L.credit[1]}px;text-align:center;line-height:1.6`, `Now Spinning, part of the Morperhaus Concert Archives<br><b style="font-weight:600;color:${V}">concerts.morperhaus.org</b>`);

  // ── The timeline ───────────────────────────────────────────────────────────────
  // film: the question (ASK seconds), the name, then tl, the story, whose own clock starts at OPEN.
  const ASK = 6, OPEN = 12, film = gsap.timeline({ paused: true }); let tl = film;
  const say = (node, at, gap = 0.09) => tl.fromTo(node.querySelectorAll(".w"), { opacity: 0, y: 34 }, { opacity: 1, y: 0, duration: 0.6, ease: "power3.out", stagger: gap, immediateRender: true }, at);
  const sayName = (node, at, until) => {
    say(node, at + 0.15, 0.12); spinMark(node, at, until);
  };
  const spinMark = (node, at, until) => {
    const beats = Math.floor((until - at) / 0.5) - 1;
    if (node.querySelector(".mk")) tl.fromTo(node.querySelector(".mk"), { opacity: 0, scale: 0.4 }, { opacity: 1, scale: 1, duration: 0.6, ease: "back.out(1.6)", immediateRender: true }, at);
    tl.fromTo(node.querySelector(".mr"), { rotation: 0, svgOrigin: "0 0" }, { rotation: 200 * (until - at), svgOrigin: "0 0", duration: until - at, ease: "none" }, at);
    tl.fromTo(node.querySelector(".md"), { scale: 1, svgOrigin: "0 0" }, { scale: 1.25, svgOrigin: "0 0", duration: 0.25, repeat: beats * 2 - 1, yoyo: true, ease: "sine.inOut" }, at + 0.5);
  };
  const show = (node, at, from = {}, to = {}) => tl.fromTo(node, { opacity: 0, ...from }, { opacity: 1, duration: 0.6, ease: "power3.out", immediateRender: true, ...to }, at);
  const hush = (nodes, at, d = 0.35) => tl.to(nodes, { opacity: 0, duration: d, ease: "power1.in" }, at);
  const draw = (scope, cls, at, d, ease = "none") => tl.fromTo(scope.querySelectorAll("." + cls), { strokeDashoffset: 1050 }, { strokeDashoffset: 0, duration: d, ease, immediateRender: true }, at);
  tl.fromTo(glow, { xPercent: -6 }, { xPercent: 6, duration: 71, ease: "sine.inOut" }, 0);
  gsap.set([spark, wave, ...streaks, ...photos.slice(1)], { opacity: 0 }); gsap.set(sky, { opacity: 0.34 });

  const label = (n, at) => tl.fromTo(n, { opacity: 0 }, { opacity: 1, duration: 0.4, ease: "none", immediateRender: true }, at);
  // 0:00 A record is playing, and somebody asks.
  tl.fromTo(disc, { rotation: -1200 }, { rotation: 200 * 19, duration: 25, ease: "none", immediateRender: true }, 0);
  tl.fromTo(sheen, { rotation: -3 }, { rotation: 3, duration: 0.9, repeat: 27, yoyo: true, ease: "sine.inOut" }, 0);
  label(e00, 0.1); say(q0, 0.35, 0.12); say(q1, 2.4, 0.12); hush([e00, q0, q1], ASK - 0.45);
  // 0:06 Now Spinning: the turntable makes room, and the TV comes in beside it and lights up.
  if (L.solo) tl.fromTo([plinth, deck, arm0], deckAt(L.solo), { ...deckAt(L.disc0), duration: 1.1, ease: "power3.inOut", immediateRender: true }, ASK - 0.35);
  else gsap.set([plinth, deck, arm0], deckAt(L.disc0));
  label(e0, ASK); say(c0, ASK + 0.15, 0.12); say(c00, ASK + 1.1, 0.07);
  show(tv0, ASK + 0.4, { x: tall ? 0 : 160 }, { x: 0, duration: 0.8 });
  show(on0, ASK + 0.4, {}, { duration: 0.3, ease: "sine.inOut" });
  spinMark(on0, ASK, ASK + 5.8);
  for (let i = 0; i < 5; i++) tl.fromTo(on0.querySelector(".hum"), { attr: { r: 46 }, opacity: 0.55 }, { attr: { r: 84 }, opacity: 0, duration: 0.95, ease: "power1.out", immediateRender: i === 0 }, ASK + 1 + i);
  hush([e0, c0, c00, tv0], ASK + 5.3, 0.4);
  // The arm lifts (its shadow falls away), goes back to its rest, and the same turntable moves up close.
  const DOWN = { x: -6, y: 9 }, UP = { x: -30, y: 44 };
  gsap.set([arm, shade], { rotation: PLAY }); gsap.set(shade, DOWN);
  tl.to(shade, { ...UP, duration: 0.3, ease: "power2.out" }, ASK + 4.9); tl.to(arm, { scale: 1.03, duration: 0.3, ease: "power2.out" }, ASK + 4.9);
  tl.to([arm, shade], { rotation: 0, duration: 0.8, ease: "power2.inOut" }, ASK + 5.15);
  tl.fromTo([plinth, deck, arm0], deckAt(L.disc0), { ...deckAt(L.disc), duration: 1, ease: "power3.inOut", immediateRender: false }, ASK + 5.4);

  tl = gsap.timeline(); film.add(tl, OPEN);

  // 0:00 Put a record on. The needle lands at 0:02, and the drums come in with it. (Times from here on are after the opening.)
  label(e1, 0.1); say(c1, 0.35, 0.13);
  tl.to([arm, shade], { rotation: PLAY, duration: 1, ease: "power2.inOut" }, 0.6);                    // across to the first groove…
  tl.to(arm, { scale: 1, duration: 0.35, ease: "power1.in" }, 1.65); tl.to(shade, { ...DOWN, duration: 0.35, ease: "power1.in" }, 1.65);  // …and down
  tl.fromTo(spark, { opacity: 1, scale: 2.4 }, { opacity: 0.85, scale: 0.55, duration: 0.7, ease: "power3.out", immediateRender: false }, 2);
  tl.to(spark, { scale: 0.75, duration: 0.25, repeat: 11, yoyo: true, ease: "sine.inOut" }, 2.75);
  draw(lit, "lit", 2, 3.6, "power1.inOut");

  // 0:06 Twelve seconds of the song: it streams out of the groove, a tick to the beat
  hush([e1, c1, spark], 5.5); hush([plinth, arm0], 5.35, 0.4); hush(lit, 5.6, 0.5);
  tl.to(deck, { ...deckAt(L.disc2), duration: 1.1, ease: "power3.inOut" }, 5.5);
  tl.set(wave, { opacity: 1 }, IN); tl.fromTo(stream, { t: IN }, { t: OUT + SWEEP + 0.1, duration: OUT + SWEEP + 0.1 - IN, ease: "none", immediateRender: true }, IN); tl.set(wave, { opacity: 0 }, OUT + SWEEP + 0.1);
  label(e2, 5.95); say(c2, 6.2);
  ticks.forEach((t, i) => { tl.fromTo(t, { opacity: 0, scale: 0.6 }, { opacity: 0.22, scale: 0.8, duration: 0.4, immediateRender: true }, 5.8 + i * 0.03); tl.fromTo(t, { scale: 2.2, opacity: 1 }, { scale: 1, opacity: 1, duration: 0.4, ease: "power2.out", immediateRender: false }, 6 + i * 0.5); });
  hush([e2, c2, ...ticks], 11.75, 0.3);

  // 0:12 The sound breaks into points: the song's fingerprint
  // The line lets go of the record and turns to dots from left to right, each one where the line was as it passed.
  dots.forEach((d) => gsap.set(d.n, { x: d.x, y: waveAt(d.x, d.at), scale: 0.4, opacity: 0 }));
  const nodes = dots.map((d) => d.n), by = (f) => (i) => f(dots[i]);
  dots.forEach((d) => { tl.to(d.n, { opacity: 1, duration: 0.15 }, d.at - 0.05); });
  tl.to(deck, { x: `-=${tall ? 700 : 800}`, y: "+=300", opacity: 0, duration: 0.9, ease: "power2.in" }, 11.6);
  dots.forEach((d) => { tl.to(d.n, { x: d.print[0], y: d.print[1], scale: d.size, duration: 1.1, ease: "power2.inOut" }, d.at + 0.08); });
  tl.fromTo(net.querySelectorAll(".wb"), { opacity: 0 }, { opacity: 1, duration: 0.4, stagger: { amount: 0.7 }, immediateRender: true }, 13);
  tl.fromTo(net, { scale: 1 }, { scale: 1.02, duration: 1.4 }, 13);
  label(e3, 12.05); say(c3, 12.3, 0.07);

  // 0:15 …and the points turn out to be a name
  hush(net, 14.2, 0.3); 
  tl.to(nodes, { x: by((d) => d.name[0]), y: by((d) => d.name[1]), scale: tall ? 0.5 : 0.62, duration: 0.72, ease: "power3.inOut", stagger: { amount: 0.1, from: "center" } }, 14.2);
  show(title, 14.95, {}, { duration: 0.25 }); tl.to(nodes, { opacity: 0, duration: 0.4 }, 15.05);
  tl.fromTo(title, { scale: 1.05, transformOrigin: "50% 50%" }, { scale: 1, duration: 0.8, ease: "power3.out", immediateRender: false }, 15);
  say(artist, 15.4);

  // 0:18 The points become every concert in the archive
  tl.to(nodes, { opacity: 1, duration: 0.15 }, 17.3); hush([e3, c3, title, artist], 17.4, 0.3);
  const kept = dots.filter((d) => d.show !== undefined), rest = dots.filter((d) => d.show === undefined);
  tl.to(rest.map((d) => d.n), { opacity: 0, y: "+=160", duration: 0.7, ease: "power2.in", stagger: { amount: 0.25 } }, 17.55);
  tl.to(kept.map((d) => d.n), { x: (i) => SHOW[kept[i].show][0], y: (i) => SHOW[kept[i].show][1], scale: social ? 0.85 : tall ? 0.95 : 1.25, duration: 1.1, ease: "power3.inOut", stagger: { amount: 0.6 } }, 17.5);
  tl.to(kept.map((d) => d.n), { backgroundColor: "#8b7fd0", opacity: 0.5, duration: 0.8 }, 19.4);
  label(e4, 18.05); say(c4, 18.3); yr.forEach((n) => show(n, 19.3));
  halo.forEach((h, i) => { tl.fromTo(h, { scale: 3, opacity: 0 }, { scale: tall ? 0.72 : 0.85, opacity: 1, duration: 0.55, ease: "power3.out", immediateRender: true }, 21 + i * 0.5); });
  draw(link, "hop", 21.15, 0.4, "power2.inOut"); draw(link, "link", 21.6, 0.75, "power2.inOut");

  // 0:24 1984
  hush([e4, c4, link, halo[1], halo[2], ...yr], 23.5, 0.35);
  tl.to(field, { opacity: 0, scale: 5, transformOrigin: `${A[0]}px ${A[1]}px`, duration: 0.75, ease: "power2.in" }, 23.35);
  tl.to(halo[0], { x: bx - A[0], y: L.base - A[1], scale: 1.1, duration: 0.7, ease: "power3.inOut" }, 23.4);
  hush(halo[0], 24, 0.15); show(bead, 23.95, {}, { duration: 0.15 });
  draw(base, "base", 23.9, 0.8, "power2.out");
  tl.fromTo(years[0], { opacity: 0, scale: 0.86, transformOrigin: "0% 60%" }, { opacity: 1, scale: 1, duration: 0.9, ease: "power3.out", immediateRender: true }, 24);
  tl.fromTo(meadows, { opacity: 0 }, { opacity: 1, duration: 1, ease: "power1.out", immediateRender: true }, 24);
  tl.fromTo(venue, { scale: 1.12 }, { scale: 1, duration: 6.5, ease: "none", immediateRender: true }, 24);
  label(from1, 24.1);
  show(when, 24.7, { x: 30 }, { x: 0 }); tl.fromTo(big, { x: 0 }, { x: 26, duration: 6, ease: "none" }, 24);

  // 0:27 1985: the same place a year and a half later
  hush([from1, when], 26.75, 0.2); tl.set(years[0], { opacity: 0 }, 27); tl.set(years[1], { opacity: 1 }, 27);
  tl.fromTo(bead, { scale: 1 }, { scale: 1.5, duration: 0.2, repeat: 1, yoyo: true, ease: "sine.inOut", immediateRender: false }, 27);
  label(from1b, 27); show(whenB, 27.1, { x: 30 }, { x: 0 });

  // The 1985 stop takes two seconds, so everything after it runs two seconds later than its times say.
  const STOP = 2; tl = gsap.timeline(); film.add(tl, OPEN + STOP);

  // 0:28 The years race by, faster and faster, into Glasgow
  hush([from1b, whenB], 27.7); hush(meadows, 27.9, 0.5); tl.to(big, { x: L.year2[0] - L.year[0], y: L.year2[1] - L.year[1], scale: L.year2[2] / L.year[2], transformOrigin: "0% 0%", duration: 2, ease: "power1.inOut" }, 28);
  years.forEach((n, i) => { if (i < 2) return; const at = 28 + 2 * Math.pow(i / 42, 0.62); tl.set(years[i - 1], { opacity: 0 }, at); tl.set(n, { opacity: 1 }, at); });
  streaks.forEach((s, i) => { const at = 28 + (i / 26) * 1.6; tl.set(s, { opacity: 0.8 }, at); tl.fromTo(s, { x: W + 100 }, { x: -1000, duration: 0.42, ease: "none", immediateRender: false }, at); tl.set(s, { opacity: 0 }, at + 0.42); });
  if (tall) tl.to([base, bead], { y: L.base2 - L.base, duration: 2, ease: "power1.inOut" }, 28);

  // 0:30 Same song
  tl.fromTo(flash, { opacity: 0 }, { opacity: 0.85, duration: 0.18, immediateRender: true }, 29.85); tl.to(flash, { opacity: 0, duration: 0.8, ease: "power2.out" }, 30.03);
  tl.fromTo(frame, { opacity: 0 }, { opacity: 1, duration: 0.08, immediateRender: true }, 29.98);
  photos.forEach((p, i) => { const at = [30, 33, 34, 35][i], d = [3, 1, 1, 2.3][i]; if (i) tl.set(p, { opacity: 1 }, at); tl.fromTo(p, { scale: i ? 1.1 : 1.14 }, { scale: 1.02, duration: d, ease: i ? "power2.out" : "power3.out", immediateRender: false }, at); });
  label(from2, 30.25); show(when2, 30.5, { x: 30 }, { x: 0 }); say(c6, 31, 0.12);

  // 0:37 It was on the TV all along
  const place = ([x, y, w]) => ({ x, y, scale: w / 1920 }), T = L.tv, k = T[2] / 1920;
  hush([years[42], from2, when2, c6, base, bead], 36.6, 0.3);
  tl.fromTo(tv, { ...place(T), opacity: 0 }, { opacity: 1, duration: 0.7, immediateRender: true }, 36.95);
  tl.set(frame, { zIndex: 5 }, 36.92);
  const fit = Math.max((thumb[2] * k) / pw, (thumb[3] * k) / ph), cx = (pw - (thumb[2] * k) / fit) / 2, cy = (ph - (thumb[3] * k) / fit) / 2;
  tl.fromTo(frame, { clipPath: `inset(0px 0px 0px ${tall ? 0 : 8}px)` }, { clipPath: `inset(${cy}px ${cx}px ${cy}px ${cx}px)`, duration: 1, ease: "power3.inOut", immediateRender: false }, 36.75);
  tl.to(frame, { x: T[0] + thumb[0] * k - px - cx * fit, y: T[1] + thumb[1] * k - py - cy * fit, scale: fit, transformOrigin: "0 0", duration: 1, ease: "power3.inOut" }, 36.75);
  hush(frame, 37.75, 0.25);
  show(strip, 37.65, {}, { duration: 0.3 }); show(brand, 38.2);
  show(sleeve, 38, { x: -60 }, { x: 0, duration: 0.7 }); show(songP, 38.5, { y: 20 }, { y: 0 }); show(rule, 39, {}, { duration: 0.4 });
  tl.fromTo(count, { opacity: 0, scale: 1.7, transformOrigin: "40% 40%" }, { opacity: 1, scale: 1, duration: 0.5, ease: "power3.out", immediateRender: true }, 39.5);
  show(story, 40, { x: 24 }, { x: 0 }); show(nights, 40.5, { x: 24 }, { x: 0 });
  label(e7, 37.65); say(c7, 37.9); say(c7b, 39.5, 0.07);
  tl.to(tv, { ...place(L.push), duration: 1.6, ease: "power2.inOut" }, tall ? 42.4 : 41);  // the phone waits until both lines have been read
  if (!tall) tl.to(tv, { scale: 1410 / 1920, x: 255, y: -4, duration: 4.2, ease: "none" }, 42.6);
  else {
    // The phone moves in on the words, so the sleeve steps out of the TV and sits above them.
    const [qx, qy, qw] = L.art, from = { x: T[0] + 120 * k, y: T[1] + 150 * k };
    const art = el(root, "left:0;top:0;width:620px;height:620px;transform-origin:0 0;box-shadow:0 30px 90px rgba(0,0,0,.5);background:url(tv/hold.jpg) -120px -150px/1920px 1080px");
    gsap.set(art, { opacity: 0 }); tl.set(art, { opacity: 1 }, 42.4); tl.set(sleeve, { opacity: 0 }, 42.42);
    tl.fromTo(art, { x: from.x, y: from.y, scale: k }, { x: qx, y: qy, scale: qw / 620, duration: 1.6, ease: "power2.inOut", immediateRender: true }, 42.4);
    tl.to(art, { opacity: 0, duration: 0.4, ease: "power2.in" }, 46.6);
    hush([c7, c7b, strip], 42.4, 0.4); tl.to(tv, { x: "-=10", duration: 2.6, ease: "none" }, 44); }

  // The answer holds, then goes.
  hush([e7, ...(tall ? [] : [c7, c7b])], 46.4); tl.to(tv, { opacity: 0, scale: "*=0.94", duration: 0.4, ease: "power2.in" }, 46.6);

  // 0:47 The close
  tl.fromTo(sky.querySelectorAll(".st"), { x: (i) => rcx - pts[i][0], y: (i) => rcy - pts[i][1], opacity: 0 }, { x: 0, y: 0, opacity: 1, duration: 1.5, ease: "power3.out", stagger: { amount: 0.3 }, immediateRender: true }, 46.9);
  tl.fromTo(sky.querySelectorAll(".ln"), { opacity: 0 }, { opacity: 1, duration: 1.2, stagger: { amount: 0.8 }, immediateRender: true }, 48);
  draw(ring, "ring", 46.95, 1.3, "power2.out");
  tl.fromTo(ring.querySelector(".rg"), { rotation: 0, svgOrigin: `${rcx} ${rcy}` }, { rotation: 480, svgOrigin: `${rcx} ${rcy}`, duration: 8.6, ease: "none", immediateRender: true }, 46.9);
  label(e9, 46.9); sayName(bye, 47, 55.5); say(c9, 48, 0.1); show(credit, 49, { y: 24 }, { y: 0, duration: 0.8 });

  window.__timelines = window.__timelines || {};
  // Every time above is written for 120 bpm. data-bpm plays the whole film at another song's speed, so cuts stay on its beats.
  const bpm = +root.dataset.bpm || 120, whole = bpm === 120 ? film : gsap.timeline({ paused: true }).add(film.paused(false).timeScale(bpm / 120), 0);
  window.__timelines[root.dataset.compositionId] = whole;
})();
