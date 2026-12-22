import { UserError } from './errors.ts'

export interface Connection { url: string; user: string; password: string; folder: string }
export interface RemoteFile { path: string; name: string; etag: string }

export const MAX_BYTES = 20 * 1024 * 1024
const READABLE = /\.(pdf|csv|xlsx?|txt)$/i

const unxml = (s: string) => s.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, dec, hex, name) =>
  dec ? String.fromCodePoint(+dec) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ({ quot: '"', amp: '&', lt: '<', gt: '>', apos: "'" } as Record<string, string>)[name] ?? all)
const tag = (xml: string, name: string) => xml.match(new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'i'))?.[1]

/** Paths are compared decoded: Nextcloud writes "%c3%bc" and "@" where encodeURIComponent writes "%C3%BC" and "%40". */
function decoded(path: string) {
  try { return decodeURIComponent(path).normalize() } catch { return path }
}

/** Path within the user's files, from the address a file is stored with */
export const homePath = (pathname: string) => decoded(pathname).replace(/^.*?\/remote\.php\/dav\/files\/[^/]+\//, '')

/** Requests at the same time. More would keep a small server busy without being quicker. */
export const AT_ONCE = 6

export class Nextcloud {
  #free = AT_ONCE
  readonly #waiting: (() => void)[] = []
  readonly #root: URL
  readonly #auth: string
  constructor(c: Connection) {
    const base = c.url.replace(/\/+$/, '').replace(/\/(?:index\.php|apps|remote\.php)(?:\/.*)?$/, '')
    const folder = c.folder.split('/').filter(Boolean).map((p) => encodeURIComponent(p) + '/').join('')
    this.#root = new URL(`${base}/remote.php/dav/files/${encodeURIComponent(c.user)}/${folder}`)
    this.#auth = 'Basic ' + Buffer.from(`${c.user}:${c.password}`).toString('base64')
  }

  /** Asks and reads the answer when it is this request's turn */
  async #request<T>(url: URL, init: RequestInit, read: (res: Response) => Promise<T>): Promise<T> {
    if (this.#free) this.#free--
    else await new Promise<void>((go) => this.#waiting.push(go))
    try { return await read(await this.#send(url, init)) } finally {
      const next = this.#waiting.shift()
      if (next) next()
      else this.#free++
    }
  }

  async #send(url: URL, init: RequestInit) {
    // Following a redirect could hand the password to another server.
    const ask = () => fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(30_000), headers: { ...init.headers, Authorization: this.#auth } })
    let res: Response
    try {
      // The server may just have closed a connection that was kept open, so one more try. All requests only read.
      res = await ask().catch((e) => { if (e?.name === 'TimeoutError') throw e; return ask() })
    } catch {
      throw new UserError(`Nextcloud at ${url.host} cannot be reached.`)
    }
    if (res.status === 401) throw new UserError('Nextcloud refused the user name or app password.')
    if (res.status === 404) throw new UserError('This folder does not exist in Nextcloud.')
    if (!res.ok) throw new UserError(`Nextcloud answered with an error (${res.status}).`)
    return res
  }

  /** All statement files in the folder and up to four levels below it, except those to `skip` */
  async list(skip: (path: string) => boolean = () => false): Promise<RemoteFile[]> {
    const walk = async (url: URL, depth: number): Promise<RemoteFile[]> => {
      const found: (RemoteFile | Promise<RemoteFile[]>)[] = []
      const xml = await this.#request(url, {
        method: 'PROPFIND', headers: { Depth: '1', 'Content-Type': 'application/xml' },
        body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/><d:resourcetype/></d:prop></d:propfind>',
      }, (res) => res.text())
      for (const [, item] of xml.matchAll(/<(?:[\w-]+:)?response(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi)) {
        const child = new URL(unxml(tag(item, 'href') ?? ''), url)
        // Never leave the chosen folder, whatever the server lists.
        if (child.origin !== this.#root.origin || !decoded(child.pathname).startsWith(decoded(this.#root.pathname))) continue
        if (skip(homePath(child.pathname))) continue
        if (/<(?:[\w-]+:)?collection\b/i.test(item)) {
          if (decoded(child.pathname) !== decoded(url.pathname) && depth < 4) found.push(walk(child, depth + 1))
        } else {
          const name = decoded(child.pathname.split('/').at(-1)!)
          if (READABLE.test(name) && !name.startsWith('.')) found.push({ path: child.pathname, name, etag: unxml(tag(item, 'getetag') ?? '') })
        }
      }
      return (await Promise.all(found)).flat()
    }
    return walk(this.#root, 0)
  }

  /** The file, or null when it is larger than a statement can be */
  async download(path: string): Promise<Uint8Array | null> {
    return this.#request(new URL(path, this.#root), { method: 'GET' }, async (res) => {
      if (Number(res.headers.get('content-length')) > MAX_BYTES) { await res.body?.cancel(); return null }
      const bytes = new Uint8Array(await res.arrayBuffer())
      return bytes.length > MAX_BYTES ? null : bytes
    })
  }
}
