import { useState } from 'react'
import type { FileInfo } from '../shared/types.ts'
import { plural } from './format.ts'
import { useApp } from './hooks.ts'
import { teachUrl } from './teach.tsx'

interface Folder { name: string; path: string; folders: Folder[]; files: FileInfo[]; count: number }

/** The folders below `root`, which is where reading starts. Folders above it are of no interest. */
function treeOf(files: FileInfo[], root: string): Folder {
  const top: Folder = { name: '', path: root, folders: [], files: [], count: 0 }
  for (const f of files) {
    const inside = f.path!.startsWith(root)
    let at = top, path = inside ? root : ''
    at.count++
    for (const name of f.path!.slice(path.length).split('/').slice(0, -1)) {
      path += `${name}/`
      let next = at.folders.find((x) => x.path === path)
      if (!next) at.folders.push(next = { name, path, folders: [], files: [], count: 0 })
      next.count++
      at = next
    }
    at.files.push(f)
  }
  const sort = (f: Folder) => { f.folders.sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true })); f.files.sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true })); f.folders.forEach(sort) }
  sort(top)
  return top
}

const Chevron = <svg className="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>

/** Files that could not be read, as they lie in Nextcloud, and what the user excluded */
export function Unread({ refresh }: { refresh: () => Promise<void> }) {
  const { state: { files, excluded, nextcloud }, edit } = useApp()
  const failed = files.filter((f) => f.error), uploaded = failed.filter((f) => !f.path)
  const folder = nextcloud?.folder.split('/').filter(Boolean).join('/').normalize()
  const root = folder ? `${folder}/` : ''
  const tree = treeOf(failed.filter((f) => f.path), root)
  const short = (path: string) => (path.startsWith(root) ? path.slice(root.length) : path).replace(/\/$/, '')
  if (!failed.length && !excluded.length) return null
  return (
    <section className="panel folds">
      <header><h2>Not read</h2><span className="small soft">{plural(failed.length, 'file')}</span></header>
      {failed.length > 0 ? <p className="small soft tip-line">Teach one statement of a layout, and all others like it leave this list. Exclude folders that hold no statements.</p> : <p className="small soft tip-line">Every file was read.</p>}
      {tree.count > 0 && <ul className="tree">
        {tree.folders.map((f) => <Branch key={f.path} folder={f} open={failed.length <= 8 || (tree.folders.length === 1 && !tree.files.length)} />)}
        <Files files={tree.files} />
      </ul>}
      {uploaded.length > 0 && <ul className="tree">
        {tree.count > 0 && <li className="why">Uploaded by you</li>}
        <Files files={uploaded} />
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
  const { state: { files }, edit } = useApp()
  const [open, setOpen] = useState(first)
  const read = files.filter((f) => !f.error && f.path?.startsWith(folder.path)).length
  return (
    <li>
      <div className="row">
        <button type="button" className="folder" aria-expanded={open} onClick={() => setOpen(!open)}>{Chevron}<span><b>{folder.name}</b> <span className="small soft">{folder.count} not read{read > 0 && `, ${read} read`}</span></span></button>
        <button type="button" className="link" aria-label={`Exclude folder ${folder.name}`} onClick={() => void edit('path.exclude', { path: folder.path, on: true })}>Exclude folder</button>
      </div>
      {open && <ul>{folder.folders.map((f) => <Branch key={f.path} folder={f} open={folder.folders.length === 1 && !folder.files.length} />)}<Files files={folder.files} /></ul>}
    </li>
  )
}

function Files({ files }: { files: FileInfo[] }) {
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
