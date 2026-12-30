import {
  applyStem,
  buildCatalog,
  contentTerms,
  parseQuery,
  schemaText,
  searchCatalog,
  tokenize,
  toolNameVariants,
} from '../lib/tool-search-index.js'

// Offline ranking experiment, not a model-accuracy or production-threshold test.
// Inventories and labels are generated from disjoint lexicons; no query is inferred
// from production search results. Run directly to print the comparison table.

function random(seed) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function makeLexicon(prefix, count) {
  const onsets = ['b', 'd', 'f', 'g', 'k', 'l', 'm', 'n', 'p', 'r', 's', 't', 'v', 'z']
  const vowels = ['a', 'e', 'i', 'o', 'u']
  const codas = ['l', 'm', 'n', 'r', 's', 't']
  const randomValue = random([...prefix].reduce((sum, char) => sum * 131 + char.charCodeAt(0), 17))
  const seen = new Set()
  const words = []
  while (words.length < count) {
    const pick = (list) => list[Math.floor(randomValue() * list.length)]
    const word = `${prefix}${pick(onsets)}${pick(vowels)}${pick(codas)}${pick(onsets)}${pick(vowels)}${pick(codas)}`
    if (seen.has(word)) continue
    seen.add(word)
    words.push(word)
  }
  return words
}

const FIELDS = ['name', 'description', 'parameters']
const K1 = 1.2
const B = 0.75

function fieldTokens(schema, stem, dedupeFields = false) {
  const tokenizeField = (text) => {
    const tokens = applyStem(tokenize(text), stem)
    return dedupeFields ? [...new Set(tokens)] : tokens
  }
  return {
    name: tokenizeField(schema.name),
    description: tokenizeField(typeof schema.description === 'string' ? schema.description : ''),
    parameters: tokenizeField(schemaText(schema.parameters ?? null)),
  }
}

function prepareFieldCatalog(schemas, stem, dedupeFields) {
  const documents = schemas
    .filter((schema) => schema && typeof schema.name === 'string' && schema.name !== '')
    .map((schema) => ({
      schema,
      fields: fieldTokens(schema, stem, dedupeFields),
    }))
  return documents
}

function countTokens(tokens) {
  const counts = new Map()
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1)
  return counts
}

function containsPhrase(tokens, phrase) {
  if (phrase.length === 0 || phrase.length > tokens.length) return false
  outer: for (let start = 0; start <= tokens.length - phrase.length; start += 1) {
    for (let offset = 0; offset < phrase.length; offset += 1) {
      if (tokens[start + offset] !== phrase[offset]) continue outer
    }
    return true
  }
  return false
}

