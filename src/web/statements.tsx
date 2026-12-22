import { useRef, useState, type DragEvent } from 'react'
import { Confirm, Edit, Field, LineForm } from './controls.tsx'
import { eur, nice, plural, signed } from './format.ts'
import { useApp } from './hooks.ts'
import type { AccountKind } from '../shared/types.ts'
import { Unread } from './unread.tsx'

const Good = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
const KINDS: [AccountKind, string][] = [['bank', 'Bank account'], ['savings', 'Tagesgeld'], ['none', 'Not in total']]
const iban = (s: string) => (s.length > 12 ? `${s.slice(0, 4)} … ${s.slice(-4)}` : s)

export function StatementsView({ signOut, refresh }: { signOut: () => void; refresh: () => Promise<void> }) {
  const { state: { files, formats, nextcloud, names, spending, passwordLogin, wealth }, send, edit } = useApp()
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [connecting, setConnecting] = useState(false)
  const [all, setAll] = useState(false)

  const upload = async (list: FileList | null) => {
    if (!list?.length) return
    const form = new FormData()
    for (const f of list) form.append('file', f)
    setBusy(true)
    setError((await send('POST', '/statements', form)) ?? '')
    setBusy(false)
    if (input.current) input.current.value = ''
  }
  const drag = { onDragOver: (e: DragEvent) => { e.preventDefault(); setOver(true) }, onDragLeave: () => setOver(false), onDrop: (e: DragEvent) => { e.preventDefault(); setOver(false); void upload(e.dataTransfer.files) } }
  const read = files.filter((f) => !f.error)
  const shown = all ? read : read.slice(0, 12)
  return (
    <>
      <h1>Statements</h1>
      <section className={over ? 'panel drop over' : 'panel drop'} {...drag}>
        <header><h2>Add statements</h2></header>
        <p>Drop files here, or choose them. DKB’s PDFs are read right away. For PDFs of another bank, you mark two bookings once. CSV and Excel exports work for most banks. Depot documents (Wertpapierabrechnung, Sparplan, Depotauszug) go to your portfolio.</p>
        <input ref={input} type="file" multiple accept=".pdf,.csv,.xlsx,.txt" hidden onChange={(e) => void upload(e.target.files)} />
        <button type="button" className="btn" disabled={busy} onClick={() => input.current!.click()}>{busy ? 'Reading…' : 'Choose files'}</button>
        {error && <p className="err" role="alert">{error}</p>}
      </section>
      <section className="panel">
        <header><h2>Nextcloud folder</h2>{nextcloud && !nextcloud.fromEnv && !connecting && <span className="acts"><button type="button" className="link" onClick={() => setConnecting(true)}>Change</button><Confirm sure="Disconnect" onConfirm={() => void send('DELETE', '/nextcloud')}>Disconnect</Confirm></span>}</header>
        {nextcloud && !connecting ? <p><b>/{nextcloud.folder.replace(/^\/+/, '')}</b> on {nextcloud.url.replace(/^https?:\/\//, '')}, as {nextcloud.user}. Refresh reads files it has not seen before, also from subfolders.</p> : (
          <>
            <p>Connect the folder with your statements, and the app reads them. Refresh looks for new ones. Create an app password in Nextcloud under Settings, Security.</p>
            <LineForm action="Connect" submit={async (f) => { const problem = await send('PUT', '/nextcloud', { url: f.text('url'), user: f.text('user'), password: f.text('password'), folder: f.text('folder') }); if (!problem) { setConnecting(false); void refresh() } return problem }}>
              <Field label="Address"><input name="url" inputMode="url" placeholder="https://cloud.example.org" defaultValue={nextcloud?.url} required /></Field>
              <Field label="User name"><input name="user" autoComplete="off" defaultValue={nextcloud?.user} required /></Field>
              <Field label="App password"><input name="password" type="password" autoComplete="new-password" placeholder={nextcloud ? 'unchanged' : ''} required={!nextcloud} /></Field>
              <Field label="Folder"><input name="folder" placeholder="Finanzen/Kontoauszüge" defaultValue={nextcloud?.folder} /></Field>
            </LineForm>
          </>
        )}
      </section>
      <Unread refresh={refresh} />
      {read.length > 0 && (
        <section className="panel">
          <header><h2>Statements read</h2><span className="small soft">{plural(read.length, 'file')}</span></header>
          <div className="scroll"><table className="list"><thead><tr><th>File</th><th className="hide-s">Account</th><th className="hide-s">Period</th><th className="num hide-s">Bookings</th><th>Check</th><th /></tr></thead><tbody>
            {shown.map((f) => (
              <tr key={f.id}>
                <td className="wrap">{f.name}</td>
                <td className="hide-s">{f.bank ?? '–'}{f.depot && <span className="small soft block">Depot: {f.depot}</span>}{f.iban && f.iban !== 'DEMO' && <span className="small soft block">{iban(f.iban)}</span>}</td>
                <td className="hide-s">{f.depot && f.from && f.to ? (f.from === f.to ? nice(f.from) : `${nice(f.from)} – ${nice(f.to)}`) : f.from && f.to ? <><Edit kind="date" value={f.from} label={`Start of ${f.name}`} save={(from) => send('PUT', `/statements/${f.id}`, { from })} /> – <Edit kind="date" value={f.to} label={`End of ${f.name}`} save={(to) => send('PUT', `/statements/${f.id}`, { to })} /></> : '–'}</td>
                <td className="num hide-s">{f.bookings}{f.elsewhere > 0 && <span className="small soft block">{f.elsewhere} also in another file</span>}</td>
                <td>{f.checked ? <span className="state"><Good />Adds up</span> : f.depot ? <span className="state soft" data-tip={f.bookings ? 'It prints no price in euros to multiply the shares with.' : 'It changes no shares. The money is in your bank statements.'}>{f.bookings ? 'Not checked' : 'Nothing to add'}</span> : <span className="state soft" data-tip="This file has no balances to compare the bookings with.">No balances</span>}</td>
                <td className="num"><Confirm sure="Remove" label={`Remove ${f.name}`} onConfirm={() => void send('DELETE', `/statements/${f.id}`)}>Remove</Confirm></td>
              </tr>
            ))}
          </tbody></table></div>
          {read.length > 12 && <button type="button" className="link more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${read.length}`}</button>}
          <p className="small soft hint">Opening balance plus every booking must equal the closing balance. If not, nothing from that file is used. Where the periods of two files of one account overlap, each booking counts once.</p>
        </section>
      )}
      {formats.length > 0 && (
        <section className="panel">
          <header><h2>Formats you taught</h2></header>
          <table className="list"><tbody>{formats.map((f) => (
            <tr key={f.id}><td className="wrap">{f.bank}<span className="small soft block">since {nice(f.added)}</span></td>
              <td className="num soft">{plural(f.files, 'statement')}</td>
              <td className="num"><Confirm sure="Remove" label={`Remove the format of ${f.bank}`} onConfirm={() => void send('DELETE', `/formats/${f.id}`)}>Remove</Confirm></td></tr>
          ))}</tbody></table>
          <p className="small soft hint">If a bank changes its layout, teach the new one as well. The old one stays for older statements.</p>
        </section>
      )}
      {wealth.accounts.length > 0 && (
        <section className="panel">
          <header><h2>Banks and accounts</h2></header>
          <table className="list accounts"><tbody>{wealth.accounts.map((a) => (
            <tr key={a.id}>
              <td className="wrap">{a.bank}<span className="small soft block">{a.iban && a.iban !== 'DEMO' ? `${iban(a.iban)}, ` : ''}as of {nice(a.asOf)}{a.since !== 0 && `, and ${signed(a.since)} moved ${a.since > 0 ? 'here' : 'away'} after it`}</span></td>
              <td><select className="small-select" aria-label={`What is ${a.bank}${a.iban ? ` ${iban(a.iban)}` : ''}?`} value={a.kind} onChange={(e) => void edit('account.kind', { account: a.id, kind: e.target.value })}>
                {KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select></td>
              <td className="num">{a.balance == null ? <span className="soft">No balance in its files</span> : eur(a.balance)}</td>
              <td className="num"><Confirm sure={`Remove with ${plural(a.files, 'statement')}`} label={`Remove ${a.bank}${a.iban ? ` ${iban(a.iban)}` : ''}`} onConfirm={() => void send('DELETE', `/accounts/${encodeURIComponent(a.id)}`)}>Remove</Confirm></td>
            </tr>
          ))}</tbody></table>
          <p className="small soft hint">Tagesgeld accounts are left out of your bank balance and appear under <a className="link" href="#tagesgeld">Tagesgeld</a> instead. Removing an account takes out all its statements and bookings. Its files stay in Nextcloud and are listed under “Excluded”, where you can bring them back.</p>
        </section>
      )}
      <section className="panel">
        <header><h2>Your name</h2></header>
        <p>Transfers between accounts in this name are neither spending nor income. It is read from your statements.</p>
        <p className="plan">{names.map((n, i) => <span key={n}><Edit kind="text" value={n} optional label="Your name" save={(v) => send('PUT', '/names', { names: names.map((x, j) => (j === i ? v ?? '' : x)) })} /> </span>)}<Edit key={names.length} kind="text" value={null} optional empty={names.length ? 'Add another spelling' : 'Add your name'} label="Your name" save={(v) => send('PUT', '/names', { names: [...names, v ?? ''] })} /></p>
      </section>
      <section className="panel">
        <header><h2>Categories</h2></header>
        <table className="list"><tbody>{spending.categories.map((c) => (
          <tr key={c}><td className="wrap"><Edit kind="text" value={c} label="Category" save={(to) => edit('category.rename', { name: c, to })} /></td>
            <td className="num soft">{plural(Object.values(spending.stores).filter((s) => s.category === c).length, 'store')}</td>
            <td className="num"><button type="button" className="link" aria-label={`Remove ${c}`} onClick={() => void edit('category.remove', { name: c })}>Remove</button></td></tr>
        ))}</tbody></table>
      </section>
      {passwordLogin && <button type="button" className="btn alt" onClick={signOut}>Sign out</button>}
    </>
  )
}
