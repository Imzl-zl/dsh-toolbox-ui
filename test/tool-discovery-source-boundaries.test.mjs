import assert from 'node:assert/strict'
import test from 'node:test'
import {
  capabilityCues,
  descriptionParagraph,
  descriptionPurpose,
  instructionsSummary,
} from '../lib/tool-discovery-cues.js'
import {
  catalogSectionText,
  instructionReader,
  resolveRuntimeConfig,
} from '../lib/tool-search-runtime.js'

const OPTIONS = { timeout: 60_000 }

function tool(name, description, owner) {
  return {
    name,
    description,
    owner,
    parameters: { type: 'object', properties: { value: { type: 'string' } } },
  }
}

function grouped(rows) {
  const groups = new Map()
  const unattributed = []
  for (const row of rows) {
    if (row.owner === undefined) unattributed.push(row)
    else {
      if (!groups.has(row.owner)) groups.set(row.owner, [])
      groups.get(row.owner).push({ name: row.name })
    }
  }
  return {
    groups: [...groups].map(([server, names]) => ({ server, names })),
    unattributed,
  }
}

function cueRows(rows, instructionsOf = () => '') {
  const catalog = new Map(rows.map((row) => [row.name, row]))
  return capabilityCues(catalog, grouped(rows), instructionsOf)
}

function serverHeader(instructions, server = 'srv', count = 1) {
  const names = Array.from({ length: count }, (_, index) => `mcp__${server}__tool_${index}`)
  const catalog = new Map(names.map((name) => [name, { name }]))
  const ownerOf = new Map(names.map((name) => [name, server]))
  const sections = [{ name: `mcp:${server}`, text: instructions }]
  return catalogSectionText(catalog, resolveRuntimeConfig(), {
    ownerOf,
    instructionsOf: instructionReader(sections),
  }).text.split('\n').find((line) => line.startsWith(`### ${server}`))
}

test('a long source paragraph is never represented by only its first sentence', OPTIONS, () => {
  const description = 'Read records. '
    + 'Only records from the active project may be returned; never modify remote data. '
    + 'The remaining operational detail is intentionally long. '.repeat(4)

  assert.equal(descriptionParagraph(description).startsWith('Read records.'), true)
  assert.ok(descriptionParagraph(description).length > 160)
  assert.equal(descriptionPurpose(description), undefined)
  assert.equal(cueRows([tool('opaque_record_reader', description)]).text, '')
})

test('abbreviations, negation, Markdown emphasis and multilingual text stay whole or are omitted', OPTIONS, () => {
  const complete = [
    'Read records (e.g. pending ones); never alter them. 中文「只读」说明。',
    '**Read only** records in the current project — do not send them.',
    '現在の記録だけを読み取り、変更や送信は行いません。',
  ]
  for (const [index, paragraph] of complete.entries()) {
    assert.ok(paragraph.length <= 160)
    assert.equal(descriptionPurpose(paragraph), paragraph)
    const cues = cueRows([tool(`opaque_complete_${index}`, paragraph)])
    assert.ok(cues.text.includes(JSON.stringify(paragraph)))
  }

  const incomplete = [
    'Inspect current records (e.g. pending items). ' + 'Only the active project applies. '.repeat(8),
    'Do not modify records. ' + 'Allowed only through the audited endpoint under the current grant. '.repeat(8),
    '**Read** records. ' + 'The following qualification cannot fit in one bounded quotation. '.repeat(7),
  ]
  for (const [index, paragraph] of incomplete.entries()) {
    assert.ok(paragraph.length > 160)
    assert.equal(descriptionPurpose(paragraph), undefined)
    assert.equal(cueRows([tool(`opaque_incomplete_${index}`, paragraph)]).text, '')
  }
})

test('Markdown headings are structure, not a purpose or server description', OPTIONS, () => {
  const description = '# Record actions\n\nRead records only in the active project.'
  assert.equal(descriptionParagraph(description), 'Read records only in the active project.')
  assert.equal(descriptionPurpose('# Record actions'), undefined)
  assert.equal(descriptionPurpose('---'), undefined)
  assert.equal(descriptionPurpose('Record actions\n---'), undefined)
  assert.equal(descriptionParagraph('Record actions\n---\nRead records only.'), 'Read records only.')

  assert.equal(
    serverHeader('# Service title\n\nRead records only in the active project.', 'service'),
    '### service · 1 tools · Read records only in the active project.',
  )
  assert.equal(
    serverHeader('Service title\n====\nRead records only in the active project.', 'setext'),
    '### setext · 1 tools · Read records only in the active project.',
  )
  assert.equal(serverHeader('# Service title', 'titleonly'), '### titleonly · 1 tools')
  assert.equal(serverHeader('Service title\n====', 'titleonlysetext'), '### titleonlysetext · 1 tools')
})

