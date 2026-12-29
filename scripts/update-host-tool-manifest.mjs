#!/usr/bin/env node
// 生成/校验「宿主工具名称证据」快照：只从固定的发行标签与提交 SHA 读取 git 对象，
// 不做工作树扫描，也不把目录外的注册点写死成目录路径（按包名定位）。
//
// 用法：
//   node scripts/update-host-tool-manifest.mjs --source <host-repo> --write
//   node scripts/update-host-tool-manifest.mjs --source <host-repo>
//   node scripts/update-host-tool-manifest.mjs --source <host-repo> --ref dsh-v0.4.0-alpha.1 --label "npm 0.4.0-alpha.1" --report drift.md
// 默认只读/检查；只有显式 --write 才更新 test/fixtures/host-tool-names.json。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import { compareVersions } from '../lib/update-hint.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const SNAPSHOT_PATH = join(ROOT, 'test', 'fixtures', 'host-tool-names.json')

// 已发行标签的审计证据按代保留；当前支持窗口只决定发布准入，不删除历史工具名证据。
export const RELEASE_TAGS = Object.freeze([
  'dsh-v0.2.2-rc.4',
  'dsh-v0.2.2-rc.5',
  'dsh-v0.3.0-rc.1',
  'dsh-v0.3.0-rc.2',
  'dsh-v0.3.0-rc.3',
  'dsh-v0.3.0-rc.4',
  'dsh-v0.3.0-rc.5',
  'dsh-v0.4.0-alpha.1',
  'dsh-v0.4.0-alpha.2',
  'dsh-v0.4.0-alpha.3',
  'dsh-v0.4.0-rc.1',
  'dsh-v0.4.0-rc.2',
])

// 目录生成器不启动 / 不收录的工具包：按包名定位源码目录，不假设目录路径在版本间不变。
export const SUPPLEMENT_SPECS = Object.freeze([
  {
    package: '@deepseek-ai/dsh-cua',
    role: 'tool',
    extractors: ['tool-definition', 'ptc-registry'],
  },
  {
    package: '@deepseek-ai/dsh-timeline',
    role: 'tool',
    optional: true,
    extractors: ['tool-definition'],
  },
  {
    package: '@deepseek-ai/dsh-subagent',
    role: 'reviewed-exclusion',
    retiredIn: '0.4.0-alpha.1',
    extractor: 'structured-identifier',
    reason: '子代理协议在子会话作用域临时注册的一次性结构化输出工具；不属于用户可配置的延迟加载项（0.4.0-alpha.1 已移除该协议）',
  },
])

function fail(message) {
  throw new Error(`update-host-tool-manifest: ${message}`)
}

