import { useState } from 'react'
import type { FileInfo } from '../shared/types.ts'
import { nice, plural } from './format.ts'
import { useApp } from './hooks.ts'
import { teachUrl } from './teach.tsx'

/** `files` lie directly in it; the counts include the folders below */
interface Folder { name: string; path: string; folders: Folder[]; files: FileInfo[]; failed: number; read: number }

/** The folders below `root`, which is where reading starts. Folders above it are of no interest. */
function treeOf(files: FileInfo[], root: string): Folder {
  const top: Folder = { name: '', path: root, folders: [], files: [], failed: 0, read: 0 }
  for (const f of files) {
    const inside = f.path!.startsWith(root)
    let at = top, path = inside ? root : ''
    const kind = f.error ? 'failed' : 'read'
    at[kind]++
    for (const name of f.path!.slice(path.length).split('/').slice(0, -1)) {
      path += `${name}/`
      let next = at.folders.find((x) => x.path === path)
      if (!next) at.folders.push(next = { name, path, folders: [], files: [], failed: 0, read: 0 })
      next[kind]++
      at = next
    }
    at.files.push(f)
  }
  const sort = (f: Folder) => { f.folders.sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true })); f.files.sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true })); f.folders.forEach(sort) }
  sort(top)
  return top
}

const Chevron = <svg className="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>

/** All files as they lie in Nextcloud, with what could not be read and what the user excluded */
export function Unread({ refresh }: { refresh: () => Promise<void> }) {
  const { state: { files, excluded, nextcloud }, edit } = useApp()
  const failed = files.filter((f) => f.error), uploaded = failed.filter((f) => !f.path)
  const folder = nextcloud?.folder.split('/').filter(Boolean).join('/').normalize()
  const root = folder ? `${folder}/` : ''
  const out = (path: string) => excluded.some((e) => (e.endsWith('/') ? path.startsWith(e) : path === e))
  const tree = treeOf(files.filter((f) => f.path && !out(f.path)), root), any = tree.failed + tree.read > 0
  const short = (path: string) => (path.startsWith(root) ? path.slice(root.length) : path).replace(/\/$/, '')
  if (!any && !uploaded.length && !excluded.length) return null
  return (
    <section className="panel folds">
      <header><h2>{any ? 'Your folders' : 'Not read'}</h2><span className="small soft">{failed.length ? `${plural(failed.length, 'file')} not read` : any ? 'Every file was read' : ''}</span></header>
      {failed.length > 0 && <p className="small soft tip-line">Teach one statement of a layout, and all others like it are read too. Exclude folders that hold no statements.</p>}
      {any && <ul className="tree">
        {tree.folders.map((f) => <Branch key={f.path} folder={f} open={f.failed > 0 && (failed.length <= 8 || (tree.folders.length === 1 && !tree.files.length))} />)}
        <Files files={tree.files} />
      </ul>}
      {uploaded.length > 0 && <ul className="tree">
        {any && <li className="why">Uploaded by you</li>}
        <Failed files={uploaded} />
      </ul>}
      {excluded.length > 0 && (
        <details>
          <summary>{Chevron}<b>Excluded</b><b className="num">{excluded.length}</b></summary>
          <ul className="tree">{excluded.map((path) => (
            <li key={path} className="row"><span>{short(path)}{path.endsWith('/') && <span className="small soft"> folder</span>}</span>
              <button type="button" className="link" aria-label={`Read ${short(path)} again`} onClick={async () => { if (!(await edit('path.exclude', { path, on: false }))) await refresh() }}>Read again</button></li>
          ))}</ul>
        </details>
      )}
    </section>
  )
}

function Branch({ folder, open: first }: { folder: Folder; open: boolean }) {
  const { edit } = useApp()
  const [open, setOpen] = useState(first)
  const { failed, read } = folder
  return (
    <li>
      <div className="row">
        <button type="button" className="folder" aria-expanded={open} onClick={() => setOpen(!open)}>{Chevron}<span><b>{folder.name}</b> <span className="small soft">{!failed ? read === 1 ? '1 file, read' : `all ${read} read` : `${failed} not read${read > 0 ? `, ${read} read` : ''}`}</span></span></button>
        <button type="button" className="link" aria-label={`Exclude folder ${folder.name}`} onClick={() => void edit('path.exclude', { path: folder.path, on: true })}>Exclude folder</button>
      </div>
      {open && <ul>{folder.folders.map((f) => <Branch key={f.path} folder={f} open={f.failed > 0 && folder.folders.length === 1 && !folder.files.length} />)}<Files files={folder.files} /></ul>}
    </li>
  )
}

/** Unread files first; the read ones stay folded while something is left to do. */
function Files({ files }: { files: FileInfo[] }) {
  const [all, setAll] = useState(false)
  const failed = files.filter((f) => f.error), read = files.filter((f) => !f.error)
  return (
    <>
      <Failed files={failed} />
      {read.length > 0 && failed.length > 0 && <li className="row"><button type="button" className="folder" aria-expanded={all} onClick={() => setAll(!all)}>{Chevron}<span className="small soft">{plural(read.length, 'file')} read</span></button></li>}
      {(all || !failed.length) && read.map((f) => (
        <li key={f.id} className="row done"><span>{f.name}</span><span className="small soft">{f.bank}{f.depot && ', Depot'}{f.to && `, ${nice(f.to)}`}</span></li>
      ))}
    </>
  )
}

function Failed({ files }: { files: FileInfo[] }) {
  const { send, edit } = useApp()
  // Usually a whole folder fails for one reason; then it is said once.
  const same = files.length > 1 && files.every((f) => f.error === files[0].error)
  return (
    <>
      {same && <li className="why">{files[0].error}</li>}
      {files.map((f) => (
        <li key={f.id} className="row">
          <span>{f.name}{!same && <span className="small soft block">{f.error}</span>}</span>
          {f.teachable && <a className="btn alt teach-link" href={teachUrl(f.id)} aria-label={`Teach the format of ${f.name}`}>Teach</a>}
          {f.path ? <button type="button" className="link" aria-label={`Ignore ${f.name}`} onClick={() => void edit('path.exclude', { path: f.path, on: true })}>Ignore</button>
            : <button type="button" className="link" aria-label={`Remove ${f.name}`} onClick={() => void send('DELETE', `/statements/${f.id}`)}>Remove</button>}
        </li>
      ))}
    </>
  )
}