test('server summaries quote the whole fitting paragraph instead of clipping at the budget', OPTIONS, () => {
  const complete = 'Read current records.\nNever delete or modify them.'
  assert.equal(
    serverHeader(complete),
    `### srv · 1 tools · ${complete.replace(/\s+/g, ' ')}`,
  )

  const overBudget = 'Read current records. '
    + 'Never delete, modify, or send them without the current explicit grant. '
    + 'Additional constraints remain in the host-owned server instructions.'
  const header = serverHeader(overBudget)
  assert.equal(header, '### srv · 1 tools')
  assert.doesNotMatch(header, /Read current records|…|explicit grant/)
})

test('instructionsSummary quotes all nonstructural instruction text only within the explicit budget', OPTIONS, () => {
  assert.equal(
    instructionsSummary('### MCP server: srv\n\nRead only.\nNever modify records.', 'srv'),
    'Read only. Never modify records.',
  )
  assert.equal(instructionsSummary('## Service title\n\nRead only.', 'srv'), 'Read only.')
  assert.equal(instructionsSummary('Read only.\n\nNever modify records.', 'srv'), 'Read only. Never modify records.')
  assert.equal(
    instructionsSummary('Read only.\nNever modify records.\n\nUse the current grant.', 'srv'),
    'Read only. Never modify records. Use the current grant.',
  )
  assert.equal(instructionsSummary('R'.repeat(80), 'srv'), 'R'.repeat(80))
  assert.equal(instructionsSummary('R'.repeat(81), 'srv'), '')
  assert.equal(instructionsSummary('## Service title', 'srv'), '')
  assert.equal(instructionsSummary('Read only. Never modify records.', 'srv', 20), '')
  assert.equal(instructionsSummary('Read only.', 'srv', 4), '')
  assert.equal(
    instructionsSummary('Read only.\n# Limits\nNever modify records.', 'srv'),
    'Read only. Never modify records.',
  )
})

test('a nonempty but unquotable server instruction does not suppress its source purpose cue', OPTIONS, () => {
  const rows = [
    tool('mcp__opaque__first', 'Read one current record.', 'opaque'),
    tool('mcp__opaque__second', 'Inspect one current record.', 'opaque'),
  ]
  const longInstructions = 'Use the service for current records. '
    + 'Only read this workspace and never send or modify records. '.repeat(4)
  assert.equal(serverHeader(longInstructions, 'opaque', 2), '### opaque · 2 tools')

  const cues = cueRows(rows, (owner) => owner === 'opaque' ? longInstructions : '')
  const shown = cues.text.split('\n').filter((line) => line.startsWith('- '))
  assert.equal(shown.length, 1)
  assert.match(shown[0], /mcp__opaque__(?:first|second)/)
  assert.equal(cues.text.length <= 800, true)

  const titleOnly = cueRows(rows, (owner) => owner === 'opaque' ? '## Opaque server' : '')
  assert.equal(titleOnly.text.split('\n').filter((line) => line.startsWith('- ')).length, 1)
})

test('source cue selection stays stable when long instructions become visible after discovery', OPTIONS, () => {
  const rows = [
    tool('mcp__visible__first', 'Read one current record.', 'visible'),
    tool('mcp__visible__second', 'Inspect one current record.', 'visible'),
  ]
  const instructions = 'Use the service for current records. '
    + 'Only read this workspace and never send or modify records. '.repeat(4)
  assert.equal(serverHeader(instructions, 'visible', 2), '### visible · 2 tools')
  const cues = cueRows(rows, () => instructions)
  assert.equal(cues.text.split('\n').filter((line) => line.startsWith('- ')).length, 1,
    '用途选择只依赖可完整引用的原文，不依赖本步遮罩是否已释放')
})

test('a fitting server summary still removes duplicate purpose cues from that source', OPTIONS, () => {
  const rows = [
    tool('mcp__described__first', 'Read one current record.', 'described'),
    tool('mcp__described__second', 'Inspect one current record.', 'described'),
  ]
  const instructions = 'Read current records; never modify them.'
  assert.equal(serverHeader(instructions, 'described', 2), `### described · 2 tools · ${instructions}`)
  assert.equal(cueRows(rows, () => instructions).text, '')
})

test('equal-length source rewrites change the quotation without any identity cache', OPTIONS, () => {
  const before = 'Read current external records.'
  const after = 'Send current external records.'
  assert.equal(before.length, after.length)
  assert.equal(descriptionPurpose(before), before)
  assert.equal(descriptionPurpose(after), after)
  assert.notEqual(descriptionPurpose(before), descriptionPurpose(after))
})
