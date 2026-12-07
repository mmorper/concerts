<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1080, height=1350" />
    <title>Rock This Town · playhead</title>
    <link href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600&family=Source+Sans+3:wght@400;600;700&display=swap" rel="stylesheet" />
    <script src="vendor/gsap.min.js"></script>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: 1080px; height: 1350px; overflow: hidden; background: #14111f; }
      #root { position: relative; width: 1080px; height: 1350px; background: #14111f; font-family: 'Source Sans 3', sans-serif; color: #f2ece1; }
      .scene { position: absolute; inset: 0; }
      .k { position: absolute; left: 80px; top: 70px; font-weight: 700; font-size: 26px; letter-spacing: .14em; text-transform: uppercase; color: #a78bfa; }
      .hl { position: absolute; left: 80px; top: 112px; width: 920px; font-family: 'Playfair Display', serif; font-weight: 600; font-size: 52px; line-height: 1.18; color: #f2ece1; text-wrap: balance; }
      .lbl { position: absolute; left: 80px; font-size: 25px; line-height: 30px; color: #b9b2c9; white-space: nowrap; }
      .lbl b { color: #f2ece1; font-weight: 700; }
      .bar { position: absolute; width: 13px; height: 30px; background: #2b2540; transform-origin: 50% 100%; }
      .bar.enc { background: transparent; border: 2px dashed #3b3450; }
      .ph { position: absolute; width: 4px; height: 58px; margin-left: 4px; background: #f2ece1; opacity: 0; border-radius: 2px; }
      .tick { position: absolute; left: 80px; font-size: 23px; line-height: 30px; color: #b9b2c9; white-space: nowrap; }
      .legend { position: absolute; left: 80px; top: 1062px; display: flex; gap: 36px; font-size: 24px; color: #b9b2c9; align-items: center; }
      .legend span { display: flex; gap: 14px; align-items: center; }
      .src { position: absolute; left: 80px; top: 1112px; font-size: 21px; color: #8d86a0; }
      .count { position: absolute; right: 80px; top: 1220px; font-size: 26px; font-weight: 600; color: #8d86a0; }
      .strip { position: absolute; left: 80px; right: 80px; top: 1268px; height: 22px; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="root" data-start="0" data-duration="%%TOTAL%%" data-width="1080" data-height="1350" data-fps="30">
      <div class="k">Five setlists · one bar per song</div>
      <div class="hl" id="q">Where did Rock&nbsp;This&nbsp;Town<br>fall in the set?</div>
      <div class="hl" id="a" style="opacity:0">Four times it closed the main set.<br>In 2000 it closed the night.</div>
      %%BARS%%
      <div class="legend">
        <span><i style="display:inline-block;width:13px;height:40px;background:#a78bfa"></i>Rock This Town</span>
        <span><i style="display:inline-block;width:13px;height:30px;background:#f2ece1"></i>Fishnet Stockings</span>
        <span><i style="display:inline-block;width:13px;height:30px;border:2px dashed #8d86a0"></i>encore</span>
      </div>
      <div class="src">Setlists: setlist.fm</div>
      <div class="count">2 / 3</div>
      <div class="strip"><div style="position:absolute;left:0;right:0;top:10px;height:2px;background:#3b3450"></div>%%DOTS%%</div>
    </div>
    <script>
      // Deterministic: every time below is fixed; the playhead lands on Rock This Town on each night in turn.
      const D = %%DATA%%;
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      D.rows.forEach((r, i) => {
        const { start, dur } = D.plan[i];
        const ph = `#ph${i}`, tick = document.getElementById(`t${i}`);
        const step = dur / r.rtt;
        tl.set(ph, { opacity: 1 }, start);
        tl.to(ph, { x: r.x[r.rtt] - r.x[0], duration: dur, ease: 'none' }, start);
        for (let k = 0; k <= r.rtt; k++) {
          const at = start + k * step, el = `#b${i}-${k}`, enc = k >= r.main;
          if (k === r.rtt) {
            tl.to(el, { backgroundColor: '#a78bfa', borderColor: '#a78bfa', scaleY: 1.75, duration: 0.35, ease: 'back.out(3)' }, at);
            tl.set(tick, { textContent: `♪ Rock This Town · ${r.note}`, color: '#a78bfa' }, at);
          } else {
            const lit = k === r.fish ? { backgroundColor: '#f2ece1' } : enc ? { borderColor: '#8d86a0' } : { backgroundColor: '#6b6480' };
            tl.set(el, lit, at);
            tl.set(tick, { textContent: `♪ ${r.songs[k]}` }, at);
          }
        }
        tl.to(ph, { opacity: 0, duration: 0.25 }, start + dur + 0.15);
        // the encore after it, filled in quietly
        for (let k = r.rtt + 1; k < r.songs.length; k++) tl.to(`#b${i}-${k}`, { borderColor: '#8d86a0', duration: 0.2 }, start + dur + 0.2);
      });
      tl.to('#q', { opacity: 0, y: -12, duration: 0.35, ease: 'power2.in' }, D.swap);
      tl.fromTo('#a', { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.6, ease: 'power2.out' }, D.swap + 0.3);
      window.__timelines['root'] = tl;
    </script>
  </body>
</html>
