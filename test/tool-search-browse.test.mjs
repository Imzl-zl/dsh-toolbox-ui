import assert from 'node:assert/strict'
import test from 'node:test'
import { BROWSE_PROTOCOL, browseCatalog } from '../lib/tool-search-browse.js'
import { buildCatalog } from '../lib/tool-search-index.js'

const OPTIONS = { timeout: 60_000 }

function catalogOf(entries) {
  return new Map(entries.map((entry) => [entry.name, entry]))
}

test('browse returns read-only metadata with declared arguments from refs and branches', OPTIONS, () => {
  const schema = {
    type: 'object',
    $defs: {
      filter: {
        type: 'object',
        properties: {
          status: { type: 'string' },
          cursor: { type: 'string' },
        },
      },
    },
    properties: {
      target: { type: 'string' },
    },
    allOf: [
      { $ref: '#/$defs/filter' },
      {
        oneOf: [
          { properties: { dryRun: { type: 'boolean' } } },
          { properties: { force: { type: 'boolean' } } },
        ],
      },
    ],
  }
  const entry = {
    name: 'mcp__opaque__act',
    description: 'Act on one current record.',
    parameters: schema,
  }
  const catalog = buildCatalog([entry], true)
  const ownerOf = new Map([[entry.name, 'opaque']])
  const before = JSON.stringify({ catalog: [...catalog], ownerOf: [...ownerOf] })

  const value = browseCatalog(catalog, {
    ownerOf,
    revision: 'revision-1',
    scopeIdentity: 'scope-1',
    limit: 10,
    stem: true,
    toolName: 'tool_search',
  })

  assert.equal(value.protocol, BROWSE_PROTOCOL)
  assert.equal(value.total, 1)
  assert.deepEqual(value.entries[0].argumentNames, ['target', 'status', 'cursor', 'dryRun', 'force'])
  assert.equal(value.entries[0].argumentCount, 5)
  assert.equal(value.entries[0].purpose, entry.description)
  assert.equal(value.nextCursor, null)
  assert.equal(JSON.stringify({ catalog: [...catalog], ownerOf: [...ownerOf] }), before)
})

test('browse decodes local reference URI fragments and includes explicitly required field names', OPTIONS, () => {
  const schema = {
    type: 'object',
    $defs: {
      'filter criteria': {
        type: 'object',
        properties: {
          limit: { type: 'integer' },
          cursor: { type: 'string' },
        },
        required: ['tenant'],
      },
    },
    properties: {
      target: { type: 'string' },
    },
    allOf: [
      { $ref: '#/$defs/filter%20criteria' },
      { required: ['required_only'], additionalProperties: true },
      {
        oneOf: [
          { properties: { dryRun: { type: 'boolean' } } },
          { properties: { force: { type: 'boolean' } } },
        ],
      },
    ],
  }
  const entry = { name: 'mcp__opaque__encoded', description: 'Act on one record.', parameters: schema }
  const value = browseCatalog(buildCatalog([entry], true), {
    ownerOf: new Map([[entry.name, 'opaque']]),
    revision: 'revision-encoded',
    scopeIdentity: 'scope-encoded',
    limit: 10,
    stem: true,
    toolName: 'tool_search',
  })
  assert.deepEqual(value.entries[0].argumentNames, [
    'target', 'required_only', 'limit', 'cursor', 'tenant', 'dryRun', 'force',
  ])
  assert.equal(value.entries[0].argumentCount, 7)
})

test('browse keeps names usable when a long description has no reliable whole quotation', OPTIONS, () => {
  const description = 'Read one record. '
    + 'Only the active project is allowed and no write operation may be issued. '.repeat(6)
  const entry = { name: 'mcp__opaque__long', description, parameters: { type: 'object' } }
  const value = browseCatalog(buildCatalog([entry], true), {
    ownerOf: new Map([[entry.name, 'opaque']]),
    revision: 'revision-long',
    scopeIdentity: 'scope-long',
    limit: 10,
    stem: true,
    toolName: 'tool_search',
  })
  assert.equal(value.entries[0].name, entry.name)
  assert.equal(value.entries[0].purpose, null)
  assert.match(value.instruction, /Already loaded tools can be called directly/)
  assert.match(value.instruction, /select:<exact name>/)
})

test('browse ordering is deterministic for reordered catalogs and query matches', OPTIONS, () => {
  const entries = [
    { name: 'mcp__z__read_b', description: 'Read current beta records.', parameters: { type: 'object', properties: { beta: {} } } },
    { name: 'mcp__a__read_a', description: 'Read current alpha records.', parameters: { type: 'object', properties: { alpha: {} } } },
    { name: 'mcp__m__write', description: 'Write current records.', parameters: { type: 'object', properties: { value: {} } } },
  ]
  const ownerOf = new Map(entries.map((entry) => [entry.name, entry.name.split('__')[1]]))
  const options = {
    ownerOf,
    revision: 'same-content',
    scopeIdentity: 'same-scope',
    query: 'current records',
    limit: 10,
    stem: true,
    toolName: 'tool_search',
  }
  const forward = browseCatalog(buildCatalog(entries, true), options)
  const reverse = browseCatalog(buildCatalog([...entries].reverse(), true), options)
  assert.deepEqual(reverse.entries, forward.entries)
})

