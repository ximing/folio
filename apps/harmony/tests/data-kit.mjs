// Host adapters for data.test.mjs. No test performs network I/O or touches
// device credentials. Mock only platform calls, not the Folio data layer.
import * as files from 'node:fs'
import { createHash } from 'node:crypto'

export const fs = {
  OpenMode: {},
  accessSync: files.existsSync,
  mkdirSync: path => files.mkdirSync(path, { recursive: true }),
  openSync: path => ({ fd: files.openSync(path, 'w') }),
  writeSync: (fd, bytes) => files.writeSync(fd, new Uint8Array(bytes)),
  closeSync: file => files.closeSync(file.fd),
  readTextSync: path => files.readFileSync(path, 'utf8'),
  readText: async (path, range) => {
    const bytes = files.readFileSync(path)
    return (range ? bytes.subarray(range.offset, range.offset + range.length) : bytes).toString()
  },
  listFileSync: files.readdirSync,
  statSync: files.statSync,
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
