// Renders the clip to video/renders/YYYYMMDD-nobodys-diary.mp4 (1080x1920, 36 s, H.264 and AAC).
//   node render.mjs                the whole clip
//   node render.mjs --at 2,9,13,20   stills at those seconds, into .work/stills/
// Needs ffmpeg, the root `npm ci`, and two films of the owner's that are not in the repo, both in video/renders/:
//   2026-06-04-alison-moyet-01.mp4   the song at the Hollywood Bowl (or give its path in FILM)
//   2026-12-28-you-and-me-both.mov   the record playing at home (or give its path in RECORD)
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import puppeteer from 'puppeteer'

const here = dirname(fileURLToPath(import.meta.url))
const renders = join(here, '../../renders')
const film = process.env.FILM ?? join(renders, '2026-06-04-alison-moyet-01.mp4')
const record = process.env.RECORD ?? join(renders, '2026-12-28-you-and-me-both.mov')
const work = join(here, '.work')
const [FPS, SECONDS] = [30, 36]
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

for (const path of [film, record]) if (!existsSync(path)) throw new Error(`A film is missing: ${path}`)

// The phone filmed in HDR (HLG). Without a conversion to normal color, faces and hair come out gray. This needs an
// ffmpeg with zscale, which Homebrew's lacks. The web copy of the film is already converted, so it skips this.
const transfer = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_transfer', '-of', 'csv=p=0', film]).toString().trim()
const toNormalColor = transfer.startsWith('arib-std-b67')
  ? 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p,'
  : ''

// The stage lights washed the film out a little: more contrast brings it back.
const filmDir = freshDir('film')
const filmFrames = Math.round((end + .4 - cut) * FPS) + 1
ffmpeg('-ss', String(cut), '-i', film, '-frames:v', String(filmFrames), '-vf',
  `fps=${FPS},${toNormalColor}scale=1080:1920:flags=lanczos,eq=contrast=1.16:gamma=.86:saturation=1.12,unsharp=5:5:.6,scale=out_color_matrix=bt601:out_range=pc,format=yuvj420p`,
  '-q:v', '2', join(filmDir, '%04d.jpg'))

// The record: from 4.8 s in, where the label comes round the right way up just after the clip starts.
ffmpeg('-ss', '4.8', '-i', record, '-frames:v', '215', '-vf',
  `fps=${FPS},scale=1080:1920:flags=lanczos,eq=contrast=1.18:gamma=.84:saturation=1.08,unsharp=5:5:.5,scale=out_color_matrix=bt601:out_range=pc,format=yuvj420p`,
  '-q:v', '2', join(freshDir('record'), '%04d.jpg'))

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
  // The sound is the film's own, a little louder to match the other clips, with a short fade at each end and a peak limit.
  const target = join(renders, `${new Date().toLocaleDateString('sv').replaceAll('-', '')}-nobodys-diary.mp4`)
  mkdirSync(renders, { recursive: true })
  ffmpeg('-framerate', String(FPS), '-i', join(out, '%04d.jpg'), '-i', film, '-map', '0:v', '-map', '1:a',
    '-af', 'aresample=48000,volume=2.6dB,afade=t=in:d=0.03,afade=t=out:st=34:d=2,alimiter=limit=0.74:level=0,apad', '-t', String(SECONDS),
    '-c:v', 'libx264', '-crf', '18', '-maxrate', '12M', '-bufsize', '18M', '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
    '-vf', 'scale=in_range=pc:in_color_matrix=bt601:out_color_matrix=bt709:out_range=tv,format=yuv420p',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    // Instagram refuses edit lists and wants the index at the front.
    '-use_editlist', '0', '-movflags', '+faststart', target)
  console.log(target)
}
