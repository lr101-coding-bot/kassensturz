import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../src/server/app.ts'
import { Db } from '../src/server/db.ts'
import type { State } from '../src/shared/types.ts'
import { contrast, inBothModes, palette, readable } from '../src/web/colors.ts'

test('colours are saved, checked, reset and undone', async () => {
  const none = async () => { throw new Error() }
  const app = createApp({ db: new Db(':memory:'), today: () => '2026-03-10', prices: { history: none, find: none } })
  const send = async (path: string, body: unknown = {}) => (await (await app.request(`http://app.test/api${path}`, { method: 'POST', headers: { 'x-kassensturz': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as { state: State; error?: string }
  let { state } = await send('/edit/look.set', { field: 'brand', value: '#2F8F5B' })
  assert.deepEqual(state.look, { brand: '#2f8f5b', ground: null, groundDark: null })
  assert.equal(state.synced, null)
  const name = state.spending.categories[0]
  assert.deepEqual((await send('/edit/category.color', { name, value: '#aa3366' })).state.spending.colors, { [name]: '#aa3366' })
  assert.deepEqual((await send('/edit/category.rename', { name, to: 'Neu' })).state.spending.colors, { Neu: '#aa3366' }, 'a renamed category keeps its colour')
  for (const value of ['red', '#fff', '#12345g', 'url(x)', 5, undefined]) assert.ok((await send('/edit/look.set', { field: 'ground', value })).error)
  assert.ok((await send('/edit/look.set', { field: 'ink', value: '#000000' })).error)
  assert.ok((await send('/edit/category.color', { name: 'Unknown', value: '#000000' })).error)
  ;({ state } = await send('/edit/look.set', { field: 'brand', value: null }))
  assert.equal(state.look.brand, null)
  assert.equal((await send('/undo')).state.look.brand, '#2f8f5b')
  assert.deepEqual((await send('/edit/category.color', { name: 'Neu', value: null })).state.spending.colors, {})
})

test('text stays readable on any chosen colour', () => {
  assert.deepEqual([palette({ brand: null, ground: null, groundDark: null }, false), palette({ brand: null, ground: null, groundDark: null }, true)], [{}, {}])
  const steps = ['00', '40', '80', 'c0', 'ff']
  for (const r of steps) for (const g of steps) for (const b of steps) {
    const hex = `#${r}${g}${b}`
    for (const dark of [false, true]) {
      const p = palette({ brand: hex, ground: hex, groundDark: hex }, dark), [ink, soft] = dark ? ['#f3f0e8', '#aaa397'] : ['#221d16', '#675f54']
      for (const area of [p.ground, p.panel ?? '#ffffff', p.sunk]) assert.ok(contrast(area, soft) >= 4.4, `${hex} ${dark} ${area}`)
      for (const area of [p.tint, p.seg]) assert.ok(contrast(area, ink) >= 4.5, `${hex} ${dark} ${area}`)
      for (const area of [p.brand, p['brand-h']]) assert.ok(contrast(area, p['on-brand']) >= 4.5, `${hex} ${dark} ${area} ${p['on-brand']}`)
      assert.ok(contrast(p.brand, p.panel ?? '#ffffff') >= 1.5)
      assert.equal(readable(p.ground, dark), p.ground, 'a colour that was adjusted once stays')
    }
    assert.match(inBothModes(hex), /^light-dark\(#[\da-f]{6}, #[\da-f]{6}\)$/)
  }
})
