import assert from 'node:assert/strict'
import test from 'node:test'
import { capabilityCues } from '../lib/tool-discovery-cues.js'

function purposeMap(definitions) {
  const catalog = new Map(definitions.map((row) => [row.name, row]))
  const groups = new Map()
  const unattributed = []
  for (const row of definitions) {
    if (row.owner === undefined) unattributed.push(row)
    else {
      if (!groups.has(row.owner)) groups.set(row.owner, [])
      groups.get(row.owner).push({ name: row.name })
    }
  }
  return capabilityCues(catalog, { groups: [...groups].map(([server, names]) => ({ server, names })), unattributed })
}

test('purpose budget reserves source breadth before taking more host examples', () => {
  const hostPurpose = 'Read a current local record. ' + 'Local metadata stays read-only. '.repeat(4)
  assert.ok(hostPurpose.trim().length <= 160)
  const hostRows = Array.from({ length: 12 }, (_, i) => ({ name: `unfamiliar_host_${i}`, description: hostPurpose.trim() }))
  const mcp = { name: 'mcp__unknown_source__p0', owner: 'unknown_source', description: 'Read an external record.' }
  const cues = purposeMap([...hostRows, mcp])
  assert.ok(cues.text.length <= 800)
  assert.ok(cues.text.includes(JSON.stringify(mcp.description)), 'a fitting missing-source example cannot be crowded out by repeated host entries')
  assert.ok(cues.text.includes(JSON.stringify(hostPurpose.trim())))
})

test('a source can use a later whole short example when its first valid quotation cannot fit', () => {
  const owners = ['budget_a', 'budget_b', 'budget_c']
  const rows = [
    ...owners.slice(0, 2).map((owner) => ({ name: `mcp__${owner}__r`, owner, description: 'Read this current metadata record without modifying it. ' + 'Its values come from the current source. '.repeat(2) })),
    { name: 'mcp__budget_c__a', owner: 'budget_c', description: 'Inspect ' + 'the extended record with complete context '.repeat(5) + 'now.' },
    { name: 'mcp__budget_c__b', owner: 'budget_c', description: 'Read short state.' },
  ]
  const cues = purposeMap(rows)
  assert.ok(cues.text.length <= 800)
  assert.ok(cues.text.includes(JSON.stringify(rows.at(-1).name)))
  assert.ok(cues.text.includes(JSON.stringify(rows.at(-1).description)))
})

test('small unfamiliar source groups are limited by the common budget, not a hard-coded three-owner ceiling', () => {
  const owners = ['opaque_a', 'opaque_b', 'opaque_c', 'opaque_d']
  const definitions = owners.map((owner) => ({ name: `mcp__${owner}__r`, owner, description: 'Read the current record.' }))
  const cues = purposeMap(definitions)
  assert.ok(cues.text.length <= 800)
  for (const { name } of definitions) assert.ok(cues.text.includes(JSON.stringify(name)), 'every complete source example that fits the small inventory can be shown')
})