test('browse cursors are bound to scope, revision, query and exact server filter', OPTIONS, () => {
  const entries = Array.from({ length: 5 }, (_, index) => ({
    name: `mcp__source__item_${index}`,
    description: `Read current item ${index}.`,
    parameters: { type: 'object', properties: { item: {} } },
  }))
  const catalog = buildCatalog(entries, true)
  const ownerOf = new Map(entries.map((entry) => [entry.name, 'source']))
  const base = {
    ownerOf,
    revision: 'r1',
    scopeIdentity: 'agent-1',
    query: 'current item',
    server: 'source',
    limit: 2,
    stem: true,
    toolName: 'tool_search',
  }
  const first = browseCatalog(catalog, base)
  assert.ok(first.nextCursor)
  const second = browseCatalog(catalog, { ...base, cursor: first.nextCursor })
  assert.equal(second.entries.length, 2)
  assert.equal(new Set([...first.entries, ...second.entries].map((entry) => entry.name)).size, 4)

  for (const changed of [
    { scopeIdentity: 'agent-2' },
    { revision: 'r2' },
    { query: 'current item 1' },
    { server: 'other' },
  ]) {
    assert.throws(
      () => browseCatalog(catalog, { ...base, ...changed, cursor: first.nextCursor }),
      /Invalid or stale browse cursor: restart mode="browse" without cursor, keeping the same query\/server filters/,
    )
  }
})

test('browse counts and displays at most ten declared names and respects exact owner filtering', OPTIONS, () => {
  const properties = Object.fromEntries(Array.from({ length: 15 }, (_, index) => [`field_${String(index).padStart(2, '0')}`, {}]))
  const entries = [
    { name: 'mcp__alpha__read', description: 'Read current records.', parameters: { type: 'object', properties } },
    { name: 'mcp__alpha_two__read', description: 'Read current records.', parameters: { type: 'object', properties } },
  ]
  const catalog = catalogOf(entries)
  const ownerOf = new Map([[entries[0].name, 'alpha'], [entries[1].name, 'alpha_two']])
  const value = browseCatalog(catalog, {
    ownerOf,
    revision: 'r-filter',
    scopeIdentity: 'scope-filter',
    server: 'alpha',
    limit: 10,
    stem: true,
    toolName: 'tool_search',
  })
  assert.deepEqual(value.entries.map((entry) => entry.name), ['mcp__alpha__read'])
  assert.equal(value.entries[0].argumentNames.length, 10)
  assert.equal(value.entries[0].argumentCount, 15)
})

test('browse keeps oversized schemas out of the preview and preserves their full definition', OPTIONS, () => {
  const properties = Object.fromEntries(Array.from({ length: 2000 }, (_, index) => [
    `field_${String(index).padStart(4, '0')}`,
    { type: 'string', description: `Description ${index} `.repeat(3) },
  ]))
  const entry = {
    name: 'mcp__opaque__oversized',
    description: 'Read one record. ' + 'Additional constraints apply. '.repeat(20),
    parameters: { type: 'object', properties, required: ['field_0000', 'required_only'] },
  }
  const catalog = buildCatalog([entry], true)
  const originalSchema = entry.parameters
  const before = JSON.stringify(originalSchema)
  const value = browseCatalog(catalog, {
    ownerOf: new Map([[entry.name, 'opaque']]),
    revision: 'revision-oversized',
    scopeIdentity: 'scope-oversized',
    limit: 10,
    stem: true,
    toolName: 'tool_search',
  })
  const preview = value.entries[0]
  assert.deepEqual(Object.keys(preview), ['name', 'server', 'purpose', 'argumentNames', 'argumentCount'])
  assert.equal(preview.argumentNames.length, 10)
  assert.equal(preview.argumentCount, 2001)
  assert.equal(preview.purpose, null)
  assert.equal(catalog.get(entry.name).parameters, originalSchema)
  assert.equal(JSON.stringify(catalog.get(entry.name).parameters), before)
})

test('browse query is plain word filtering, not search select/+server syntax', OPTIONS, () => {
  const catalog = buildCatalog([
    { name: 'mcp__alpha__read', description: 'Read alpha records.' },
    { name: 'mcp__beta__read', description: 'Read beta records.' },
    { name: 'mcp__beta__select_note', description: 'Select a note.' },
  ])
  const ownerOf = new Map([
    ['mcp__alpha__read', 'alpha'],
    ['mcp__beta__read', 'beta'],
    ['mcp__beta__select_note', 'beta'],
  ])
  const options = {
    ownerOf, revision: 'rev', scopeIdentity: 'scope', limit: 10, stem: false, toolName: 'tool_search',
  }
  assert.deepEqual(
    browseCatalog(catalog, { ...options, query: '+alpha read' }).entries.map((entry) => entry.name),
    ['mcp__alpha__read', 'mcp__beta__read'],
    '+alpha is literal filter words; browse has a dedicated exact server option',
  )
  assert.deepEqual(
    browseCatalog(catalog, { ...options, query: 'select:read' }).entries.map((entry) => entry.name).sort(),
    ['mcp__alpha__read', 'mcp__beta__read', 'mcp__beta__select_note'],
    'select: is word text in browse, not an exact-name parser',
  )
})
