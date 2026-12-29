// Renders the clip to video/renders/YYYYMMDD-only-a-lad.mp4 (1080x1920, 43 s, H.264 and AAC).
//   node render.mjs                  the whole clip
//   node render.mjs --at 2,6,10,25   stills at those seconds, into .work/stills/
// Needs an ffmpeg with zscale (Homebrew's lacks it), the root `npm ci`, and a film of the owner's that is not in the
// repo: video/renders/2026-09-14-danny-elfman-02.mp4 (or give its path in FILM).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import puppeteer from 'puppeteer'

const here = dirname(fileURLToPath(import.meta.url))
const renders = join(here, '../../renders')
const film = process.env.FILM ?? join(renders, '2026-09-14-danny-elfman-02.mp4')
const work = join(here, '.work')
const [FPS, SECONDS] = [30, 43.2]
const from = readFileSync(join(here, 'index.html'), 'utf8').match(/const FROM=([\d.]+)/)[1]
const at = process.argv.indexOf('--at') > 0 ? process.argv[process.argv.indexOf('--at') + 1].split(',').map(Number) : null
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'inherit' })
const freshDir = name => {
  const dir = join(work, name)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  return dir
}

if (!existsSync(film)) throw new Error(`The film is missing: ${film}`)

// The phone filmed in HDR (HLG). Without a conversion to normal color, faces and hair come out gray.
// The film is last seen at 39.2 s, before the end card.
ffmpeg('-ss', from, '-i', film, '-frames:v', '1190', '-vf',
  `fps=${FPS},zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p,` +
  'eq=contrast=1.14:gamma=.87:saturation=1.08,unsharp=5:5:.35,scale=out_color_matrix=bt601:out_range=pc,format=yuvj420p',
  '-q:v', '2', join(freshDir('film'), '%04d.jpg'))

const out = freshDir(at ? 'stills' : 'frames')
const frames = at ? at.map(s => Math.round(s * FPS)) : [...Array(Math.round(SECONDS * FPS)).keys()]
// One browser each: Chrome stops drawing a page that isn't in front, so pages sharing one would hang.
const WORKERS = 3
await Promise.all([...Array(WORKERS).keys()].map(async n => {
  const browser = await puppeteer.launch({ args: ['--no-sandbox'] }).catch(() => puppeteer.launch({ channel: 'chrome' }))
  const page = await browser.newPage()
  await page.setViewport({ width: 1080, height: 1920 })
  await page.goto(pathToFileURL(join(here, 'index.html')).href)
  await page.evaluate(() => Promise.all([...[...document.fonts].map(f => f.load()), ...[...document.images].filter(i => i.src).map(i => i.decode())]).then(() => {}))
  for (const f of frames.filter((_, i) => i % WORKERS === n)) {
    await page.evaluate(t => draw(t), f / FPS)
    await page.screenshot({ path: join(out, `${String(f).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 93 })
  }
  await browser.close()
}))

if (at) console.log(out)
else {
  // The sound is the film's own, a little quieter to match the other clips, with a short fade at each end and a peak limit.
  const target = join(renders, `${new Date().toLocaleDateString('sv').replaceAll('-', '')}-only-a-lad.mp4`)
  mkdirSync(renders, { recursive: true })
  ffmpeg('-framerate', String(FPS), '-i', join(out, '%04d.jpg'), '-ss', from, '-i', film, '-map', '0:v', '-map', '1:a',
    '-af', 'aresample=48000,volume=-1.8dB,afade=t=in:d=0.02,afade=t=out:st=40.7:d=2.5,alimiter=limit=0.8:level=0', '-t', String(SECONDS),
    '-c:v', 'libx264', '-crf', '18', '-maxrate', '10M', '-bufsize', '16M', '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
    '-vf', 'scale=in_range=pc:in_color_matrix=bt601:out_color_matrix=bt709:out_range=tv,format=yuv420p',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    // Instagram refuses edit lists and wants the index at the front.
    '-use_editlist', '0', '-movflags', '+faststart', target)
  console.log(target)
}
