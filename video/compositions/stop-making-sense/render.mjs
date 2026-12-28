// Renders the clip to video/renders/YYYYMMDD-stop-making-sense.mp4 (1080x1920, 38.5 s, H.264 and AAC).
//   node render.mjs                the whole clip
//   node render.mjs --at 2,11,27   stills at those seconds, into .work/stills/
// Needs ffmpeg, the root `npm ci`, and the owner's film of the song, which is not in the repo:
// video/renders/2025-11-20-david-byrne-01.mp4 (or give its path in FILM).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import puppeteer from 'puppeteer'

const here = dirname(fileURLToPath(import.meta.url))
const renders = join(here, '../../renders')
const film = process.env.FILM ?? join(renders, '2025-11-20-david-byrne-01.mp4')
const work = join(here, '.work')
const [FPS, SECONDS] = [30, 38.5]
const html = readFileSync(join(here, 'index.html'), 'utf8')
const cut = Number(html.match(/const CUT = ([\d.]+)/)[1])
const end = Number(html.match(/const END = ([\d.]+)/)[1])
const at = process.argv.indexOf('--at') > 0 ? process.argv[process.argv.indexOf('--at') + 1].split(',').map(Number) : null
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'inherit' })
const freshDir = name => {
  const dir = join(work, name)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  return dir
}

if (!existsSync(film)) throw new Error(`The film is missing: ${film}`)

// The cover isn't ours to publish, so it is fetched and gitignored.
const cover = join(here, 'cover.jpg')
if (!existsSync(cover)) {
  const res = await fetch('https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/9b/c7/f7/9bc7f7d5-fefa-cb5a-6ebb-ccd5e862f215/603497831289.jpg/1200x1200bb.jpg')
  if (!res.ok) throw new Error(`Cover: ${res.status}`)
  writeFileSync(cover, Buffer.from(await res.arrayBuffer()))
}

// The stage light turned every face green: colorbalance takes that out.
// It stops at END: the film cuts to another shot a moment later, and the last frame holds under the end card.
const filmDir = freshDir('film')
const filmFrames = Math.round((end - cut) * FPS) + 1
ffmpeg('-ss', String(cut), '-i', film, '-frames:v', String(filmFrames), '-vf',
  `fps=${FPS},colorbalance=gm=-.14:bm=.13:rm=.045:gh=-.075:bh=.09:rh=.02,eq=contrast=1.1:gamma=.9:saturation=1.05,unsharp=5:5:.5`,
  '-q:v', '2', join(filmDir, '%04d.jpg'))

const out = freshDir(at ? 'stills' : 'frames')
const frames = at ? at.map(s => Math.round(s * FPS)) : [...Array(Math.round(SECONDS * FPS)).keys()]
// One browser each: Chrome stops drawing a page that isn't in front, so pages sharing one would hang.
const WORKERS = 3
await Promise.all([...Array(WORKERS).keys()].map(async n => {
  const browser = await puppeteer.launch({ args: ['--no-sandbox'] }).catch(() => puppeteer.launch({ channel: 'chrome' }))
  const page = await browser.newPage()
  await page.setViewport({ width: 1080, height: 1920 })
  await page.goto(pathToFileURL(join(here, 'index.html')).href)
  await page.evaluate(count => { window.filmFrames = count; return document.fonts.ready.then(() => {}) }, filmFrames)
  for (const f of frames.filter((_, i) => i % WORKERS === n)) {
    await page.evaluate(t => draw(t), f / FPS)
    await page.screenshot({ path: join(out, `${String(f).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 94 })
  }
  await browser.close()
}))

if (at) console.log(out)
else {
  // The sound is the film's own, untouched except for a short fade at each end and a peak limit.
  const target = join(renders, `${new Date().toLocaleDateString('sv').replaceAll('-', '')}-stop-making-sense.mp4`)
  mkdirSync(renders, { recursive: true })
  ffmpeg('-framerate', String(FPS), '-i', join(out, '%04d.jpg'), '-i', film, '-map', '0:v', '-map', '1:a',
    '-af', 'aresample=48000,afade=t=in:d=0.03,afade=t=out:st=36.8:d=1.2,alimiter=limit=0.84:level=0,apad', '-t', String(SECONDS),
    '-c:v', 'libx264', '-crf', '18', '-maxrate', '12M', '-bufsize', '18M', '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
    '-vf', 'scale=in_range=pc:in_color_matrix=bt601:out_color_matrix=bt709:out_range=tv,format=yuv420p',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    // Instagram refuses edit lists and wants the index at the front.
    '-use_editlist', '0', '-movflags', '+faststart', target)
  console.log(target)
}
