import { useRef, useState, type DragEvent } from 'react'
import { Confirm, Edit } from './controls.tsx'
import { iban, nice, plural } from './format.ts'
import { useApp } from './hooks.ts'
import { Unread } from './unread.tsx'

const Good = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>

export function StatementsView({ refresh }: { refresh: () => Promise<void> }) {
  const { state: { files, formats, nextcloud }, send } = useApp()
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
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
        <p>Drop files here, or choose them. DKB’s PDFs are read right away. For PDFs of another bank, you mark two bookings once. CSV and Excel exports work for most banks. Depot documents (Wertpapierabrechnung, Sparplan, Depotauszug) go to your portfolio. From PayPal, download your activity as CSV (Activity, Download, Custom): each PayPal payment on your bank statement is then replaced by the store it was for.</p>
        <input ref={input} type="file" multiple accept=".pdf,.csv,.xlsx,.txt" hidden onChange={(e) => void upload(e.target.files)} />
        <button type="button" className="btn" disabled={busy} onClick={() => input.current!.click()}>{busy ? 'Reading…' : 'Choose files'}</button>
        {error && <p className="err" role="alert">{error}</p>}
        {!nextcloud && <p className="small soft hint">Or let the app read them from your Nextcloud: connect a folder in <a className="link" href="#settings">Settings</a>.</p>}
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
    </>
  )
}