function git(source, args, { allowExitOne = false, input } = {}) {
  let stdout
  try {
    stdout = execFileSync('git', ['-C', source, ...args], {
      encoding: 'utf8',
      input,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch (error) {
    if (allowExitOne && error?.status === 1) return ''
    const stderr = error?.stderr?.toString?.().trim() ?? ''
    fail(`git ${args.join(' ')} 失败：${stderr || error?.message || String(error)}`)
  }
  return stdout
}

export function resolveCommit(source, ref) {
  let value
  try {
    value = execFileSync('git', ['-C', source, 'rev-parse', '--verify', `${ref}^{commit}`], {
      encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
    }).trim()
  } catch (error) {
    fail(`无法解析 git 引用 ${JSON.stringify(ref)}：${error?.stderr?.toString?.().trim() || error?.message}`)
  }
  if (!/^[0-9a-f]{40}$/.test(value)) fail(`git 引用 ${JSON.stringify(ref)} 没有解析为提交 SHA：${value}`)
  return value
}

function readBlob(source, commit, path) {
  try {
    return git(source, ['show', `${commit}:${path}`])
  } catch (error) {
    fail(`无法读取 ${commit}:${path}：${error?.message ?? error}`)
  }
}

function listTree(source, commit, path) {
  const out = git(source, ['ls-tree', '-r', '--name-only', commit, '--', path])
  return out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
}

/** 去掉 TS/JS 注释但保留字符串字面量内容，避免从注释里提取旧工具名。 */
export function stripComments(source) {
  let out = ''
  let index = 0
  const length = source.length
  let quote = null
  while (index < length) {
    const char = source[index]
    const next = source[index + 1]
    if (quote !== null) {
      out += char
      if (char === '\\') {
        if (index + 1 < length) { out += source[index + 1]; index += 2; continue }
      } else if (char === quote) {
        quote = null
      }
      index += 1
      continue
    }
    if (char === '/' && next === '/') {
      while (index < length && source[index] !== '\n') index += 1
      continue
    }
    if (char === '/' && next === '*') {
      index += 2
      while (index < length && !(source[index] === '*' && source[index + 1] === '/')) {
        if (source[index] === '\n') out += '\n'
        index += 1
      }
      index += 2
      continue
    }
    if (char === "'" || char === '"' || char === '`') quote = char
    out += char
    index += 1
  }
  return out
}

function backtickedNames(cell, context, { packageName = false } = {}) {
  const trimmed = cell.trim()
  if (trimmed === '-' || trimmed === '' || trimmed === '—') return []
  const names = [...trimmed.matchAll(/`([^`]+)`/g)].map((match) => match[1].trim()).filter(Boolean)
  if (names.length === 0) fail(`${context} 列里没有可解析的反引号名字：${JSON.stringify(cell)}`)
  for (const name of names) {
    const valid = packageName ? /^@[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(name) : /^[A-Za-z0-9_.-]+$/.test(name)
    if (!valid) fail(`${context} 含有非法名字：${JSON.stringify(name)}`)
  }
  return names
}

function splitRow(line, expectedColumns, lineNumber) {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) fail(`Tool Package Map 第 ${lineNumber} 行不是完整表格行：${line}`)
  const cells = trimmed.slice(1, -1).split('|').map((cell) => cell.trim())
  if (cells.length !== expectedColumns) {
    fail(`Tool Package Map 第 ${lineNumber} 行有 ${cells.length} 列，表头是 ${expectedColumns} 列`)
  }
  return cells
}

/**
 * 解析 docs/tool-catalog.md 的 Tool Package Map 与工具标题，交叉校验每个包的模型名/标题/schema。
 * @param {string} markdown
 * @returns {{packages: {package: string, names: string[], aliases: string[], schemas: Record<string, string>}[], names: string[], aliases: string[], headings: string[]}}
 */
export function parseCatalogMarkdown(markdown) {
  const lines = String(markdown).split(/\r?\n/)
  const headerIndex = lines.findIndex((line) => /^\|\s*Tool package\s*\|/.test(line.trim()))
  if (headerIndex < 0) fail('docs/tool-catalog.md 缺少 Tool Package Map 表头')
  const headerCells = splitRow(lines[headerIndex], lines[headerIndex].trim().slice(1, -1).split('|').length, headerIndex + 1)
  const columnOf = (prefix) => {
    const index = headerCells.findIndex((cell) => cell.toLowerCase().startsWith(prefix.toLowerCase()))
    if (index < 0) fail(`Tool Package Map 缺少 ${prefix} 列；实际表头：${headerCells.join(' | ')}`)
    return index
  }
  const packageColumn = columnOf('Tool package')
  const namesColumn = columnOf('Model-visible names')
  const aliasesColumn = columnOf('Shipped aliases')
  const separatorIndex = headerIndex + 1
  if (!/^\|\s*-+/.test(lines[separatorIndex] ?? '')) fail('Tool Package Map 表头后缺少分隔行')
  const packages = []
  for (let index = separatorIndex + 1; index < lines.length; index += 1) {
    const line = lines[index]
    if (!line.trim().startsWith('|')) break
    const cells = splitRow(line, headerCells.length, index + 1)
    const packageCell = cells[packageColumn]
    const packageNames = backtickedNames(packageCell, `第 ${index + 1} 行 Tool package`, { packageName: true })
    if (packageNames.length !== 1) fail(`Tool Package Map 第 ${index + 1} 行必须恰好一个工具包名：${packageCell}`)
    const names = backtickedNames(cells[namesColumn], `第 ${index + 1} 行 Model-visible names`)
    if (names.length === 0) fail(`Tool Package Map 第 ${index + 1} 行没有模型可见工具名`)
    const aliases = backtickedNames(cells[aliasesColumn], `第 ${index + 1} 行 Shipped aliases`)
    packages.push({
      package: packageNames[0],
      names: [...new Set(names)].sort(),
      aliases: [...new Set(aliases)].sort(),
    })
  }
  if (packages.length === 0) fail('Tool Package Map 没有任何工具包行')

  // 包章节：## `@pkg` 之下的 ### `tool` 与紧随其后的 JSON Schema 代码块。
  const packageHeadings = new Map()
  const allHeadings = []
  let activePackage = null
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const sectionMatch = /^##\s+`([^`]+)`\s*$/.exec(line)
    if (sectionMatch !== null) {
      activePackage = sectionMatch[1].trim().startsWith('@') ? sectionMatch[1].trim() : null
      continue
    }
    const headingMatch = /^###\s+`([^`]+)`\s*$/.exec(line)
    if (headingMatch === null) continue
    const name = headingMatch[1].trim()
    if (activePackage === null) fail(`工具标题 ${name} 不在任何 \`## \\\`@pkg\\\`\` 包章节下（第 ${index + 1} 行）`)
    allHeadings.push(name)
    let end = index + 1
    while (end < lines.length && !/^#{2,3}\s+/.test(lines[end])) end += 1
    let jsonStart = -1
    let jsonEnd = -1
    for (let cursor = index + 1; cursor < end; cursor += 1) {
      if (/^```json\s*$/.test(lines[cursor].trim())) {
        jsonStart = cursor + 1
        break
      }
    }
    if (jsonStart < 0) fail(`工具 ${activePackage} / ${name} 缺少 JSON Schema 代码块（第 ${index + 1} 行起）`)
    for (let cursor = jsonStart; cursor < end; cursor += 1) {
      if (/^```\s*$/.test(lines[cursor].trim())) { jsonEnd = cursor; break }
    }
    if (jsonEnd < 0) fail(`工具 ${activePackage} / ${name} 的 JSON Schema 代码块没有闭合`)
    let parsedSchema
    try {
      parsedSchema = JSON.parse(lines.slice(jsonStart, jsonEnd).join('\n'))
    } catch (error) {
      fail(`工具 ${activePackage} / ${name} 的 JSON Schema 无法解析：${error?.message ?? error}`)
    }
    const digest = createHash('sha256').update(canonicalJson(parsedSchema)).digest('hex')
    if (!packageHeadings.has(activePackage)) packageHeadings.set(activePackage, new Map())
    const map = packageHeadings.get(activePackage)
    if (map.has(name)) fail(`包 ${activePackage} 下重复的工具标题 ${name}`)
    map.set(name, digest)
  }
  for (const row of packages) {
    const headings = packageHeadings.get(row.package) ?? new Map()
    const headingNames = [...headings.keys()].sort()
    const missing = row.names.filter((name) => !headings.has(name))
    const extra = headingNames.filter((name) => !row.names.includes(name))
    if (missing.length > 0 || extra.length > 0) {
      fail(`包 ${row.package} 的 Tool Package Map 与工具标题不一致：缺标题 [${missing.join(', ')}]，多出标题 [${extra.join(', ')}]`)
    }
    row.schemas = Object.fromEntries(headingNames.map((name) => [name, headings.get(name)]))
  }
  const mappedPackages = new Set(packages.map((row) => row.package))
  const extraPackages = [...packageHeadings.keys()].filter((name) => !mappedPackages.has(name)).sort()
  if (extraPackages.length > 0) fail(`发现不在 Tool Package Map 中的工具包章节：${extraPackages.join(', ')}`)
  packages.sort((left, right) => left.package.localeCompare(right.package) || left.names.join(',').localeCompare(right.names.join(',')))
  const names = [...new Set(packages.flatMap((row) => row.names))].sort()
  const aliases = [...new Set(packages.flatMap((row) => row.aliases))].sort()
  return { packages, names, aliases, headings: [...new Set(allHeadings)].sort() }
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export function extractToolNames(source, extractor) {
  const result = extractToolNamesDetailed(source, extractor)
  if (result.diagnostics.length > 0) fail(result.diagnostics.join('；'))
  return result.names
}

/**
 * 使用 TypeScript AST 读取工具名。只接受真实调用参数或显式 ToolDefinition
 * 对象上的直接 name 属性，不执行源码，也不从注释、模板字符串或嵌套对象推断。
 */
export function extractToolNamesDetailed(source, extractor) {
  const sourceFile = ts.createSourceFile('supplement.ts', String(source), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const names = []
  const diagnostics = []
  const constants = collectStaticBindings(sourceFile)
  const imports = collectImportedNames(sourceFile)
  const addName = (value, node, context) => {
    if (typeof value !== 'string') {
      diagnostics.push(`${context} 的工具名属于动态表达式（${positionText(sourceFile, node)}），无法静态核验`)
      return
    }
    if (!/^[A-Za-z0-9_.-]+$/.test(value)) {
      diagnostics.push(`${context} 的工具名 ${JSON.stringify(value)} 不合法（${positionText(sourceFile, node)}）`)
      return
    }
    if (!names.includes(value)) names.push(value)
  }
  const inspectDefinition = (object, context) => {
    const property = directProperty(object, 'name')
    if (property.state === 'missing') {
      if (object.properties.some((entry) => ts.isSpreadAssignment(entry))) {
        diagnostics.push(`${context} 的 name 由展开对象提供（${positionText(sourceFile, object)}），无法静态核验`)
      }
      return
    }
    if (property.state === 'duplicate') {
      diagnostics.push(`${context} 含有多个直接 name 属性（${positionText(sourceFile, object)}）`)
      return
    }
    const value = evaluateString(property.node, constants, new Set())
    addName(value, property.node, context)
  }

  if (extractor === 'tool-definition') {
    const defineToolNames = new Set(['defineTool', ...(imports.get('defineTool') ?? [])])
    const definitionTypeNames = collectTypeAliasClosure(
      sourceFile,
      new Set(['ToolDefinition', ...(imports.get('ToolDefinition') ?? [])]),
    )
    const namespaceNames = new Set(imports.get('*') ?? [])
    const visit = (node) => {
      if (ts.isCallExpression(node) && isNamedCallee(node.expression, defineToolNames, namespaceNames, 'defineTool')) {
        const argument = unwrapExpression(node.arguments[0])
        const object = resolveObjectLiteral(argument, constants)
        if (object !== undefined) inspectDefinition(object, 'defineTool 调用')
        else diagnostics.push(`defineTool 调用参数不是可静态解析的对象（${positionText(sourceFile, node)}）`)
      }
      if (ts.isVariableDeclaration(node) && hasTypeReference(node.type, definitionTypeNames)) {
        const object = resolveObjectLiteral(unwrapExpression(node.initializer), constants)
        if (object !== undefined) inspectDefinition(object, 'ToolDefinition 声明')
        else diagnostics.push(`ToolDefinition 声明没有可静态解析的对象字面量（${positionText(sourceFile, node)}）`)
      }
      ts.forEachChild(node, visit)
    }
    visit(sourceFile)
  } else if (extractor === 'ptc-registry') {
    const registryNames = new Set(['PtcToolRegistry', ...(imports.get('PtcToolRegistry') ?? [])])
    const namespaceNames = new Set(imports.get('*') ?? [])
    const visit = (node) => {
      if (ts.isNewExpression(node) && isNamedCallee(node.expression, registryNames, namespaceNames, 'PtcToolRegistry')) {
        for (const rawArgument of node.arguments ?? []) {
          const argument = resolveObjectLiteral(unwrapExpression(rawArgument), constants)
          if (argument === undefined) continue
          const property = directProperty(argument, 'name')
          if (property.state !== 'missing') inspectDefinition(argument, 'PtcToolRegistry 参数')
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sourceFile)
  } else if (extractor === 'structured-identifier') {
    const constant = constants.get('STRUCTURED_OUTPUT_TOOL')
    const value = constant?.kind === 'value'
      ? evaluateString(constant.node, constants, new Set())
      : undefined
    if (constant !== undefined && value === undefined) {
      const node = constant.kind === 'value' ? constant.node : constant.node
      diagnostics.push(`STRUCTURED_OUTPUT_TOOL 必须是静态字符串（${positionText(sourceFile, node)}）`)
    }
    if (value !== undefined) {
      let referenced = false
      const visit = (node) => {
        if (ts.isObjectLiteralExpression(node)) {
          const property = directProperty(node, 'name')
          if (property.state === 'single'
            && ts.isIdentifier(unwrapExpression(property.node))
            && unwrapExpression(property.node).text === 'STRUCTURED_OUTPUT_TOOL') {
            referenced = true
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(sourceFile)
      if (referenced) addName(value, constant.node, '结构化输出注册')
    }
  } else {
    fail(`未知的补充来源提取器：${extractor}`)
  }
  return { names, diagnostics }
}

function positionText(sourceFile, node) {
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
  return `第 ${position.line + 1} 行第 ${position.character + 1} 列`
}

function collectImportedNames(sourceFile) {
  const imported = new Map()
  const add = (name, local) => {
    if (!imported.has(name)) imported.set(name, [])
    imported.get(name).push(local)
  }
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || statement.importClause === undefined) continue
    const bindings = statement.importClause.namedBindings
    if (bindings === undefined) continue
    if (ts.isNamespaceImport(bindings)) add('*', bindings.name.text)
    if (!ts.isNamedImports(bindings)) continue
    for (const element of bindings.elements) {
      const importedName = element.propertyName?.text ?? element.name.text
      add(importedName, element.name.text)
    }
  }
  return imported
}

function collectTypeAliasClosure(sourceFile, initial) {
  const names = new Set(initial)
  let changed = true
  while (changed) {
    changed = false
    for (const statement of sourceFile.statements) {
      if (!ts.isTypeAliasDeclaration(statement) || names.has(statement.name.text)) continue
      if (hasTypeReference(statement.type, names)) {
        names.add(statement.name.text)
        changed = true
      }
    }
  }
  return names
}

function collectStaticBindings(sourceFile) {
  const values = new Map()
  const ambiguous = new Set()
  const add = (name, binding) => {
    if (values.has(name)) {
      if (binding !== values.get(name)) ambiguous.add(name)
      return
    }
    values.set(name, binding)
  }
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) {
      add(node.name.text, { kind: 'value', node: unwrapExpression(node.initializer) })
    }
    if (ts.isEnumDeclaration(node)) {
      add(node.name.text, { kind: 'enum', node })
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  for (const name of ambiguous) values.delete(name)
  return values
}

function unwrapExpression(node) {
  let current = node
  while (current !== undefined
    && (ts.isParenthesizedExpression(current)
      || ts.isAsExpression(current)
      || ts.isSatisfiesExpression(current)
      || ts.isTypeAssertionExpression(current)
      || ts.isNonNullExpression(current))) {
    current = current.expression
  }
  return current
}

function hasTypeReference(typeNode, expectedNames) {
  if (typeNode === undefined) return false
  if (ts.isTypeReferenceNode(typeNode)) {
    const name = typeNode.typeName
    return ts.isIdentifier(name) ? expectedNames.has(name.text) : expectedNames.has(name.right.text)
  }
  return false
}

function isNamedCallee(expression, expectedNames, namespaceNames, propertyName) {
  const unwrapped = unwrapExpression(expression)
  if (ts.isIdentifier(unwrapped)) return expectedNames.has(unwrapped.text)
  return ts.isPropertyAccessExpression(unwrapped)
    && ts.isIdentifier(unwrapped.expression)
    && namespaceNames.has(unwrapped.expression.text)
    && unwrapped.name.text === propertyName
}

function resolveObjectLiteral(node, constants, visited = new Set()) {
  const unwrapped = unwrapExpression(node)
  if (unwrapped === undefined) return undefined
  if (ts.isObjectLiteralExpression(unwrapped)) return unwrapped
  if (!ts.isIdentifier(unwrapped) || visited.has(unwrapped.text)) return undefined
  visited.add(unwrapped.text)
  const binding = constants.get(unwrapped.text)
  if (binding?.kind !== 'value') return undefined
  return resolveObjectLiteral(binding.node, constants, visited)
}

function directProperty(object, name) {
  const matches = []
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) continue
    const propertyName = unwrapExpression(property.name)
    const computed = ts.isComputedPropertyName(propertyName)
      ? unwrapExpression(propertyName.expression)
      : propertyName
    const text = ts.isIdentifier(computed) || ts.isStringLiteral(computed) || ts.isNoSubstitutionTemplateLiteral(computed)
      ? computed.text
      : undefined
    if (text !== name) continue
    matches.push(ts.isShorthandPropertyAssignment(property) ? property.name : property.initializer)
  }
  if (matches.length === 0) return { state: 'missing' }
  if (matches.length > 1) return { state: 'duplicate' }
  return { state: 'single', node: matches[0] }
}

function evaluateString(node, constants, visited) {
  const unwrapped = unwrapExpression(node)
  if (unwrapped === undefined) return undefined
  if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)) return unwrapped.text
  if (ts.isIdentifier(unwrapped)) {
    if (visited.has(unwrapped.text)) return undefined
    visited.add(unwrapped.text)
    const binding = constants.get(unwrapped.text)
    if (binding?.kind === 'value') return evaluateString(binding.node, constants, visited)
    if (binding?.kind === 'enum') {
      const member = binding.node.members.find((entry) => entry.name.getText() === unwrapped.text)
      return member?.initializer === undefined ? undefined : evaluateString(member.initializer, constants, visited)
    }
    return undefined
  }
  if (ts.isPropertyAccessExpression(unwrapped) && ts.isIdentifier(unwrapped.expression)) {
    const binding = constants.get(unwrapped.expression.text)
    if (binding?.kind !== 'enum') return undefined
    const member = binding.node.members.find((entry) => entry.name.getText() === unwrapped.name.text)
    return member?.initializer === undefined ? undefined : evaluateString(member.initializer, constants, visited)
  }
  if (ts.isTemplateExpression(unwrapped)) {
    let value = unwrapped.head.text
    for (const span of unwrapped.templateSpans) {
      const part = evaluateString(span.expression, constants, visited)
      if (part === undefined) return undefined
      value += part + span.literal.text
    }
    return value
  }
  if (ts.isBinaryExpression(unwrapped) && unwrapped.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = evaluateString(unwrapped.left, constants, visited)
    const right = evaluateString(unwrapped.right, constants, visited)
    return left === undefined || right === undefined ? undefined : left + right
  }
  return undefined
}

export function findPackageDirectories(source, commit, packageName) {
  const out = git(source, [
    'grep', '-l', '-E',
    `"name"[[:space:]]*:[[:space:]]*"${packageName.replaceAll('.', '\\.')}"`,
    commit, '--', 'packages/**/package.json',
  ], { allowExitOne: true })
  const dirs = []
  for (const line of out.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean)) {
    const colon = line.indexOf(':')
    if (colon < 0) continue
    const path = line.slice(colon + 1)
    if (!path.endsWith('/package.json')) continue
    const manifest = JSON.parse(readBlob(source, commit, path))
    if (manifest?.name === packageName) dirs.push(path.slice(0, -'/package.json'.length))
  }
  return [...new Set(dirs)].sort()
}

function buildSupplements(source, commit, releaseVersion) {
  const supplements = []
  for (const spec of SUPPLEMENT_SPECS) {
    const retired = typeof spec.retiredIn === 'string'
      && typeof releaseVersion === 'string'
      && compareVersions(releaseVersion, spec.retiredIn) >= 0
    const dirs = findPackageDirectories(source, commit, spec.package)
    if (dirs.length === 0) {
      if (spec.optional === true || retired) continue
      fail(`补充来源缺失：在 ${commit.slice(0, 10)} 中找不到包 ${spec.package}`)
    }
    if (dirs.length > 1) fail(`补充来源不唯一：包 ${spec.package} 出现在 ${dirs.join(', ')}`)
    const dir = dirs[0]
    const files = listTree(source, commit, `${dir}/src`).filter((path) => path.endsWith('.ts')
      && !path.endsWith('.d.ts') && !path.endsWith('.spec.ts') && !path.endsWith('.test.ts'))
    const extractors = spec.extractors ?? [spec.extractor]
    const names = new Set()
    const sources = new Set()
    for (const file of files) {
      const content = readBlob(source, commit, file)
      for (const extractor of extractors) {
        const extracted = extractToolNames(content, extractor)
        if (extracted.length === 0) continue
        sources.add(file)
        for (const name of extracted) names.add(name)
      }
    }
    if (names.size === 0) {
      if (retired) continue
      fail(`补充来源无法解析出工具名：${spec.package}（${dir}/src，${commit.slice(0, 10)}）`)
    }
    supplements.push({
      package: spec.package,
      role: spec.role,
      names: [...names].sort(),
      sources: [...sources].sort(),
      ...(spec.reason === undefined ? {} : { reason: spec.reason }),
    })
  }
  return supplements.sort((left, right) => left.package.localeCompare(right.package) || left.role.localeCompare(right.role))
}

export function buildRelease(source, ref, { allowNonTag = false } = {}) {
  const commit = resolveCommit(source, ref)
  const rootManifest = JSON.parse(readBlob(source, commit, 'package.json'))
  const tagMatch = /^(?:refs\/tags\/)?dsh-v(.+)$/.exec(ref)
  const tagVersion = tagMatch === null ? undefined : tagMatch[1]
  if (tagVersion !== undefined && rootManifest?.version !== tagVersion) {
    fail(`标签与源码版本不匹配：${ref} 的根 package.json version=${JSON.stringify(rootManifest?.version)}，期望 ${tagVersion}`)
  }
  if (tagVersion === undefined && !allowNonTag) fail(`只接受发行标签 dsh-v<version>：${ref}`)
  const version = tagVersion ?? null
  const releaseVersion = typeof rootManifest?.version === 'string' ? rootManifest.version : version
  const catalogText = readBlob(source, commit, 'docs/tool-catalog.md')
  const catalog = parseCatalogMarkdown(catalogText)
  const supplements = buildSupplements(source, commit, releaseVersion)
  const toolSupplementNames = supplements.filter((entry) => entry.role === 'tool').flatMap((entry) => entry.names)
  const excluded = supplements.filter((entry) => entry.role === 'reviewed-exclusion')
  const names = [...new Set([...catalog.names, ...catalog.aliases, ...toolSupplementNames])].sort()
  return {
    version,
    tag: ref.replace(/^refs\/tags\//, ''),
    commit,
    catalogFile: 'docs/tool-catalog.md',
    packages: catalog.packages,
    supplements,
    names,
    reviewedExclusions: excluded.flatMap((entry) => entry.names.map((name) => ({
      name,
      package: entry.package,
      reason: entry.reason,
    }))).sort((left, right) => left.name.localeCompare(right.name)),
  }
}

export function summarizeSnapshots(releases) {
  const union = (pick) => [...new Set(releases.flatMap(pick))].sort()
  return {
    names: union((release) => release.names),
    catalogNames: union((release) => release.packages.flatMap((row) => row.names)),
    aliases: union((release) => release.packages.flatMap((row) => row.aliases)),
    supplementalNames: union((release) => release.supplements.filter((entry) => entry.role === 'tool').flatMap((entry) => entry.names)),
    reviewedExclusions: union((release) => release.reviewedExclusions.map((entry) => `${entry.package}:${entry.name}`)).map((key) => {
      const [packageName, name] = key.split(':')
      const reason = releases.flatMap((release) => release.reviewedExclusions).find((entry) => entry.name === name && entry.package === packageName)?.reason ?? ''
      return { name, package: packageName, reason }
    }).sort((left, right) => left.name.localeCompare(right.name)),
  }
}

export function buildSnapshot(source) {
  const releases = RELEASE_TAGS.map((tag) => buildRelease(source, tag))
  const summary = summarizeSnapshots(releases)
  return {
    schema: 1,
    sourceRepository: 'deepseek-ai/deepseek-harness',
    generatedBy: 'scripts/update-host-tool-manifest.mjs',
    releases,
    supported: summary,
  }
}

function packagesByName(entry) {
  const map = new Map()
  for (const row of entry.packages ?? []) {
    for (const name of [...row.names, ...row.aliases]) {
      if (!map.has(name)) map.set(name, new Set())
      map.get(name).add(row.package)
    }
  }
  for (const supplement of entry.supplements ?? []) {
    if (supplement.role !== 'tool') continue
    for (const name of supplement.names) {
      if (!map.has(name)) map.set(name, new Set())
      map.get(name).add(supplement.package)
    }
  }
  return map
}

function aggregateEntry(entry) {
  if (Array.isArray(entry.releases)) return aggregateSnapshotReleases(entry.releases)
  return entry
}

function aggregateSnapshotReleases(releases) {
  const names = [...new Set(releases.flatMap((release) => release.names))].sort()
  const packageMap = new Map()
  for (const release of releases) {
    for (const [name, packages] of packagesByName(release)) {
      if (!packageMap.has(name)) packageMap.set(name, new Set())
      for (const packageName of packages) packageMap.get(name).add(packageName)
    }
  }
  const aliases = new Map()
  for (const release of releases) {
    for (const row of release.packages) {
      if (!aliases.has(row.package)) aliases.set(row.package, new Set())
      for (const alias of row.aliases) aliases.get(row.package).add(alias)
    }
  }
  const supplements = new Map()
  for (const release of releases) {
    for (const entry of release.supplements) {
      const key = `${entry.package}:${entry.role}`
      const current = supplements.get(key) ?? { package: entry.package, role: entry.role, names: new Set(), sources: new Set() }
      for (const name of entry.names) current.names.add(name)
      for (const source of entry.sources) current.sources.add(source)
      supplements.set(key, current)
    }
  }
  const schemas = new Map()
  for (const release of releases) {
    for (const row of release.packages) {
      for (const [name, hash] of Object.entries(row.schemas ?? {})) schemas.set(`${row.package}:${name}`, hash)
    }
  }
  const exclusions = new Set(releases.flatMap((release) => release.reviewedExclusions).map((entry) => `${entry.package}:${entry.name}`))
  return {
    names: new Set(names),
    packages: packageMap,
    aliases,
    supplements,
    schemas,
    exclusions,
  }
}

function toEvidenceSets(entry) {
  if (entry?.names instanceof Set) return entry
  const packages = packagesByName(entry)
  const aliases = new Map()
  const schemas = new Map()
  for (const row of entry.packages ?? []) {
    aliases.set(row.package, new Set(row.aliases ?? []))
    for (const [name, hash] of Object.entries(row.schemas ?? {})) schemas.set(`${row.package}:${name}`, hash)
  }
  const supplements = new Map()
  for (const supplement of entry.supplements ?? []) {
    supplements.set(`${supplement.package}:${supplement.role}`, {
      package: supplement.package,
      role: supplement.role,
      names: new Set(supplement.names ?? []),
      sources: new Set(supplement.sources ?? []),
    })
  }
  return {
    names: new Set(entry.names ?? []),
    packages,
    aliases,
    supplements,
    schemas,
    exclusions: new Set((entry.reviewedExclusions ?? []).map((item) => `${item.package}:${item.name}`)),
  }
}

const setDiff = (left, right) => [...left].filter((item) => !right.has(item)).sort()

export function compareEvidence(baselineInput, targetInput) {
  const baseline = toEvidenceSets(aggregateEntry(baselineInput))
  const target = toEvidenceSets(aggregateEntry(targetInput))
  const addedNames = setDiff(target.names, baseline.names)
  const removedNames = setDiff(baseline.names, target.names)
  const packageMigrations = []
  for (const name of [...new Set([...baseline.packages.keys(), ...target.packages.keys()])].sort()) {
    const before = [...(baseline.packages.get(name) ?? [])].sort()
    const after = [...(target.packages.get(name) ?? [])].sort()
    if (before.join('|') !== after.join('|')) packageMigrations.push({ name, from: before, to: after })
  }
  const aliasChanges = []
  for (const packageName of [...new Set([...baseline.aliases.keys(), ...target.aliases.keys()])].sort()) {
    const before = [...(baseline.aliases.get(packageName) ?? [])].sort()
    const after = [...(target.aliases.get(packageName) ?? [])].sort()
    if (before.join('|') !== after.join('|')) aliasChanges.push({ package: packageName, from: before, to: after })
  }
  const supplementChanges = []
  for (const key of [...new Set([...baseline.supplements.keys(), ...target.supplements.keys()])].sort()) {
    const before = baseline.supplements.get(key)
    const after = target.supplements.get(key)
    const beforeNames = [...(before?.names ?? [])].sort()
    const afterNames = [...(after?.names ?? [])].sort()
    const beforeSources = [...(before?.sources ?? [])].sort()
    const afterSources = [...(after?.sources ?? [])].sort()
    if (beforeNames.join('|') !== afterNames.join('|') || beforeSources.join('|') !== afterSources.join('|')) {
      supplementChanges.push({
        package: key.split(':')[0],
        role: key.split(':')[1],
        namesAdded: setDiff(new Set(afterNames), new Set(beforeNames)),
        namesRemoved: setDiff(new Set(beforeNames), new Set(afterNames)),
        sourcesBefore: beforeSources,
        sourcesAfter: afterSources,
      })
    }
  }
  const schemaChanges = []
  for (const key of [...new Set([...baseline.schemas.keys(), ...target.schemas.keys()])].sort()) {
    const before = baseline.schemas.get(key)
    const after = target.schemas.get(key)
    if (before === after) continue
    const separator = key.indexOf(':')
    schemaChanges.push({
      package: key.slice(0, separator),
      name: key.slice(separator + 1),
      change: before === undefined ? 'added' : after === undefined ? 'removed' : 'changed',
    })
  }
  const exclusionChanges = {
    added: setDiff(target.exclusions, baseline.exclusions),
    removed: setDiff(baseline.exclusions, target.exclusions),
  }
  const clean = addedNames.length === 0 && removedNames.length === 0 && packageMigrations.length === 0
    && aliasChanges.length === 0 && supplementChanges.length === 0 && schemaChanges.length === 0
    && exclusionChanges.added.length === 0 && exclusionChanges.removed.length === 0
  return { clean, addedNames, removedNames, packageMigrations, aliasChanges, supplementChanges, schemaChanges, exclusionChanges }
}

export function renderMarkdownReport(label, release, diff) {
  const lines = [
    `### Host tool manifest: ${label}`,
    '',
    `- Commit: \`${release?.commit ?? 'unknown'}\``,
    `- Status: \`${diff.clean ? 'clean' : 'drift'}\``,
  ]
  if (diff.commitNote !== undefined) lines.push(`- Commit changed: ${diff.commitNote}`)
  if (diff.addedNames.length > 0) lines.push(`- Added names: ${diff.addedNames.map((name) => `\`${name}\``).join(', ')}`)
  if (diff.removedNames.length > 0) lines.push(`- Removed names: ${diff.removedNames.map((name) => `\`${name}\``).join(', ')}`)
  for (const migration of diff.packageMigrations) {
    lines.push(`- Package mapping: \`${migration.name}\` ${migration.from.length ? migration.from.join(', ') : '(none)'} → ${migration.to.length ? migration.to.join(', ') : '(none)'}`)
  }
  for (const change of diff.aliasChanges) {
    lines.push(`- Aliases for \`${change.package}\`: ${change.from.length ? change.from.join(', ') : '(none)'} → ${change.to.length ? change.to.join(', ') : '(none)'}`)
  }
  for (const change of diff.supplementChanges) {
    lines.push(`- Supplement \`${change.package}\` (${change.role}): names +[${change.namesAdded.join(', ')}] -[${change.namesRemoved.join(', ')}]; sources ${change.sourcesBefore.join(', ') || '(none)'} → ${change.sourcesAfter.join(', ') || '(none)'}`)
  }
  for (const change of diff.schemaChanges) {
    lines.push(`- Schema ${change.change}: \`${change.package}\` / \`${change.name}\``)
  }
  if (diff.exclusionChanges.added.length > 0) lines.push(`- Reviewed exclusions added: ${diff.exclusionChanges.added.join(', ')}`)
  if (diff.exclusionChanges.removed.length > 0) lines.push(`- Reviewed exclusions removed: ${diff.exclusionChanges.removed.join(', ')}`)
  if (diff.clean) lines.push('- No differences against the committed manifest snapshot.')
  return `${lines.join('\n')}\n`
}

export function renderMarkdownError(label, error) {
  const message = String(error?.message ?? error ?? 'unknown error')
  const indented = message.split(/\r?\n/).map((line, index) => `${index === 0 ? '- Error: ' : '  '}${line}`).join('\n')
  return [
    `### Host tool manifest: ${label}`,
    '',
    '- Status: `error`',
    indented,
    '',
  ].join('\n')
}

function parseArgs(argv) {
  const args = { write: false, source: undefined, ref: undefined, label: undefined, report: undefined, snapshot: SNAPSHOT_PATH }
  const optionValue = (index, token) => {
    const value = argv[index + 1]
    if (typeof value !== 'string' || value === '' || value.startsWith('--')) fail(`参数 ${token} 缺少值`)
    return value
  }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--write') args.write = true
    else if (token === '--check') args.write = false
    else if (token === '--source') args.source = optionValue(index++, token)
    else if (token === '--ref') args.ref = optionValue(index++, token)
    else if (token === '--label') args.label = optionValue(index++, token)
    else if (token === '--report') args.report = optionValue(index++, token)
    else if (token === '--snapshot') args.snapshot = optionValue(index++, token)
    else fail(`未知参数：${token}`)
  }
  return args
}

function writeReport(path, text) {
  if (typeof path !== 'string' || path === '') return
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}

function readSnapshot(path) {
  if (!existsSync(path)) fail(`快照不存在：${relative(ROOT, path) || path}`)
  return JSON.parse(readFileSync(path, 'utf8'))
}

export function snapshotCheck(source, snapshotPath = SNAPSHOT_PATH) {
  const expected = buildSnapshot(source)
  const stored = readSnapshot(snapshotPath)
  return { expected, stored, problems: compareSnapshots(stored, expected) }
}

/**
 * 比较完整快照结构，而不只看工具名集合。数组顺序、重复元素、schema、补充来源、
 * 聚合字段和提交 SHA 都属于可发布契约的一部分。
 */
export function compareSnapshots(stored, expected) {
  const problems = []
  compareStructural(expected, stored, 'snapshot', problems)
  return problems
}

function structuralKey(array, value) {
  if (!value || typeof value !== 'object') return undefined
  const path = array.path
  if (path.endsWith('.releases')) return typeof value.tag === 'string' ? `tag:${value.tag}` : undefined
  if (path.endsWith('.packages')) return typeof value.package === 'string' ? `package:${value.package}` : undefined
  if (path.endsWith('.supplements')) {
    return typeof value.package === 'string' && typeof value.role === 'string'
      ? `supplement:${value.package}:${value.role}`
      : undefined
  }
  return undefined
}

function displayValue(value) {
  let rendered
  try {
    rendered = JSON.stringify(value)
  } catch {
    rendered = String(value)
  }
  if (rendered === undefined) rendered = String(value)
  return rendered.length > 240 ? `${rendered.slice(0, 237)}...` : rendered
}

function compareStructural(expected, actual, path, problems) {
  if (Object.is(expected, actual)) return
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) {
      problems.push(`${path} 类型变化：期望 ${displayValue(expected)}，快照 ${displayValue(actual)}`)
      return
    }
    const holder = { path }
    const expectedKeys = expected.map((entry) => structuralKey(holder, entry))
    const actualKeys = actual.map((entry) => structuralKey(holder, entry))
    const keyed = expected.length > 0 && expectedKeys.every(Boolean)
      && (actual.length === 0 || actualKeys.every(Boolean))
    if (!keyed) {
      if (expected.length !== actual.length) {
        problems.push(`${path} 长度变化：期望 ${expected.length}，快照 ${actual.length}`)
      }
      for (let index = 0; index < Math.max(expected.length, actual.length); index += 1) {
        compareStructural(expected[index], actual[index], `${path}[${index}]`, problems)
      }
      return
    }
    const duplicateKeys = (keys) => [...new Set(keys.filter((key, index) => keys.indexOf(key) !== index))]
    for (const key of duplicateKeys(expectedKeys)) problems.push(`${path} 期望结构中重复出现 ${key}`)
    for (const key of duplicateKeys(actualKeys)) problems.push(`${path} 快照中重复出现 ${key}`)
    const expectedMap = new Map(expected.map((entry, index) => [expectedKeys[index], entry]))
    const actualMap = new Map(actual.map((entry, index) => [actualKeys[index], entry]))
    for (const key of expectedMap.keys()) {
      if (!actualMap.has(key)) problems.push(`${path} 缺少 ${key}`)
    }
    for (const key of actualMap.keys()) {
      if (!expectedMap.has(key)) problems.push(`${path} 多出 ${key}`)
    }
    const commonExpected = [...expectedMap.keys()].filter((key) => actualMap.has(key))
    const commonActual = [...actualMap.keys()].filter((key) => expectedMap.has(key))
    if (commonExpected.length === commonActual.length
      && commonExpected.some((key, index) => key !== commonActual[index])) {
      problems.push(`${path} 顺序变化：期望 ${commonExpected.join(', ')}，快照 ${commonActual.join(', ')}`)
    }
    for (const key of commonExpected) {
      compareStructural(expectedMap.get(key), actualMap.get(key), `${path}[${key}]`, problems)
    }
    return
  }
  if (expected !== null && actual !== null && typeof expected === 'object' && typeof actual === 'object') {
    const expectedKeys = Object.keys(expected)
    const actualKeys = Object.keys(actual)
    for (const key of expectedKeys) {
      if (!Object.hasOwn(actual, key)) {
        problems.push(`${path}.${key} 缺失`)
        continue
      }
      compareStructural(expected[key], actual[key], `${path}.${key}`, problems)
    }
    for (const key of actualKeys) {
      if (!Object.hasOwn(expected, key)) problems.push(`${path}.${key} 是未识别的额外字段`)
    }
    return
  }
  problems.push(`${path} 值变化：期望 ${displayValue(expected)}，快照 ${displayValue(actual)}`)
}

