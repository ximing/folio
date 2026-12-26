// macOS DevEco Studio. Build a separate, unsigned preview with fictional books.
import { cpSync, closeSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { execFileSync, spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'
import { inject } from '../tests/preview-data.mjs'

const root = resolve(import.meta.dirname, '..')
const [screen = 'shelf', ...sizes] = process.argv.slice(2)
if (!['login', 'shelf', 'detail', 'reader', 'resize', 'paged', 'turns', 'characters', 'scrub', 'translation',
    'filters', 'downloads', 'search', 'word', 'register', 'tasks', 'statistics', 'upload', 'card', 'share', 'hover', 'format', 'list', 'duplicate', 'spread'].includes(screen)) throw Error('Unknown screen')
const ide = process.env.DEVECO_HOME || '/Applications/DevEco-Studio.app/Contents'
const bin = join(ide, 'sdk/default/openharmony/previewer/common/bin/Previewer')
const staging = mkdtempSync(join(tmpdir(), 'folio-preview-'))
console.log('Preview directory', staging)
const app = join(staging, 'apps/harmony')
for (const path of ['hvigor', 'hvigorfile.ts', 'oh-package.json5', 'scripts/build.sh', 'AppScope', 'entry/src',
  'entry/build-profile.json5', 'entry/oh-package.json5', 'entry/hvigorfile.ts']) {
  cpSync(join(root, path), join(app, path), { recursive: true })
}
for (const resource of ['ecdict.tsv.gz', 'LICENSE']) {
  const path = 'packages/api-client/dictionary/' + resource
  cpSync(resolve(root, '../..', path), join(staging, path))
}
const config = JSON.parse(readFileSync(join(root, 'build-profile.json5'), 'utf8'))
config.app.signingConfigs = []
for (const product of config.app.products) delete product.signingConfig
writeFileSync(join(app, 'build-profile.json5'), JSON.stringify(config))
inject(app, screen)
const buildLog = openSync(join(staging, 'build.log'), 'w')
try {
  execFileSync('bash', ['scripts/build.sh'], { cwd: app, stdio: ['ignore', buildLog, buildLog] })
} finally {
  closeSync(buildLog)
}

async function capture(size) {
  if (!/^\d{3,4}x\d{3,4}$/.test(size)) throw Error('Use WIDTHxHEIGHT in vp')
  const [width, height] = size.split('x').map(Number)
  const w = String(width * 2), h = String(height * 2)
  const base = join(app, 'entry/build/default/intermediates')
  const id = 'folio_' + process.pid + '_' + size
  const port = String(45000 + process.pid % 4000)
  const pipe = createServer(c => {
    c.on('error', () => {})
    c.resume()
  })
  await new Promise((ok, fail) => {
    pipe.on('error', fail)
    pipe.listen('/tmp/' + id + '_commandPipe', ok)
  })
  const fd = openSync(join(staging, size + '.log'), 'w')
  const args = ['-refresh', 'full', '-j', join(base, 'loader_out/default/ets'), '-device', width >= 1000 ? 'tablet' : 'phone',
    '-shape', 'rect', '-sd', '320', '-or', w, h, '-cr', w, h, '-n', 'entry', '-av', 'ACE_2_0',
    '-url', 'pages/Index', '-pages', 'main_pages', '-arp', join(base, 'res/default'), '-pm', 'Stage',
    '-hsp', join(ide, 'sdk/default/hms/previewer'), '-ljPath', join(base, 'loader/default/loader.json'),
    '-l', 'zh_CN', '-cm', process.env.DARK ? 'dark' : 'light', '-o', width > height ? 'landscape' : 'portrait',
    '-sm', 'dynamic', '-s', id, '-lws', port]
  if (width >= 600 && width < 1000) args.push('-foldable', 'true', '-foldStatus', 'unfold', '-fr', '720', h)
  const engine = spawn(bin, args, { cwd: dirname(bin), stdio: ['ignore', fd, fd] })
  let ws, image, done = false
  const connect = () => {
    if (done) return
    ws = new WebSocket('ws://127.0.0.1:' + port + '/')
    ws.binaryType = 'arraybuffer'
    ws.onerror = () => setTimeout(connect, 120)
    ws.onmessage = ({data}) => {
      const raw = Buffer.from(data)
      const start = raw.indexOf(Buffer.from([255,216,255]))
      const end = raw.lastIndexOf(Buffer.from([255,217]))
      if (start >= 0 && end > start) image = raw.subarray(start, end + 2)
    }
  }
  try {
    setTimeout(connect, 120)
    const end = Date.now() + 90000
    while (!image && engine.exitCode === null && Date.now() < end) await pause(50)
    if (!image) throw Error('Missing frame for ' + size)
    let saved
    const stages = screen === 'resize' ? ['outer', 'inner', 'split'] :
      screen === 'turns' ? ['start', 'previous', 'next', 'jump'] : [screen]
    for (const stage of stages) {
      await pause(saved ? 2500 : 1400)
      if (saved && saved.equals(image)) throw Error('No reflow at ' + stage)
      const dest = join(staging, stage + '-' + size + '.jpg')
      writeFileSync(dest, image)
      saved = image
      console.log(dest)
    }
  } finally {
    done = true
    ws?.close()
    engine.kill()
    closeSync(fd)
    pipe.close()
  }
}
for (const size of sizes.length ? sizes : screen === 'resize' ? ['840x780'] :
    screen === 'turns' ? ['360x720'] : ['360x780','820x780','1160x820']) {
  await capture(size)
}
