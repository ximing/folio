// Host adapters for data.test.mjs. No test performs network I/O or touches
// device credentials. Mock only platform calls, not the Folio data layer.
import * as files from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'

export const fs = {
  OpenMode: { READ_ONLY: 0, WRITE_ONLY: 1, CREATE: 2, TRUNC: 4, APPEND: 8 },
  accessSync: files.existsSync,
  mkdirSync: path => files.mkdirSync(path, { recursive: true }),
  openSync: (path, mode) => ({ fd: files.openSync(path, mode === 0 ? 'r' : mode & 8 ? 'a' : 'w') }),
  read: async (fd, block, { length }) => files.readSync(fd, new Uint8Array(block), 0, length, null),
  write: async (fd, block, { length }) => files.writeSync(fd, new Uint8Array(block), 0, length, null),
  writeSync: (fd, bytes) => files.writeSync(fd, new Uint8Array(bytes)),
  closeSync: file => files.closeSync(file.fd),
  readTextSync: path => files.readFileSync(path, 'utf8'),
  readText: async (path, range) => {
    const bytes = files.readFileSync(path)
    return (range ? bytes.subarray(range.offset, range.offset + range.length) : bytes).toString()
  },
  listFileSync: files.readdirSync,
  statSync(path) {
    try { return files.statSync(path) } catch (error) {
      if (error.code === 'ENOENT') error.code = 13900002
      throw error
    }
  },
  lstatSync: files.lstatSync,
  unlinkSync(path) {
    try { files.unlinkSync(path) } catch (error) {
      if (error.code === 'ENOENT') error.code = 13900002
      throw error
    }
  },
  unlink: files.promises.unlink,
  renameSync: files.renameSync
}

export const buffer = Buffer
export const util = {
  generateRandomUUID: randomUUID,
  TextEncoder: { create: () => ({ encodeInto: value => new TextEncoder().encode(value) }) },
  TextDecoder: { create: () => ({ decodeToString: bytes => new TextDecoder().decode(bytes) }) }
}
export const cryptoFramework = {
  createMd(algorithm) {
    const md = createHash(algorithm)
    return { updateSync: blob => md.update(blob.data), digestSync: () => ({ data: md.digest() }) }
  }
}
export const hash = {
  hash: async (path, algorithm) => createHash(algorithm).update(files.readFileSync(path)).digest('hex')
}

export const asset = {
  Tag: { ALIAS: 0, RETURN_TYPE: 1, SECRET: 2, ACCESSIBILITY: 3, CONFLICT_RESOLUTION: 4 },
  ReturnType: {}, Accessibility: {}, ConflictResolution: {},
  entries: [],
  querySync() { return this.entries },
  addSync(item) { this.entries = [item] },
  removeSync() { this.entries = [] }
}

export const rcp = {
  MultipartForm: class {
    constructor(fields) { this.fields = fields }
  },
  Request: class {
    constructor(url, method, headers, content) { Object.assign(this, { url, method, headers, content }) }
  },
  createSession() {
    return {
      async fetch(request) {
        const [statusCode, data] = await rcp.respond(request)
        if (request.destination) files.writeFileSync(request.destination.file, data)
        return { statusCode, body: !request.destination, toString: () => JSON.stringify(data) }
      },
      cancel() {},
      close() {}
    }
  }
}

// The simulated system service owns task state independently of ArkTS callers.
const tasks = new Map()
let nextId = 1
const State = { INITIALIZED: 0, RUNNING: 1, PAUSED: 2, COMPLETED: 3, FAILED: 4, REMOVED: 5, STOPPED: 6 }

class Task {
  constructor(config) {
    this.tid = String(nextId++)
    this.config = config
    this.handlers = new Map()
    this.progress = { processed: 0, state: State.INITIALIZED }
    tasks.set(this.tid, this)
  }
  on(name, callback) { this.handlers.set(name, callback) }
  off(name) { this.handlers.delete(name) }
  emit(name, value = this.progress) { this.handlers.get(name)?.(value) }
  async start() {
    const config = this.config
    this.progress.state = State.RUNNING
    const onDownloadProgress = (total, done) => {
      this.progress.processed = done
      this.emit('progress')
    }
    const job = { url: config.url, destination: { file: config.saveas }, agent: config, task: this,
      configuration: { tracing: { httpEventsHandler: { onDownloadProgress } } } }
    try {
      const [statusCode, bytes, complete = true] = await rcp.respond(job)
      if (!tasks.has(this.tid)) return
      this.emit('response', { statusCode })
      if (bytes !== null) files.writeFileSync(config.saveas, bytes)
      const success = complete && (statusCode === 200 || statusCode === 206)
      this.progress.state = success ? State.COMPLETED : State.FAILED
      this.emit(success ? 'completed' : 'failed')
    } catch {
      this.progress.state = State.FAILED
      this.emit('failed')
    }
  }
  async pause() {
    this.progress.state = State.PAUSED
    this.emit('pause')
  }
  async resume() {
    this.progress.state = State.RUNNING
    this.emit('resume')
  }
}

export const request = {
  agent: {
    State, Mode: { BACKGROUND: 'BACKGROUND' }, Action: { DOWNLOAD: 'DOWNLOAD' },
    create: async (_, config) => new Task(config),
    async getTask(_, tid) {
      const task = tasks.get(tid)
      if (!task) throw Object.assign(new Error('task missing'), { code: 21900006 })
      return task
    },
    async remove(id) {
      const task = tasks.get(id)
      tasks.delete(id)
      task?.emit('remove')
    },
    async show(id) {
      const task = await this.getTask(null, id)
      return { progress: task.progress }
    }
  }
}