export function checkRef(source, ref, snapshotPath = SNAPSHOT_PATH, label = ref) {
  const stored = readSnapshot(snapshotPath)
  const release = buildRelease(source, ref, { allowNonTag: true })
  const releases = stored.releases ?? []
  if (release.version !== null) {
    const exact = releases.find((entry) => entry.version === release.version)
    const generation = release.version.split('.').slice(0, 2).join('.')
    const baseline = exact
      ?? [...releases].reverse().find((entry) => entry.version?.startsWith(`${generation}.`))
      ?? releases.at(-1)
      ?? stored
    const diff = compareEvidence(baseline, release)
    if (exact !== undefined && exact.commit !== release.commit) {
      const commitNote = `commit 变化 ${exact.commit} → ${release.commit}`
      return { release, diff: { ...diff, clean: false, commitNote } }
    }
    return { release, diff }
  }
  const baseline = releases.at(-1) ?? stored
  return { release, diff: compareEvidence(baseline, release) }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (typeof args.source !== 'string' || args.source.trim() === '') fail('必须显式提供 --source <宿主源码仓库>')
  const source = args.source
  if (args.ref !== undefined) {
    const label = args.label ?? args.ref
    try {
      const { release, diff } = checkRef(source, args.ref, args.snapshot, label)
      const report = renderMarkdownReport(label, release, diff)
      writeReport(args.report, report)
      if (typeof args.report !== 'string' || args.report === '') process.stdout.write(report)
      if (diff.commitNote !== undefined) console.error(`update-host-tool-manifest: ${diff.commitNote}`)
      process.exitCode = diff.clean ? 0 : 1
      return
    } catch (error) {
      const report = renderMarkdownError(label, error)
      writeReport(args.report, report)
      if (typeof args.report !== 'string' || args.report === '') process.stderr.write(`${report}\n`)
      console.error(error?.stack ?? String(error))
      process.exitCode = 2
      return
    }
  }
  if (args.write) {
    const snapshot = buildSnapshot(source)
    mkdirSync(dirname(args.snapshot), { recursive: true })
    writeFileSync(args.snapshot, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
    console.log(`已写入 ${relative(ROOT, args.snapshot)}：${snapshot.releases.length} 个发行标签，${snapshot.supported.names.length} 个已知工具名`)
    return
  }
  const { expected, problems } = snapshotCheck(source, args.snapshot)
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem)
    process.exitCode = 1
    return
  }
  console.log(`宿主工具清单快照与 ${expected.releases.length} 个发行标签一致（${expected.supported.names.length} 个已知工具名）`)
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    const reportIndex = process.argv.indexOf('--report')
    const reportPath = reportIndex >= 0 ? process.argv[reportIndex + 1] : undefined
    const labelIndex = process.argv.indexOf('--label')
    const refIndex = process.argv.indexOf('--ref')
    const label = labelIndex >= 0 ? process.argv[labelIndex + 1] : refIndex >= 0 ? process.argv[refIndex + 1] : 'manifest check'
    if (typeof reportPath === 'string' && reportPath !== '' && !reportPath.startsWith('--')) {
      try {
        writeReport(reportPath, renderMarkdownError(label ?? 'manifest check', error))
      } catch (reportError) {
        console.error(`update-host-tool-manifest: 无法写入错误报告：${reportError?.message ?? reportError}`)
      }
    }
    console.error(error?.stack ?? String(error))
    process.exitCode = 2
  })
}