function fieldRanking(documents, query, stem, ownerOf, variant) {
  const parsed = parseQuery(query)
  if (parsed.kind === 'empty' || parsed.issue !== undefined) return []
  if (parsed.kind === 'select') throw new Error('field experiment accepts keyword/filter queries only')
  const valid = parsed.kind === 'filter'
    ? documents.filter(({ schema }) => ownerOf === undefined || ownerOf.get(schema.name) === parsed.requiredServer)
    : documents
  const rawTerms = applyStem(contentTerms(parsed.terms), stem)
  const dedupeQuery = ['fields-query-dedup', 'fields-both-dedup', 'fields-coord', 'fields-phrase'].includes(variant)
  const terms = dedupeQuery
    ? [...new Set(rawTerms)]
    : rawTerms
  if (valid.length === 0 || terms.length === 0) return []

  const weights = { name: 2, description: 1, parameters: 1 }
  const stats = Object.fromEntries(FIELDS.map((field) => [field, {
    average: valid.reduce((sum, document) => sum + document.fields[field].length, 0) / valid.length,
    df: new Map(),
    counts: new Map(),
  }]))
  for (const document of valid) {
    for (const field of FIELDS) {
      const counts = countTokens(document.fields[field])
      stats[field].counts.set(document, counts)
      for (const token of counts.keys()) {
        stats[field].df.set(token, (stats[field].df.get(token) ?? 0) + 1)
      }
    }
  }
  const uniqueTerms = [...new Set(terms)]
  const idf = new Map(uniqueTerms.map((term) => {
    const df = Math.max(...FIELDS.map((field) => stats[field].df.get(term) ?? 0))
    return [term, Math.log(1 + (valid.length - df + 0.5) / (df + 0.5))]
  }))
  const rawLower = parsed.raw.toLowerCase()
  const scored = []
  for (const document of valid) {
    const variants = toolNameVariants(document.schema.name, ownerOf?.get(document.schema.name))
    if (variants.some((variantName) => variantName.toLowerCase() === rawLower)) {
      scored.push({ name: document.schema.name, score: Infinity })
      continue
    }
    let score = 0
    const matched = new Set()
    for (const term of terms) {
      let weightedFrequency = 0
      for (const field of FIELDS) {
        const frequency = stats[field].counts.get(document).get(term) ?? 0
        if (frequency === 0) continue
        const length = document.fields[field].length
        const average = stats[field].average || 1
        weightedFrequency += weights[field] * frequency / (1 - B + B * length / average)
      }
      if (weightedFrequency === 0) continue
      const saturated = weightedFrequency * (K1 + 1) / (K1 + weightedFrequency)
      score += idf.get(term) * saturated
      matched.add(term)
    }
    if (score > 0 && ['fields-coord', 'fields-phrase'].includes(variant)) {
      score *= matched.size / uniqueTerms.length
    }
    if (score > 0 && variant === 'fields-phrase') {
      const phrase = terms
      if (FIELDS.some((field) => containsPhrase(document.fields[field], phrase))) score *= 1.25
    }
    if (score > 0 && variant === 'fields-legacy-bonus') {
      const nameTokens = new Set(document.fields.name)
      if (terms.some((term) => nameTokens.has(term) || variants.includes(term))) score += 12
    }
    if (score > 0) scored.push({ name: document.schema.name, score })
  }
  return scored.sort((left, right) => right.score - left.score
    || (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
}

function makeTask(caseName, inventory, target, query, ownerOf) {
  return { caseName, inventory, target, query, ownerOf }
}

function filler(word, index) {
  return { name: `mcp__${word}s__op_${index}`, description: `${word} routine`, parameters: { properties: { [word]: {} } } }
}

function lexiconTasks(family) {
  const words = makeLexicon(family, 1200)
  let cursor = 0
  const take = () => words[cursor++]
  const tasks = []
  for (let sample = 0; sample < 24; sample += 1) {
    const action = take()
    const object = take()
    const prop = take()
    const annotation = take()
    const other = take()
    const owner = `${family}own${sample}`
    const distractors = Array.from({ length: 14 }, (_, index) => filler(take(), index))

    const nameTarget = {
      name: `mcp__${owner}__${action}_${object}`,
      description: 'Performs the declared operation.',
      parameters: { properties: { target: { type: 'string' } } },
    }
    const nameNoise = {
      name: `mcp__${owner}__generic_${sample}`,
      description: `${action} ${object} `.repeat(12),
      parameters: null,
    }
    tasks.push(makeTask('name-field', [nameTarget, nameNoise, ...distractors], nameTarget.name, `${action} ${object}`))

    const singleTarget = {
      name: `mcp__${owner}__${action}_single_${sample}`,
      description: 'Uses a declared single capability.',
      parameters: null,
    }
    const singleNoise = {
      name: `mcp__${owner}__generic_single_${sample}`,
      description: `${action} `.repeat(12),
      parameters: null,
    }
    tasks.push(makeTask('single-term', [singleTarget, singleNoise, ...distractors], singleTarget.name, action))

    const descTarget = {
      name: `mcp__${owner}__opaque_${sample}`,
      description: `${action} ${object} for a declared target`,
      parameters: null,
    }
    const descNoise = {
      name: `mcp__${owner}__${action}_${sample}`,
      description: 'Describes an unrelated operation.',
      parameters: null,
    }
    tasks.push(makeTask('description-coverage', [descTarget, descNoise, ...distractors], descTarget.name, `${action} ${object}`))

    const parameterTarget = {
      name: `mcp__${owner}__opaque_param_${sample}`,
      description: 'Uses declared input fields.',
      parameters: { properties: { [prop]: { title: annotation, enum: [`${annotation.slice(0, 2)}${annotation.slice(3)}`] } } },
    }
    const parameterNoise = {
      name: `mcp__${owner}__${prop}_${sample}`,
      description: 'Shares only the declared field name.',
      parameters: null,
    }
    tasks.push(makeTask('parameter-only', [parameterTarget, parameterNoise, ...distractors], parameterTarget.name, `${prop} ${annotation}`))

    const conciseTarget = {
      name: `mcp__${owner}__compact_${sample}`,
      description: `${action} ${object}`,
      parameters: null,
    }
    const verboseNoise = {
      name: `mcp__${owner}__verbose_${sample}`,
      description: `${action} ${object} `.repeat(80) + other,
      parameters: null,
    }
    tasks.push(makeTask('long-description', [conciseTarget, verboseNoise, ...distractors], conciseTarget.name, `${action} ${object}`))

    const phraseTarget = {
      name: `mcp__${owner}__z_phrase_${sample}`,
      description: [action, object, take(), take(), take(), take(), take(), take()].join(' '),
      parameters: null,
    }
    const phraseNoise = {
      name: `mcp__${owner}__a_phrase_${sample}`,
      description: [action, take(), take(), take(), take(), object, take(), take()].join(' '),
      parameters: null,
    }
    tasks.push(makeTask('phrase-order', [phraseTarget, phraseNoise, ...distractors], phraseTarget.name, `${action} ${object}`))

    const mixedTarget = {
      name: `mcp__${owner}__mixed_${sample}`,
      description: `${action} 检索记录`,
      parameters: null,
    }
    const mixedNoise = {
      name: `mcp__${owner}__${action}_${sample}`,
      description: other,
      parameters: null,
    }
    tasks.push(makeTask('mixed-script-coverage', [mixedTarget, mixedNoise, ...distractors], mixedTarget.name, `${action} 检索`))

    const multilingual = [
      ['multilingual-cyrillic', `поиск ${object}`, `поиск ${object}`, action],
      ['multilingual-greek', `σήμα ${object}`, `σήμα ${object}`, action],
      ['multilingual-accented', `énergie ${object}`, `énergie ${object}`, action],
    ]
    for (const [caseName, query, targetDescription, noiseDescription] of multilingual) {
      const languageTarget = {
        name: `mcp__${owner}__lang_${sample}`,
        description: targetDescription,
        parameters: null,
      }
      const languageNoise = {
        name: `mcp__${owner}__${action}_${sample}`,
        description: noiseDescription,
        parameters: null,
      }
      tasks.push(makeTask(caseName, [languageTarget, languageNoise, ...distractors], languageTarget.name, query))
    }

    const duplicateTarget = {
      name: `mcp__${owner}__both_${sample}`,
      description: `${action} ${object}`,
      parameters: null,
    }
    const duplicateNoise = {
      name: `mcp__${owner}__${action}_${sample}`,
      description: `${action} `.repeat(20) + other,
      parameters: null,
    }
    tasks.push(makeTask('repeated-query-term', [duplicateTarget, duplicateNoise, ...distractors], duplicateTarget.name, `${action} ${action} ${object}`))

    const sameA = {
      name: `mcp__${owner}__sync`,
      description: `${action} ${object}`,
      parameters: null,
    }
    const sameB = {
      name: `mcp__${family}peer${sample}__sync`,
      description: `${action} ${other}`,
      parameters: null,
    }
    tasks.push(makeTask('same-bare-name', [sameA, sameB, ...distractors], sameA.name, `${action} ${object}`))

    const sourceTarget = {
      name: `mcp__${owner}__source_${sample}`,
      description: `${action} ${object}`,
      parameters: null,
    }
    const sourceNoise = {
      name: `mcp__${family}other${sample}__source_${sample}`,
      description: `${action} ${object}`,
      parameters: null,
    }
    const sourceSibling = {
      name: `mcp__${owner}__sibling_${sample}`,
      description: action,
      parameters: null,
    }
    const sourceInventory = [sourceTarget, sourceNoise, sourceSibling, ...distractors]
    const sourceOwnerOf = new Map(sourceInventory.map((schema) => [
      schema.name,
      schema.name.startsWith(`mcp__${owner}__`) ? owner : `${family}other${sample}`,
    ]))
    tasks.push(makeTask('source-filter', sourceInventory, sourceTarget.name, `+${owner} ${action} ${object}`, sourceOwnerOf))

    const missingA = take()
    const missingB = take()
    tasks.push(makeTask('no-answer', distractors, undefined, `${missingA} ${missingB}`))
  }
  return tasks
}

function evaluate(tasks, ranking, variant) {
  let top1 = 0
  let top3 = 0
  let top10 = 0
  let reciprocal = 0
  let falsePositive = 0
  let noAnswer = 0
  let misses = 0
  const byCase = new Map()
  for (const task of tasks) {
    const schemas = task.inventory
    const matchesList = ranking === 'fields'
      ? (() => {
        const dedupeFields = ['fields-doc-dedup', 'fields-both-dedup', 'fields-coord', 'fields-phrase'].includes(variant)
        const documents = prepareFieldCatalog(schemas, true, dedupeFields)
        return fieldRanking(documents, task.query, true, task.ownerOf, variant).map(({ name }) => ({ name }))
      })()
      : searchCatalog(buildCatalog(schemas, true), task.query, 10, true, { ownerOf: task.ownerOf })
    const names = matchesList.map(({ name }) => name)
    const result = byCase.get(task.caseName) ?? { tasks: 0, top1: 0, top3: 0, top10: 0 }
    result.tasks += 1
    if (task.target === undefined) {
      noAnswer += 1
      if (names.length === 0) result.top10 += 1
      else falsePositive += 1
      byCase.set(task.caseName, result)
      continue
    }
    const rank = names.indexOf(task.target) + 1
    if (rank === 1) { top1 += 1; result.top1 += 1 }
    else misses += 1
    if (rank > 0 && rank <= 3) { top3 += 1; result.top3 += 1 }
    if (rank > 0 && rank <= 10) { top10 += 1; result.top10 += 1 }
    if (rank > 0) reciprocal += 1 / rank
    byCase.set(task.caseName, result)
  }
  const answered = tasks.length - noAnswer
  return {
    tasks: tasks.length,
    answered,
    top1: top1 / answered,
    top3: top3 / answered,
    top10: top10 / answered,
    mrr: reciprocal / answered,
    misses,
    falsePositive,
    noAnswer,
    byCase,
  }
}

const variants = [
  ['legacy-bm25', null],
  ['fields', 'fields'],
  ['fields-query-dedup', 'fields-query-dedup'],
  ['fields-doc-dedup', 'fields-doc-dedup'],
  ['fields-both-dedup', 'fields-both-dedup'],
  ['fields-coord', 'fields-coord'],
  ['fields-phrase', 'fields-phrase'],
  ['fields-legacy-bonus', 'fields-legacy-bonus'],
]
const families = {
  calibration: lexiconTasks('qaf'),
  heldout: lexiconTasks('zeb'),
}
for (const [rankLabel, variant] of variants) {
  const rows = Object.values(families).map((tasks) => evaluate(tasks, variant === null ? 'production' : 'fields', variant))
  const row = {
    variant: rankLabel,
    heldoutTop1: rows[1].top1,
    heldoutTop3: rows[1].top3,
    heldoutTop10: rows[1].top10,
    heldoutMrr: rows[1].mrr,
    heldoutMisses: rows[1].misses,
    heldoutFalsePositive: rows[1].falsePositive,
    calibrationTop1: rows[0].top1,
    calibrationTop3: rows[0].top3,
    calibrationTop10: rows[0].top10,
  }
  console.log(JSON.stringify(row))
  if (rankLabel === 'legacy-bm25' || rankLabel === 'fields-coord') {
    for (const [caseName, metrics] of [...rows[1].byCase].sort(([left], [right]) => left.localeCompare(right))) {
      console.log(JSON.stringify({
        variant: rankLabel,
        family: 'heldout',
        caseName,
        ...metrics,
      }))
    }
  }
}
