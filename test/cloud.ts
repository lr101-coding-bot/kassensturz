import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

/** A made-up Nextcloud of the user "erika". `files` maps paths to contents and may change while it runs. */
export async function fakeCloud(files: Map<string, Uint8Array>) {
  const home = '/remote.php/dav/files/erika/', seen = { downloads: 0, folders: [] as string[], now: 0, most: 0, drop: 0 }
  const escape = (path: string) => home + path.split('/').map(encodeURIComponent).join('/')
  const server = createServer(async (req, res) => {
    // Closes that many connections without an answer
    if (seen.drop) { seen.drop--; req.socket.destroy(); return }
    seen.most = Math.max(seen.most, ++seen.now)
    await new Promise((done) => setTimeout(done, 2))
    seen.now--
    const path = decodeURIComponent(req.url!).slice(home.length)
    if (req.method === 'GET') { seen.downloads++; const bytes = files.get(path); return bytes ? res.end(bytes) : res.writeHead(404).end() }
    seen.folders.push(path)
    const inside = [...files.keys()].filter((f) => f.startsWith(path)).map((f) => f.slice(path.length))
    const item = (href: string, prop: string) => `<d:response><d:href>${escape(href)}</d:href><d:propstat><d:prop>${prop}</d:prop></d:propstat></d:response>`
    const folders = new Set(inside.filter((f) => f.includes('/')).map((f) => `${path}${f.split('/')[0]}/`))
    res.writeHead(207).end(`<d:multistatus xmlns:d="DAV:">${[path, ...folders].map((f) => item(f, '<d:resourcetype><d:collection/></d:resourcetype>')).join('')}${inside.filter((f) => !f.includes('/')).map((f) => item(path + f, `<d:getetag>&quot;${files.get(path + f)!.length}&quot;</d:getetag><d:resourcetype/>`)).join('')}</d:multistatus>`)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => server.close() }
}
