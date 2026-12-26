/* "Now Spinning": one film, two shapes. Every position comes from the layout for the shape (L);
   every time is shared, in seconds at 120 bpm, so each half second is a beat of audio/make-audio.py. */
(() => {
  const root = document.getElementById("root");
  const W = +root.dataset.width, H = +root.dataset.height, tall = H > W;
  const L = tall
    ? {
        disc: [540, 1290, 640], arm: [1010, 420], land: -1.2, cap1: [80, 230, 920, 150, "left"],
        disc2: [0, 1540, 560], wave: 1090, amp: 150, ticks: [80, 790, 920], cap2: [80, 300, 920, 118, "left"],
        cap3: [80, 300, 920, 118, "left"], cloud: [60, 1090, 960, 330], name: [70, 960, 940], artist: [0, 1210, 1080, 58, "center"],
        cap4: [80, 230, 920, 118, "left"], line: 1410, col: 24,
        year: [70, 700, 330], when: [80, 1175, 56], base: 1120,
        photo: [0, 0, 1080, 1920], fade: "linear-gradient(#000 60%,transparent 96%)", year2: [70, 980, 330], when2: [80, 1452, 56], cap6: [80, 1536, 920, 62, "left"], base2: 1400,
        tv: [40, 700, 1000], push: [-928, 330, 2040], cap7: [80, 250, 920, 118, "left"],
        cap8: [80, 190, 920, 104, "left"], three: [[295, 480, 490], [295, 875, 490], [295, 1270, 490]], lab: 48,
        ring: [540, 860, 490], close: [660, 104, 960],
      }
    : {
        disc: [1430, 700, 760], arm: [1950, -90], land: -1.98, cap1: [120, 150, 720, 138, "left"],
        disc2: [60, 1160, 620], wave: 660, amp: 160, ticks: [560, 940, 1240], cap2: [760, 150, 1060, 112, "left"],
        cap3: [120, 130, 1100, 112, "left"], cloud: [120, 730, 1680, 300], name: [360, 440, 1200], artist: [0, 740, 1920, 54, "center"],
        cap4: [120, 110, 1000, 112, "left"], line: 850, col: 34,
        year: [220, 290, 420], when: [350, 905, 48], base: 860,
        photo: [670, 0, 1250, 1080], fade: "linear-gradient(90deg,transparent,#000 46%)", year2: [120, 330, 330], when2: [350, 905, 48], cap6: [120, 170, 620, 62, "left"], base2: 860,
        tv: [330, 50, 1260], push: [150, -40, 1620], cap7: [0, 850, 1920, 96, "center"],
        cap8: [0, 130, 1920, 108, "center"], three: [[70, 420, 570], [675, 420, 570], [1280, 420, 570]], lab: 44,
        ring: [960, 540, 460], close: [350, 84, 610],
      };
  const V = "#c4b5fd", PINK = "#f472b6", PALE = "#e9e2ff";

  // ── Building blocks ────────────────────────────────────────────────────────────
  const rng = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const el = (parent, css, html = "", cls = "") => { const d = document.createElement("div"); d.style.cssText = css; d.className = cls; d.innerHTML = html; parent.appendChild(d); return d; };
  const box = (x, y, w, h) => `left:${x}px;top:${y}px;width:${w}px;height:${h}px;`;
  const words = ([x, y, w, size, align], text, cls = "h") =>
    el(root, `left:${x}px;top:${y}px;width:${w}px;font-size:${size}px;text-align:${align};`, text.split(" ").map((t) => `<span class="w">${t}</span>`).join(" "), cls);
  const svg = (parent, inner) => { const d = el(parent, "inset:0", `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="overflow:visible">${inner}</svg>`); return d; };
  // The thread: one glowing line that runs through the whole film.
  const thread = (cls, d, w = 5) => [[w * 5, 0.13, V], [w * 2.4, 0.26, V], [w, 1, PALE]].map(([sw, o, c]) => `<path class="${cls}" pathLength="1" d="${d}" fill="none" stroke="${c}" stroke-width="${sw}" stroke-opacity="${o}" stroke-linecap="round" stroke-dasharray="1 1.1"/>`).join("");

  // ── The set, back to front ─────────────────────────────────────────────────────
  const glow = el(root, `left:${W * -0.25}px;top:${H * -0.2}px;width:${W * 1.5}px;height:${H}px;background:radial-gradient(closest-side,rgba(140,122,224,.34),transparent)`);

  // The closing constellation, shared with "The missing record".
  const starR = rng(11), [rcx, rcy, rr] = L.ring;
  const pts = Array.from({ length: 96 }, () => [starR() * W, starR() * H, 4 + starR() * 15, ["#6366f1", "#c084fc", "#f472b6"][Math.floor(starR() * 3)]]).filter((p) => Math.hypot(p[0] - rcx, p[1] - rcy) > rr + 34);
  const near = (p) => pts.filter((q) => q !== p).sort((a, b) => (a[0] - p[0]) ** 2 + (a[1] - p[1]) ** 2 - (b[0] - p[0]) ** 2 - (b[1] - p[1]) ** 2).slice(0, 2).filter((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 330);
  const sky = svg(root, pts.map((p) => near(p).map((q) => `<line class="ln" x1="${p[0]}" y1="${p[1]}" x2="${q[0]}" y2="${q[1]}" stroke="#6366f1" stroke-width="2" stroke-opacity=".5"/>`).join("")).join("") + pts.map((p) => `<circle class="st" cx="${p[0]}" cy="${p[1]}" r="${p[2]}" fill="${p[3]}"/>`).join(""));

  // The record. The lit groove sits still under the needle while the record turns.
  const [dx, dy, dr] = L.disc, G = 0.8;
  const deck = el(root, `left:0;top:0;width:1000px;height:1000px;transform-origin:500px 500px`);
  el(deck, "inset:0;border-radius:50%;box-shadow:0 30px 90px rgba(0,0,0,.6)");
  const grooves = Array.from({ length: 58 }, (_, i) => `<circle cx="500" cy="500" r="${186 + i * 5.3}" fill="none" stroke="#24232c" stroke-width="1.3"/>`).join("");
  const disc = el(deck, "inset:0;border-radius:50%", `<svg style="inset:0" width="1000" height="1000"><circle cx="500" cy="500" r="500" fill="#101012"/>${grooves}<circle cx="500" cy="500" r="184" fill="#0d0d0f"/><circle cx="500" cy="500" r="168" fill="hsl(255,52%,52%)"/><circle cx="500" cy="500" r="122" fill="none" stroke="#fff" stroke-opacity=".25" stroke-width="3"/><rect x="408" y="382" width="184" height="15" rx="7" fill="#fff" fill-opacity=".55"/><rect x="440" y="412" width="120" height="10" rx="5" fill="#fff" fill-opacity=".35"/><circle cx="500" cy="500" r="12" fill="#0b0918"/></svg>`);
  const sheen = el(deck, "inset:0;border-radius:50%;background:conic-gradient(from 30deg,transparent 0 12%,rgba(255,255,255,.12) 16%,transparent 22% 62%,rgba(255,255,255,.08) 66%,transparent 72%)");
  const R = 500 * G, arc = (a, b, r) => { let d = ""; for (let i = 0; i <= 60; i++) { const t = a + ((b - a) * i) / 60; d += `${i ? "L" : "M"}${(500 + r * Math.cos(t)).toFixed(1)} ${(500 + r * Math.sin(t)).toFixed(1)}`; } return d; };
  const lit = el(deck, "inset:0", `<svg width="1000" height="1000" style="overflow:visible">${thread("lit", arc(L.land, L.land - 1.5, R), 3.4)}</svg>`);
  const lit2 = el(deck, "inset:0", `<svg width="1000" height="1000" style="overflow:visible">${thread("lit2", arc(-2.9, -Math.PI / 2, R), 4)}</svg>`);
  const deckAt = ([x, y, r]) => ({ x: x - 500, y: y - 500, scale: r / 500 });

  // The arm, swinging about its pivot. At rotation 0 the needle is on the groove.
  const needle = [dx + dr * G * Math.cos(L.land), dy + dr * G * Math.sin(L.land)], [ax, ay] = L.arm;
  const len = Math.hypot(needle[0] - ax, needle[1] - ay), ang = (Math.atan2(needle[1] - ay, needle[0] - ax) * 180) / Math.PI - 90;
  const armBase = el(root, `left:${ax}px;top:${ay}px;width:0;height:0;transform-origin:0 0;transform:rotate(${ang}deg)`);
  const arm = el(armBase, `left:-9px;top:0;width:18px;height:${len - 60}px;transform-origin:9px 0;background:linear-gradient(90deg,#8f8aa6,#eceaf5 45%,#77728f);border-radius:9px;box-shadow:-18px 26px 30px rgba(0,0,0,.45)`,
    `<div style="left:-15px;bottom:-44px;width:48px;height:104px;border-radius:8px;background:linear-gradient(90deg,#2a2640,#5a5482 50%,#221f36)"></div>`);
  const spark = el(root, box(needle[0] - 90, needle[1] - 90, 180, 180) + `border-radius:50%;background:radial-gradient(closest-side,${PINK},rgba(244,114,182,.25) 40%,transparent)`);

  // The sound: the groove unrolled.
  const wx0 = L.disc2[0], y0 = L.wave, wx1 = W + 40;
  let wd = `M${wx0} ${y0}`; const waveAt = (x) => { const u = Math.max(0, (x - wx0) / (wx1 - wx0)), e = Math.min(1, u * 5) * (0.4 + 0.6 * Math.abs(Math.sin(u * 15))); return y0 + L.amp * e * Math.sin(x * (tall ? 0.15 : 0.1) + Math.sin(x * 0.023) * 3); };
  for (let x = wx0 + 3; x <= wx1; x += 3) wd += `L${x} ${waveAt(x).toFixed(1)}`;
  const wave = svg(root, thread("wave", wd, 5));
  const [tx, ty, tw] = L.ticks;
  const ticks = Array.from({ length: 12 }, (_, i) => el(root, box(tx + (i * tw) / 11 - 8, ty, 16, 16) + `border-radius:50%;background:${PALE};box-shadow:0 0 26px ${V}`));

  // The dots: first the sound, then its fingerprint, then the song's name, then every concert.
  const { name, em, shows } = window.FILM, dotR = rng(84), N = name.length, SZ = 14;
  const [kx, ky, kw, kh] = L.cloud, [nx, ny, nw] = L.name;
  const hubs = Array.from({ length: 44 }, (_, i) => { const u = (i + 0.5) / 44; return [kx + u * kw, ky + (dotR() - 0.5) * kh * (0.4 + 0.6 * Math.sin(Math.PI * u)) * 1.5]; });
  let web = "";
  hubs.forEach((a, i) => { for (let j = i + 1; j < Math.min(44, i + 5); j++) if (dotR() < 0.42) web += `<line class="wb" x1="${a[0]}" y1="${a[1]}" x2="${hubs[j][0]}" y2="${hubs[j][1]}" stroke="${V}" stroke-width="2" stroke-opacity=".45"/>`; });
  const net = svg(root, web);
  const colX = (k) => (tall ? 90 + (k / 103) * 900 : 140 + (k / 103) * 1640), stepY = tall ? 34 : 34;
  const SHOW = shows.map(([d, k, n]) => [colX(k), L.line - (n - 1) * stepY - 12]);
  const first = shows.findIndex((s) => s[0] === "1984-05-12"), last = shows.findIndex((s) => s[0] === "2026-09-16");
  // Which dot becomes which concert: spread them across the name so the flight is even.
  const claim = new Map(); shows.forEach((_, i) => claim.set(Math.floor((i * N) / shows.length), i));
  const field = el(root, "inset:0");
  const dots = name.map(([u, v], i) => {
    const x = wx0 + 60 + ((i + 0.5) / N) * (W - wx0 - 60), hub = hubs[Math.floor(((i + 0.5) / N) * 44)], isHub = i % Math.floor(N / 44) === 0, a = dotR() * 6.283, r = isHub ? 0 : 12 + dotR() * 62, s = claim.get(i);
    return { n: el(field, `left:${-SZ / 2}px;top:${-SZ / 2}px;width:${SZ}px;height:${SZ}px;border-radius:50%;background:${PALE}`),
      wave: [x, waveAt(x)], print: [hub[0] + r * Math.cos(a), hub[1] + r * Math.sin(a)], size: isHub ? 2 : 0.35 + dotR() * 0.4, name: [nx + u * nw, ny + v * nw], show: s };
  });
  const title = el(root, `left:${nx}px;top:${ny}px;width:${nw + 60}px;font-size:${em * nw}px;line-height:1.333;letter-spacing:0;white-space:nowrap`, "Hold Me Now", "h");
  const artist = words(L.artist, "Thompson Twins", "i");
  const A = SHOW[first], B = SHOW[last], top = tall ? 640 : 330;
  const halo = [A, B].map(([x, y]) => el(root, box(x - 60, y - 60, 120, 120) + `border-radius:50%;background:radial-gradient(closest-side,#fff 0 22%,rgba(196,181,253,.55) 26%,transparent)`));
  const link = svg(root, thread("link", `M${A}C${A[0] + (B[0] - A[0]) * 0.16} ${top} ${B[0] - (B[0] - A[0]) * 0.16} ${top} ${B}`, 4));
  const yr = [["1984", A[0], tall ? "left" : "center"], ["2026", B[0], tall ? "right" : "center"]].map(([t, x, al]) => el(root, `left:${tall ? (al === "left" ? 80 : 700) : x - 150}px;top:${L.line + 34}px;width:300px;text-align:${al};font-size:${tall ? 50 : 42}px;font-weight:600`, t));

  // 1984, the race, and Glasgow.
  const [px, py, pw, ph] = L.photo;
  const frame = el(root, box(px, py, pw, ph) + `overflow:hidden;-webkit-mask-image:${L.fade};mask-image:${L.fade}`);
  const photos = ["04", "06", "09", "10"].map((n, i) => el(frame, `inset:0;background:url(photos/2026-09-16-thompson-twins-${n}.jpg) 50% ${["42%", "20%", "30%", "38%"][i]}/cover`));
  if (tall) el(frame, "inset:0;background:linear-gradient(transparent 45%,rgba(24,17,56,.88) 74%)");
  const flash = el(root, "inset:0;background:radial-gradient(closest-side,#fff,rgba(196,181,253,.7) 45%,rgba(196,181,253,.2))");
  const big = el(root, `left:${L.year[0]}px;top:${L.year[1]}px;font-size:${L.year[2]}px;line-height:1.15;font-feature-settings:'lnum';white-space:nowrap`, "", "h");
  const years = Array.from({ length: 43 }, (_, i) => el(big, "left:0;top:0;opacity:0", String(1984 + i)));
  const when = el(root, `left:${L.when[0]}px;top:${L.when[1]}px;font-size:${L.when[2]}px;font-weight:600;white-space:nowrap`, "May 12 · Irvine Meadows");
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
  const three = L.three.map(([x, y, w], i) => {
    const t = el(root, `left:${x}px;top:${y}px;width:${w}px;height:${(w * 9) / 16}px;transform-origin:50% 50%`, `<div style="inset:-8px;border-radius:10px;background:#050409;box-shadow:0 0 110px rgba(124,92,230,.45)"></div><div style="inset:0;background:url(tv/${["hold", "ring", "none"][i]}.jpg) 0 0/cover"></div>`);
    const l = el(root, `left:${x}px;top:${y + (w * 9) / 16 + (tall ? 14 : 46)}px;width:${w}px;text-align:center;font-size:${L.lab}px;font-weight:600`, ["Twice, 42 years apart.", "Six times.", "Never. Yet."][i]);
    return [t, l];
  });

  // The words.
  const c1 = words(L.cap1, "Put a record\u00a0on."), c2 = words(L.cap2, "It listens for twelve\u00a0seconds."), c3 = words(L.cap3, "Every song has a\u00a0fingerprint."), c4 = words(L.cap4, "Then it asks: were\u00a0we\u00a0there?");
  const c6 = words(L.cap6, tall ? "Same song. 42 years later." : "Same song. Forty-two\u00a0years\u00a0later.", "i"), c7 = words(L.cap7, "And the TV remembers."), c8 = words(L.cap8, "Every record gets an\u00a0answer.");
  const ring = svg(root, `<g class="rg">${thread("ring", Array.from({ length: 121 }, (_, i) => { const t = -2.4 + (i / 120) * 5.6; return `${i ? "L" : "M"}${(rcx + rr * Math.cos(t)).toFixed(1)} ${(rcy + rr * Math.sin(t)).toFixed(1)}`; }).join(""), 4)}</g>`);
  const c9 = words([rcx - rr + 40, L.close[0], rr * 2 - 80, L.close[1], "center"], "Just put a record\u00a0on.");
  const mark = el(root, `left:0;top:${L.close[2]}px;width:${W}px;height:200px;text-align:center`, `<div class="h" style="width:100%;font-size:62px;font-weight:500">Morperhaus</div><div style="top:86px;width:100%;font-size:28px;letter-spacing:.24em;opacity:.7">CONCERT ARCHIVES</div><div style="top:152px;width:100%;font-size:34px;font-weight:600;color:${V}">concerts.morperhaus.org</div>`);

  // ── The timeline ───────────────────────────────────────────────────────────────
  const tl = gsap.timeline({ paused: true });
  const say = (node, at, gap = 0.09) => tl.fromTo(node.querySelectorAll(".w"), { opacity: 0, y: 34 }, { opacity: 1, y: 0, duration: 0.6, ease: "power3.out", stagger: gap, immediateRender: true }, at);
  const show = (node, at, from = {}, to = {}) => tl.fromTo(node, { opacity: 0, ...from }, { opacity: 1, duration: 0.6, ease: "power3.out", immediateRender: true, ...to }, at);
  const hush = (nodes, at, d = 0.35) => tl.to(nodes, { opacity: 0, duration: d, ease: "power1.in" }, at);
  const draw = (scope, cls, at, d, ease = "none") => tl.fromTo(scope.querySelectorAll("." + cls), { strokeDashoffset: 1.05 }, { strokeDashoffset: 0, duration: d, ease, immediateRender: true }, at);
  tl.fromTo(glow, { xPercent: -6 }, { xPercent: 6, duration: 57, ease: "sine.inOut" }, 0);

  // 0:00 Put a record on. The needle lands at 0:02, and the music starts with it.
  gsap.set(deck, deckAt(L.disc));
  tl.fromTo(deck, { opacity: 0.45 }, { opacity: 1, duration: 0.8, immediateRender: true }, 0);
  tl.fromTo(disc, { rotation: 0 }, { rotation: 200 * 13, duration: 13, ease: "none" }, 0);
  tl.fromTo(sheen, { rotation: -3 }, { rotation: 3, duration: 0.9, repeat: 13, yoyo: true, ease: "sine.inOut" }, 0);
  say(c1, 0.35, 0.13);
  tl.fromTo(arm, { rotation: tall ? -24 : 16, opacity: 0 }, { opacity: 1, duration: 0.4, immediateRender: true }, 0.1);
  tl.to(arm, { rotation: 0, duration: 1.5, ease: "power2.inOut" }, 0.5);
  tl.set([spark, lit2], { opacity: 0 }, 0);
  tl.fromTo(spark, { opacity: 1, scale: 2.4 }, { opacity: 0.85, scale: 0.55, duration: 0.7, ease: "power3.out", immediateRender: false }, 2);
  tl.to(spark, { scale: 0.75, duration: 0.25, repeat: 11, yoyo: true, ease: "sine.inOut" }, 2.75);
  draw(lit, "lit", 2, 3.6, "power1.inOut");

  // 0:06 It listens: the groove unrolls into sound, a tick to the beat
  hush([c1, spark], 5.5); tl.to(arm, { rotation: tall ? -24 : 16, opacity: 0, duration: 0.7, ease: "power2.in" }, 5.4); hush(lit, 5.6, 0.5);
  tl.to(deck, { ...deckAt(L.disc2), duration: 1.1, ease: "power3.inOut" }, 5.5);
  tl.set(lit2, { opacity: 1 }, 5.95); draw(lit2, "lit2", 5.95, 0.65, "power1.in"); draw(wave, "wave", 6.55, 4.6);
  say(c2, 6.2);
  ticks.forEach((t, i) => { tl.fromTo(t, { opacity: 0, scale: 0.6 }, { opacity: 0.22, scale: 0.8, duration: 0.4, immediateRender: true }, 5.8 + i * 0.03); tl.fromTo(t, { scale: 2.2, opacity: 1 }, { scale: 1, opacity: 1, duration: 0.4, ease: "power2.out", immediateRender: false }, 6 + i * 0.5); });
  hush([c2, ...ticks], 11.75, 0.3);

  // 0:12 The sound breaks into points: the song's fingerprint
  dots.forEach((d) => gsap.set(d.n, { x: d.wave[0], y: d.wave[1], scale: 0.4, opacity: 0 }));
  const nodes = dots.map((d) => d.n), by = (f) => (i) => f(dots[i]);
  tl.to(nodes, { opacity: 1, duration: 0.25, stagger: { amount: 0.3 } }, 11.6);
  hush([wave, lit2], 11.85, 0.5); tl.to(deck, { x: `-=${tall ? 700 : 800}`, y: "+=300", opacity: 0, duration: 0.9, ease: "power2.in" }, 11.5);
  tl.to(nodes, { x: by((d) => d.print[0]), y: by((d) => d.print[1]), scale: by((d) => d.size), duration: 1.1, ease: "power3.inOut", stagger: { amount: 0.35 } }, 11.9);
  tl.fromTo(net.querySelectorAll(".wb"), { opacity: 0 }, { opacity: 1, duration: 0.4, stagger: { amount: 0.7 }, immediateRender: true }, 13);
  tl.fromTo(net, { scale: 1 }, { scale: 1.02, duration: 1.4 }, 13);
  say(c3, 12.3);

  // 0:15 …and the points turn out to be a name
  hush(net, 14.2, 0.3); hush(c3, 14.2);
  tl.to(nodes, { x: by((d) => d.name[0]), y: by((d) => d.name[1]), scale: tall ? 0.5 : 0.62, duration: 0.72, ease: "power3.inOut", stagger: { amount: 0.1, from: "center" } }, 14.2);
  show(title, 14.95, {}, { duration: 0.25 }); tl.to(nodes, { opacity: 0, duration: 0.4 }, 15.05);
  tl.fromTo(title, { scale: 1.05, transformOrigin: "50% 50%" }, { scale: 1, duration: 0.8, ease: "power3.out", immediateRender: false }, 15);
  say(artist, 15.4);

  // 0:18 The points become every concert in the archive
  tl.to(nodes, { opacity: 1, duration: 0.15 }, 17.3); hush([title, artist], 17.4, 0.3);
  const kept = dots.filter((d) => d.show !== undefined), rest = dots.filter((d) => d.show === undefined);
  tl.to(rest.map((d) => d.n), { opacity: 0, y: "+=160", duration: 0.7, ease: "power2.in", stagger: { amount: 0.25 } }, 17.55);
  tl.to(kept.map((d) => d.n), { x: (i) => SHOW[kept[i].show][0], y: (i) => SHOW[kept[i].show][1], scale: tall ? 0.95 : 1.25, duration: 1.1, ease: "power3.inOut", stagger: { amount: 0.6 } }, 17.5);
  tl.to(kept.map((d) => d.n), { backgroundColor: "#8b7fd0", opacity: 0.5, duration: 0.8 }, 19.4);
  say(c4, 18.3); yr.forEach((n) => show(n, 19.3));
  halo.forEach((h, i) => { tl.fromTo(h, { scale: 3, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.55, ease: "power3.out", immediateRender: true }, 21 + i); });
  draw(link, "link", 21.15, 0.9, "power2.inOut");

  // 0:24 1984
  hush([c4, link, halo[1], ...yr], 23.5, 0.35);
  tl.to(field, { opacity: 0, scale: 5, transformOrigin: `${A[0]}px ${A[1]}px`, duration: 0.75, ease: "power2.in" }, 23.35);
  tl.to(halo[0], { x: bx - A[0], y: L.base - A[1], scale: 1.1, duration: 0.7, ease: "power3.inOut" }, 23.4);
  hush(halo[0], 24, 0.15); show(bead, 23.95, {}, { duration: 0.15 });
  draw(base, "base", 23.9, 0.8, "power2.out");
  tl.fromTo(years[0], { opacity: 0, scale: 0.86, transformOrigin: "0% 60%" }, { opacity: 1, scale: 1, duration: 0.9, ease: "power3.out", immediateRender: true }, 24);
  show(when, 24.7, { x: 30 }, { x: 0 }); tl.fromTo(big, { x: 0 }, { x: 26, duration: 4, ease: "none" }, 24);

  // 0:28 The years race by, faster and faster, into Glasgow
  hush(when, 27.7); tl.to(big, { x: L.year2[0] - L.year[0], y: L.year2[1] - L.year[1], scale: L.year2[2] / L.year[2], transformOrigin: "0% 0%", duration: 2, ease: "power1.inOut" }, 28);
  years.forEach((n, i) => { if (!i) return; const at = 28 + 2 * Math.pow(i / 42, 0.62); tl.set(years[i - 1], { opacity: 0 }, at); tl.set(n, { opacity: 1 }, at); });
  tl.set(streaks, { opacity: 0 }, 0);
  streaks.forEach((s, i) => { const at = 28 + (i / 26) * 1.6; tl.set(s, { opacity: 0.8 }, at); tl.fromTo(s, { x: W + 100 }, { x: -1000, duration: 0.42, ease: "none", immediateRender: false }, at); tl.set(s, { opacity: 0 }, at + 0.42); });
  if (tall) tl.to([base, bead], { y: L.base2 - L.base, duration: 2, ease: "power1.inOut" }, 28);

  // 0:30 Same song
  tl.fromTo(flash, { opacity: 0 }, { opacity: 0.85, duration: 0.18, immediateRender: true }, 29.85); tl.to(flash, { opacity: 0, duration: 0.8, ease: "power2.out" }, 30.03);
  tl.fromTo(frame, { opacity: 0 }, { opacity: 1, duration: 0.08, immediateRender: true }, 29.98);
  photos.forEach((p, i) => { const at = [30, 33, 34, 35][i], d = [3, 1, 1, 2.3][i]; if (i) { tl.set(p, { opacity: 0 }, 0); tl.set(p, { opacity: 1 }, at); } tl.fromTo(p, { scale: i ? 1.1 : 1.14 }, { scale: 1.02, duration: d, ease: i ? "power2.out" : "power3.out", immediateRender: false }, at); });
  show(when2, 30.5, { x: 30 }, { x: 0 }); say(c6, 31.5, 0.12);

  // 0:37 It was on the TV all along
  const place = ([x, y, w]) => ({ x, y, scale: w / 1920 }), T = L.tv, k = T[2] / 1920;
  hush([years[42], when2, c6, base, bead], 36.6, 0.3);
  tl.fromTo(tv, { ...place(T), opacity: 0 }, { opacity: 1, duration: 0.7, immediateRender: true }, 36.95);
  tl.set(frame, { zIndex: 5 }, 36.75);
  const fit = Math.max((thumb[2] * k) / pw, (thumb[3] * k) / ph), cx = (pw - (thumb[2] * k) / fit) / 2, cy = (ph - (thumb[3] * k) / fit) / 2;
  tl.fromTo(frame, { clipPath: "inset(0px 0px 0px 0px)" }, { clipPath: `inset(${cy}px ${cx}px ${cy}px ${cx}px)`, duration: 1, ease: "power3.inOut", immediateRender: false }, 36.75);
  tl.to(frame, { x: T[0] + thumb[0] * k - px - cx * fit, y: T[1] + thumb[1] * k - py - cy * fit, scale: fit, transformOrigin: "0 0", duration: 1, ease: "power3.inOut" }, 36.75);
  hush(frame, 37.75, 0.25);
  show(strip, 37.65, {}, { duration: 0.3 }); show(brand, 38.2);
  show(sleeve, 38, { x: -60 }, { x: 0, duration: 0.7 }); show(songP, 38.5, { y: 20 }, { y: 0 }); show(rule, 39, {}, { duration: 0.4 });
  tl.fromTo(count, { opacity: 0, scale: 1.7, transformOrigin: "40% 40%" }, { opacity: 1, scale: 1, duration: 0.5, ease: "power3.out", immediateRender: true }, 39.5);
  show(story, 40, { x: 24 }, { x: 0 }); show(nights, 40.5, { x: 24 }, { x: 0 });
  say(c7, 37.9);
  tl.to(tv, { ...place(L.push), duration: 1.6, ease: "power2.inOut" }, tall ? 40.4 : 41); if (!tall) hush(c7, 41, 0.4);
  if (!tall) tl.to(tv, { scale: 1650 / 1920, x: 135, y: -50, duration: 2.2, ease: "none" }, 42.6);
  else { hush([c7, strip], 40.4, 0.4); tl.to(tv, { x: "-=18", duration: 2.6, ease: "none" }, 42); }

  // 0:45 Every record gets an answer
  tl.to(tv, { opacity: 0, scale: "*=0.94", duration: 0.4, ease: "power2.in" }, 44.6);
  say(c8, 44.95);
  three.forEach(([t, l], i) => { tl.fromTo(t, { opacity: 0, y: 70, scale: 0.92 }, { opacity: 1, y: 0, scale: 1, duration: 0.6, ease: "back.out(1.5)", immediateRender: true }, 46 + i); show(l, 46.2 + i, { y: 16 }, { y: 0, duration: 0.45 }); });
  hush([c8, ...three.flat()], 49.55, 0.4);

  // 0:50 The close
  tl.set(sky, { opacity: 0.34 }, 0);
  tl.fromTo(sky.querySelectorAll(".st"), { x: (i) => rcx - pts[i][0], y: (i) => rcy - pts[i][1], opacity: 0 }, { x: 0, y: 0, opacity: 1, duration: 1.5, ease: "power3.out", stagger: { amount: 0.3 }, immediateRender: true }, 49.9);
  tl.fromTo(sky.querySelectorAll(".ln"), { opacity: 0 }, { opacity: 1, duration: 1.2, stagger: { amount: 0.8 }, immediateRender: true }, 51);
  draw(ring, "ring", 49.8, 1.4, "power2.out");
  tl.fromTo(ring.querySelector(".rg"), { rotation: 0, svgOrigin: `${rcx} ${rcy}` }, { rotation: 400, svgOrigin: `${rcx} ${rcy}`, duration: 7.1, ease: "none", immediateRender: true }, 49.9);
  say(c9, 50.2, 0.14); show(mark, 51.5, { y: 24 }, { y: 0, duration: 0.8 });

  window.__timelines = window.__timelines || {};
  window.__timelines[root.dataset.compositionId] = tl;
})();
