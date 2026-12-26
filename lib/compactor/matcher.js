import { basename } from 'node:path'
import { SUPPORTED_TOOLS } from './config.js'
import { matchPathCommand, matchSelectString } from './path-commands.js'

const COMMON_NON_RUN_FLAGS = new Set(['-h', '--help', '-V', '--version'])
const GIT_PATCH_FLAGS = /^-[^-]*[pU]/

const RULE_BYPASS = Object.freeze({
  'pytest-v1': {
    exact: new Set(['--collect-only', '--co', '--fixtures', '--markers', '--tb=long', '--tb=full', '--tb=native']),
    prefixes: [],
  },
  'node-test-v1': {
    exact: new Set(['--watch', '--test-reporter']),
    prefixes: ['--test-reporter='],
  },
  'vitest-v1': {
    exact: new Set(['--watch', '-w', '--ui', '--reporter', '-r']),
    prefixes: ['--reporter='],
  },
  'cargo-test-v1': {
    exact: new Set(['--list', '--message-format']),
    prefixes: ['--message-format=', '--format='],
  },
  'go-test-v1': {
    exact: new Set(['-json', '-list']),
    prefixes: ['-list='],
  },
  'git-diff-v1': {
    short: GIT_PATCH_FLAGS,
    exact: new Set(['--shortstat', '--numstat', '--name-only', '--name-status', '--raw', '--summary', '--check', '--dirstat', '-z']),
    prefixes: ['--stat', '--dirstat=', '--word-diff', '--patch', '--unified'],
  },
  'git-log-v1': {
    short: GIT_PATCH_FLAGS,
    exact: new Set(['--oneline', '--graph', '--name-only', '--name-status', '--numstat', '--shortstat', '-z', '--format', '--pretty']),
    prefixes: ['--format=', '--pretty=', '--stat', '--patch', '--unified', '-S', '-G'],
  },
  'git-status-v1': {
    exact: new Set(['-s', '--short', '--porcelain', '-z']),
    prefixes: ['--porcelain='],
  },
  'tsc-v1': {
    exact: new Set(['--showConfig', '--listFiles', '--listEmittedFiles', '--listFilesOnly', '--init', '--watch', '-w', '--all']),
    prefixes: [],
  },
  'eslint-v1': {
    exact: new Set(['-f', '--format', '--print-config', '--fix-dry-run']),
    prefixes: ['--format=', '-f='],
  },
  'ruff-v1': {
    exact: new Set(['--output-format', '--format', '--show-fixes', '--diff', '--watch', '-w', '--statistics']),
    prefixes: ['--output-format=', '--format='],
  },
  'cargo-check-v1': {
    exact: new Set(['--message-format', '-vv', '--verbose']),
    prefixes: ['--message-format='],
  },
  'jest-v1': {
    exact: new Set(['--watch', '--watchAll', '--json', '--listTests', '--showConfig', '--reporters', '--outputFile']),
    prefixes: ['--reporters=', '--outputFile='],
  },
  'js-e2e-test-v1': {
    exact: new Set(['--ui', '--debug', '--list', '--watch', '-w', '--reporter', '-R']),
    prefixes: ['--reporter='],
  },
  'dotnet-test-v1': {
    exact: new Set(['--list-tests', '-t', '--blame', '--logger', '-l']),
    prefixes: ['--logger='],
  },
  'jvm-test-v1': {
    exact: new Set(['-X', '--debug', '--info', '--stacktrace']),
    prefixes: [],
  },
  'python-types-v1': {
    exact: new Set(['--outputjson', '--output', '-o', '--watch', '-w']),
    prefixes: ['--output='],
  },
  'js-lint-v1': {
    exact: new Set(['--reporter', '-f', '--format', '--write', '--fix']),
    prefixes: ['--reporter=', '--format='],
  },
  'go-diag-v1': {
    exact: new Set(['--out-format', '-json']),
    prefixes: ['--out-format='],
  },
  'native-build-v1': {
    exact: new Set(['-E', '-S', '-M', '-MM', '--preprocess']),
    prefixes: ['-fdiagnostics-format='],
  },
  'pkg-manager-v1': {
    exact: new Set(['--json', '--format']),
    prefixes: ['--format='],
  },
  'web-build-v1': {
    exact: new Set(['--watch', '-w', '--json', '--profile']),
    prefixes: ['--json='],
  },
  'docker-v1': {
    exact: new Set(['--format', '-q', '--quiet']),
    prefixes: ['--format='],
  },
  'kubectl-v1': {
    exact: new Set(['-o', '--output', '-w', '--watch', '--raw']),
    prefixes: ['--output=', '-o'],
  },
  'gh-cli-v1': {
    exact: new Set(['--json', '--jq', '--template', '-t', '--web', '-w']),
    prefixes: ['--json=', '--jq=', '--template='],
  },
  'terraform-v1': {
    exact: new Set(['-json', '-detailed-exitcode']),
    prefixes: [],
  },
})

const PKG_MANAGER_VALUE_FLAGS = new Set(['--filter', '-F', '--dir', '-C', '--prefix', '--workspace', '-w'])
const GIT_GLOBAL_VALUE_FLAGS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace'])
const KUBECTL_GLOBAL_VALUE_FLAGS = new Set(['-n', '--namespace', '--context', '--kubeconfig', '--cluster', '--user', '-s', '--server'])
const DOCKER_GLOBAL_VALUE_FLAGS = new Set(['-H', '--host', '-c', '--context', '--config', '-l', '--log-level'])
const DOCKER_COMPOSE_VALUE_FLAGS = new Set(['-f', '--file', '-p', '--project-name', '--env-file', '--profile', '--project-directory'])
const FILE_READER_PROGRAMS = new Set([
  'cat',
  'get-content',
  'gc',
  'type',
  'head',
  'tail',
  'sed',
  'awk',
  'more',
  'less',
  'bat',
  'nl',
  'tac',
  'import-csv',
  'import-clixml',
  'xxd',
  'od',
  'hexdump',
  'strings',
  'file',
  'wc',
  'diff',
  'cmp',
  'cut',
  'comm',
  'paste',
])
const BENIGN_CD_PROGRAMS = new Set(['cd', 'set-location', 'sl', 'push-location', 'pushd'])
const BENIGN_PS_PREF_RE = /^\$(?:ErrorActionPreference|OutputEncoding|ProgressPreference|PSNativeCommandUseErrorActionPreference)\s*=\s*[^|;&<>`$]+$/i
const BENIGN_PS_ENV_RE = /^\$env:[A-Za-z_][A-Za-z0-9_]*\s*=\s*[^|;&<>`$]+$/i
const BENIGN_CONSOLE_ENC_RE = /^\[Console\]::(?:OutputEncoding|InputEncoding)\s*=\s*[^|;&<>`$]+$/i
const BENIGN_EXPORT_RE = /^export\s+[A-Za-z_][A-Za-z0-9_]*=[^|;&<>`$]+$/
const UNIX_INLINE_ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*=[^\s|;&<>`$]*$/
const TRAILING_STDERR_MERGE_RE = /\s+2>&1\s*$/
const WRAPPER_PROGRAMS = new Set([
  'env', 'command', 'sudo', 'pwsh', 'powershell', 'bash', 'sh', 'zsh', 'cmd', 'xargs', 'find',
  'python', 'python3', 'py', 'node', 'deno', 'perl', 'ruby', 'php', 'lua', 'tsx', 'ts-node', 'bun',
])
const STRUCTURED_PROGRAMS = new Set(['git', 'rg', 'grep', 'select-string', 'sls'])

export function tokenizeSimpleCommand(command) {
  return tokenizeCommand(command, false)
}

// A separate literal mode rejects expansion and records unquoted pipeline
// boundaries. Only the exact Select-String pipeline grammar accepts them.
function tokenizeCommand(command, literal) {
  if (typeof command !== 'string') return { ok: false, reason: 'invalid-command' }
  const trimmed = command.trim()
  if (trimmed.length === 0) return { ok: false, reason: 'empty-command' }

  const tokens = []
  const stages = []
  let current = ''
  let quote = null
  let hasToken = false

  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index]
    if (literal && quote !== "'" && (char === '$' || char === '`')) return { ok: false, reason: 'ambiguous-command' }
    if (quote !== null) {
      if (quote === '"' && (char === '`' || char === '\\') && index + 1 < trimmed.length) {
        current += trimmed[index + 1]
        index += 1
        continue
      }
      if (char === quote) {
        if (quote === '\'' && trimmed[index + 1] === '\'') {
          current += '\''
          index += 1
          continue
        }
        quote = null
        continue
      }
      if (quote === '"' && char === '$' && trimmed[index + 1] === '(') {
        return { ok: false, reason: 'shell-control-operator' }
      }
      current += char
      continue
    }

    if (char === '\'' || char === '"') {
      quote = char
      hasToken = true
      continue
    }
    if (literal && char === '|') {
      if (hasToken) tokens.push(current)
      if (!tokens.length) return { ok: false, reason: 'ambiguous-command' }
      if (stages.length >= 2) return { ok: false, reason: 'ambiguous-command' }
      stages.push(tokens.splice(0))
      current = ''
      hasToken = false
      continue
    }
    // PowerShell permits a continuation directly following a pipe.
    if (literal && stages.length && !tokens.length && !hasToken && (char === '\r' || char === '\n')) continue
    // An initial @ may splat arguments. Embedded @ is literal in module paths.
    if (literal && (/[(){}#]/.test(char) || (char === '@' && !current))) {
      return { ok: false, reason: 'ambiguous-command' }
    }
    if (
      char === '|'
      || char === ';'
      || char === '&'
      || char === '>'
      || char === '<'
      || char === '`'
      || char === '\n'
      || char === '\r'
    ) {
      return { ok: false, reason: 'shell-control-operator' }
    }
    if (char === '$' && (trimmed[index + 1] === '(' || trimmed[index + 1] === '{')) {
      return { ok: false, reason: 'shell-control-operator' }
    }
    if (/\s/.test(char)) {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    current += char
    hasToken = true
  }

  if (quote !== null) return { ok: false, reason: 'unclosed-quote' }
  if (hasToken) tokens.push(current)
  if (tokens.length === 0) return { ok: false, reason: 'empty-command' }
  if (literal) return { ok: true, stages: [...stages, tokens] }
  return { ok: true, tokens }
}

function normalizedProgram(token) {
  let base = basename(token.replaceAll('\\', '/')).toLowerCase()
  for (const ext of ['.exe', '.cmd', '.bat', '.ps1']) {
    if (base.endsWith(ext)) {
      base = base.slice(0, -ext.length)
      break
    }
  }
  return base
}

function splitTopLevelStatements(command) {
  if (typeof command !== 'string') return null
  const statements = []
  let current = ''
  let quote = null
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]
    if (quote !== null) {
      if (quote === '"' && (char === '`' || char === '\\') && index + 1 < command.length) {
        current += char + command[index + 1]
        index += 1
        continue
      }
      if (char === quote) {
        if (quote === '\'' && command[index + 1] === '\'') {
          current += '\'\''
          index += 1
          continue
        }
        quote = null
      } else if (quote === '"' && char === '$' && command[index + 1] === '(') {
        return null
      }
      current += char
      continue
    }
    if (char === '\'' || char === '"') {
      quote = char
      current += char
      continue
    }
    if (char === ';' || char === '\n' || char === '\r') {
      const trimmed = current.trim()
      if (trimmed.length > 0) statements.push(trimmed)
      current = ''
      continue
    }
    if (char === '&' && command[index + 1] === '&') {
      const trimmed = current.trim()
      if (trimmed.length > 0) statements.push(trimmed)
      current = ''
      index += 1
      continue
    }
    if (char === '|' && command[index + 1] === '|') {
      const trimmed = current.trim()
      if (trimmed.length > 0) statements.push(trimmed)
      current = ''
      index += 1
      continue
    }
    current += char
  }
  if (quote !== null) return null
  const tail = current.trim()
  if (tail.length > 0) statements.push(tail)
  return statements.length > 0 ? statements : null
}

function isBenignPrefixStatement(statement) {
  const trimmed = statement.trim()
  if (trimmed.length === 0) return false
  if (
    BENIGN_PS_ENV_RE.test(trimmed)
    || BENIGN_PS_PREF_RE.test(trimmed)
    || BENIGN_CONSOLE_ENC_RE.test(trimmed)
    || BENIGN_EXPORT_RE.test(trimmed)
  ) {
    return true
  }
  const parsed = tokenizeSimpleCommand(trimmed)
  if (!parsed.ok || parsed.tokens.length < 2) return false
  const prog = normalizedProgram(parsed.tokens[0])
  return BENIGN_CD_PROGRAMS.has(prog)
}

function stripInlineUnixEnv(tokens) {
  let index = 0
  while (index < tokens.length - 1 && UNIX_INLINE_ENV_RE.test(tokens[index])) {
    index += 1
  }
  return tokens.slice(index)
}

function extractEffectiveSimpleTokens(command) {
  const direct = tokenizeSimpleCommand(command)
  if (direct.ok) {
    return { ok: true, tokens: stripInlineUnixEnv(direct.tokens), hadPrefix: false }
  }
  if (typeof command === 'string' && TRAILING_STDERR_MERGE_RE.test(command)) {
    const stripped = command.replace(TRAILING_STDERR_MERGE_RE, '').trim()
    const directMerged = tokenizeSimpleCommand(stripped)
    if (directMerged.ok) {
      return { ok: true, tokens: stripInlineUnixEnv(directMerged.tokens), hadPrefix: false }
    }
  }
  const statements = splitTopLevelStatements(command)
  if (!statements || statements.length < 2) {
    return direct
  }
  for (let index = 0; index < statements.length - 1; index += 1) {
    if (!isBenignPrefixStatement(statements[index])) {
      return { ok: false, reason: 'shell-control-operator' }
    }
  }
  const tailRaw = statements.at(-1).replace(TRAILING_STDERR_MERGE_RE, '').trim()
  const tailParsed = tokenizeSimpleCommand(tailRaw)
  if (!tailParsed.ok) return tailParsed
  return { ok: true, tokens: stripInlineUnixEnv(tailParsed.tokens), hadPrefix: true }
}

// Inspect every stage before allowing generic JSON/terminal cleanup. A
// wrapper can hide a reader, and a pipe can discard an explicit CLI format.
function fallbackProtection(command) {
  if (typeof command !== 'string') return null
  let reason = null
  for (const statement of splitTopLevelStatements(command) ?? [command]) {
    for (const part of statement.split('|')) {
      const stage = part.trim().replace(/^\$[\w:]+\s*=\s*/, '').replace(/^(?:[\s(&]|\.\s)+/, '')
      const parsed = tokenizeSimpleCommand(stage)
      const tokens = parsed.ok ? stripInlineUnixEnv(parsed.tokens) : stage.split(/\s+/)
      const program = normalizedProgram(tokens[0].replace(/\)+$/, ''))
      if (FILE_READER_PROGRAMS.has(program)) return 'protected-reader'
      if (program === 'git' && ['show', 'cat-file'].includes(tokens[gitSubcommandIndex(tokens)])) return 'protected-reader'
      if (/\[(?:system\.)?io\.file\]::(?:read|open)/i.test(stage)) return 'protected-reader'
      if (WRAPPER_PROGRAMS.has(program) || /\$[({]|\x60/.test(stage)) {
        if (stage.split(/[\s"'();|]+/).some(token => FILE_READER_PROGRAMS.has(normalizedProgram(token)))) return 'protected-reader'
        reason = 'ambiguous-command'
      }
      if (STRUCTURED_PROGRAMS.has(program)) reason = 'ambiguous-command'
    }
  }
  return reason
}

export function isFileReadCommand(command) {
  return fallbackProtection(command) === 'protected-reader'
}

function hasExplicitJsonOutputFlag(args) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (
      arg === '--json'
      || arg === '-json'
      || arg === '--outputjson'
      || arg === '-ojson'
      || arg === '--output=json'
      || arg === '--format=json'
      || arg === '--output-format=json'
      || arg.startsWith('--json=')
    ) {
      return true
    }
    if ((arg === '-o' || arg === '--output' || arg === '-f' || arg === '--format' || arg === '--output-format') && args[i + 1] === 'json') {
      return true
    }
  }
  return false
}

function hasBypassFlag(args, filterId) {
  const spec = RULE_BYPASS[filterId]
  for (const arg of args) {
    if (COMMON_NON_RUN_FLAGS.has(arg)) return 'non-run-flag'
    if (!spec) continue
    if (spec.exact.has(arg) || spec.short?.test(arg)) return `${filterId}-bypass-flag`
    for (const prefix of spec.prefixes) {
      if (arg.startsWith(prefix)) return `${filterId}-bypass-flag`
    }
  }
  return null
}

function unwrapRunner(tokens) {
  let index = 0
  let wrapper = null
  const prog = normalizedProgram(tokens[0])

  if ((prog === 'uv' || prog === 'poetry') && tokens[1] === 'run' && tokens[2]) {
    index = 2
    wrapper = `${prog}-run`
  } else if ((prog === 'npx' || prog === 'bunx') && tokens[1]) {
    index = 1
    while (index < tokens.length && tokens[index].startsWith('-')) index += 1
    if (index >= tokens.length) return { tokens, wrapper: null }
    wrapper = prog
  } else if (prog === 'pnpm' || prog === 'yarn' || prog === 'npm' || prog === 'bun') {
    let cursor = 1
    while (cursor < tokens.length) {
      const tok = tokens[cursor]
      if (PKG_MANAGER_VALUE_FLAGS.has(tok)) {
        cursor += 2
        continue
      }
      if (tok.startsWith('-')) {
        cursor += 1
        continue
      }
      break
    }
    const sub = tokens[cursor]?.toLowerCase()
    if ((sub === 'exec' || sub === 'dlx') && tokens[cursor + 1]) {
      index = cursor + 1
      wrapper = `${prog}-${sub}`
    }
  }

  return { tokens: tokens.slice(index), wrapper }
}

function gitSubcommandIndex(tokens) {
  let cursor = 1
  while (cursor < tokens.length) {
    const tok = tokens[cursor]
    if (GIT_GLOBAL_VALUE_FLAGS.has(tok)) {
      cursor += 2
      continue
    }
    if (tok.startsWith('-')) {
      cursor += 1
      continue
    }
    break
  }
  return cursor
}

function matchGit(tokens) {
  const cursor = gitSubcommandIndex(tokens)
  const sub = tokens[cursor]?.toLowerCase()
  const args = tokens.slice(cursor + 1)
  if (sub === 'diff') return { filters: ['git-diff-v1'], templateId: 'git:diff', args }
  if (sub === 'log') return { filters: ['git-log-v1'], templateId: 'git:log', args }
  if (sub === 'status') return { filters: ['git-status-v1'], templateId: 'git:status', args }
  if (sub === 'grep' || sub === 'ls-files' || sub === 'ls-tree') {
    for (let i = 1; i < cursor; i += 1) {
      if (tokens[i] === '-C') i += 1
      else if (tokens[i] !== '--no-pager') return { matched: false, reason: 'ambiguous-command', templateId: 'git:' + sub }
    }
    return matchPathCommand('git:' + sub, args)
  }
  return null
}

function matchCargo(tokens) {
  let cursor = 1
  while (cursor < tokens.length && (tokens[cursor].startsWith('+') || tokens[cursor].startsWith('-'))) {
    cursor += 1
  }
  const sub = tokens[cursor]?.toLowerCase()
  const args = tokens.slice(cursor + 1)
  if (sub === 'test') return { filters: ['cargo-test-v1'], templateId: 'cargo:test', args }
  if (sub === 'nextest' && tokens[cursor + 1]?.toLowerCase() === 'run') {
    return { filters: ['cargo-test-v1'], templateId: 'cargo:nextest', args: tokens.slice(cursor + 2) }
  }
  if (sub === 'check' || sub === 'clippy' || sub === 'build') {
    return { filters: ['cargo-check-v1'], templateId: `cargo:${sub}`, args }
  }
  return null
}

function matchPackageManagerScript(program, tokens) {
  let cursor = 1
  while (cursor < tokens.length) {
    const tok = tokens[cursor]
    if (PKG_MANAGER_VALUE_FLAGS.has(tok)) {
      cursor += 2
      continue
    }
    if (tok.startsWith('-')) {
      cursor += 1
      continue
    }
    break
  }
  const sub = tokens[cursor]?.toLowerCase()
  if (!sub) return null
  const script = sub === 'run' ? tokens[cursor + 1]?.toLowerCase() : sub
  const args = tokens.slice(sub === 'run' ? cursor + 2 : cursor + 1)
  if (sub !== 'run' && (sub === 'install' || sub === 'i' || sub === 'ci' || sub === 'add' || sub === 'audit' || sub === 'outdated')) {
    return { filters: ['pkg-manager-v1'], templateId: `${program}:${sub}`, args }
  }
  if (script === 'test') {
    return { filters: ['node-test-v1', 'vitest-v1', 'jest-v1'], templateId: `${program}:test`, args }
  }
  if (script === 'typecheck') {
    return { filters: ['tsc-v1'], templateId: `${program}:typecheck`, args }
  }
  if (script === 'lint') {
    return { filters: ['eslint-v1', 'js-lint-v1'], templateId: `${program}:lint`, args }
  }
  if (script === 'check') {
    return { filters: ['tsc-v1', 'eslint-v1', 'js-lint-v1'], templateId: `${program}:check`, args }
  }
  if (script === 'build') {
    return { filters: ['web-build-v1'], templateId: `${program}:build`, args }
  }
  if (script === 'vitest') {
    return { filters: ['vitest-v1'], templateId: `${program}:vitest`, args }
  }
  if (script === 'jest') {
    return { filters: ['jest-v1'], templateId: `${program}:jest`, args }
  }
  if (script === 'tsc') {
    return { filters: ['tsc-v1'], templateId: `${program}:tsc`, args }
  }
  if (script === 'eslint') {
    return { filters: ['eslint-v1'], templateId: `${program}:eslint`, args }
  }
  return null
}

function resolveCandidate(rawTokens) {
  const { tokens, wrapper } = unwrapRunner(rawTokens)
  if (tokens.length === 0) return null
  const program = normalizedProgram(tokens[0])
  const suffix = wrapper ? `:${wrapper}` : ''

  if (program === 'pytest' || program === 'py.test') {
    return { filters: ['pytest-v1'], templateId: `pytest${suffix || ':direct'}`, args: tokens.slice(1) }
  }
  if ((program === 'python' || program === 'python3' || program === 'py') && tokens[1] === '-m' && tokens[2]) {
    const mod = tokens[2].toLowerCase()
    if (mod === 'pytest') {
      return { filters: ['pytest-v1'], templateId: 'pytest:python-module', args: tokens.slice(3) }
    }
    if (mod === 'ruff' && tokens[3]?.toLowerCase() === 'check') {
      return { filters: ['ruff-v1'], templateId: 'ruff:python-module', args: tokens.slice(4) }
    }
    if (mod === 'mypy') {
      return { filters: ['python-types-v1'], templateId: 'mypy:python-module', args: tokens.slice(3) }
    }
    if (mod === 'pyright' || mod === 'basedpyright') {
      return { filters: ['python-types-v1'], templateId: `${mod}:python-module`, args: tokens.slice(3) }
    }
    if (mod === 'pip' && ['install', 'list', 'audit'].includes(tokens[3]?.toLowerCase() ?? '')) {
      return { filters: ['pkg-manager-v1'], templateId: `pip:python-${tokens[3].toLowerCase()}`, args: tokens.slice(4) }
    }
    return null
  }
  if (program === 'node') {
    const args = tokens.slice(1)
    if (args.includes('--test')) {
      return { filters: ['node-test-v1'], templateId: 'node:test', args }
    }
    return null
  }
  if (program === 'vitest') {
    const args = tokens.slice(1)
    if (args[0]?.toLowerCase() === 'watch') {
      return { matched: false, reason: 'vitest-watch-bypass' }
    }
    return { filters: ['vitest-v1'], templateId: `vitest${suffix || ':direct'}`, args }
  }
  if (program === 'jest') {
    return { filters: ['jest-v1'], templateId: `jest${suffix || ':direct'}`, args: tokens.slice(1) }
  }
  if (program === 'playwright' && tokens[1]?.toLowerCase() === 'test') {
    return { filters: ['js-e2e-test-v1'], templateId: `playwright${suffix || ':test'}`, args: tokens.slice(2) }
  }
  if (program === 'mocha') {
    return { filters: ['js-e2e-test-v1'], templateId: `mocha${suffix || ':direct'}`, args: tokens.slice(1) }
  }
  if (program === 'dotnet') {
    const sub = tokens[1]?.toLowerCase()
    if (sub === 'test') return { filters: ['dotnet-test-v1'], templateId: 'dotnet:test', args: tokens.slice(2) }
    if (sub === 'build') return { filters: ['native-build-v1'], templateId: 'dotnet:build', args: tokens.slice(2) }
    return null
  }
  if (program === 'mvn' || program === 'mvnw') {
    const args = tokens.slice(1)
    if (args.some((a) => ['test', 'verify', 'surefire:test'].includes(a.toLowerCase()))) {
      return { filters: ['jvm-test-v1'], templateId: 'maven:test', args }
    }
    return null
  }
  if (program === 'gradle' || program === 'gradlew') {
    const args = tokens.slice(1)
    if (args.some((a) => ['test', 'check', ':test'].includes(a.toLowerCase()))) {
      return { filters: ['jvm-test-v1'], templateId: 'gradle:test', args }
    }
    return null
  }
  if (program === 'go') {
    const sub = tokens[1]?.toLowerCase()
    if (sub === 'test') return { filters: ['go-test-v1'], templateId: 'go:test', args: tokens.slice(2) }
    if (sub === 'vet' || sub === 'build') return { filters: ['go-diag-v1'], templateId: `go:${sub}`, args: tokens.slice(2) }
    return null
  }
  if (program === 'golangci-lint') {
    return { filters: ['go-diag-v1'], templateId: 'golangci-lint:run', args: tokens.slice(1) }
  }
  if (program === 'cargo') {
    return matchCargo(tokens)
  }
  if (program === 'git') {
    return matchGit(tokens)
  }
  if (program === 'rg' || program === 'grep') return matchPathCommand(program, tokens.slice(1))
  if (program === 'tsc') {
    return { filters: ['tsc-v1'], templateId: `tsc${suffix || ':direct'}`, args: tokens.slice(1) }
  }
  if (program === 'eslint') {
    return { filters: ['eslint-v1'], templateId: `eslint${suffix || ':direct'}`, args: tokens.slice(1) }
  }
  if (program === 'ruff') {
    const sub = tokens[1]?.toLowerCase()
    if (sub === 'check') {
      return { filters: ['ruff-v1'], templateId: `ruff${suffix || ':check'}`, args: tokens.slice(2) }
    }
    return null
  }
  if (program === 'mypy' || program === 'pyright' || program === 'basedpyright') {
    return { filters: ['python-types-v1'], templateId: `${program}${suffix || ':direct'}`, args: tokens.slice(1) }
  }
  if (program === 'biome') {
    const sub = tokens[1]?.toLowerCase()
    if (sub === 'check' || sub === 'lint' || sub === 'ci') {
      return { filters: ['js-lint-v1'], templateId: `biome${suffix}:${sub}`, args: tokens.slice(2) }
    }
    return null
  }
  if (program === 'oxlint') {
    return { filters: ['js-lint-v1'], templateId: `oxlint${suffix || ':direct'}`, args: tokens.slice(1) }
  }
  if (['gcc', 'g++', 'clang', 'clang++', 'cc', 'c++', 'make'].includes(program)) {
    return { filters: ['native-build-v1'], templateId: `${program}:direct`, args: tokens.slice(1) }
  }
  if (program === 'cmake' && tokens.includes('--build')) {
    return { filters: ['native-build-v1'], templateId: 'cmake:build', args: tokens.slice(1) }
  }
  if (program === 'pip' || program === 'pip3') {
    const sub = tokens[1]?.toLowerCase()
    if (sub === 'install' || sub === 'list' || sub === 'audit') {
      return { filters: ['pkg-manager-v1'], templateId: `pip:${sub}`, args: tokens.slice(2) }
    }
    return null
  }
  if (program === 'uv') {
    const sub = tokens[1]?.toLowerCase()
    if (sub === 'sync' || sub === 'add' || (sub === 'pip' && ['install', 'list'].includes(tokens[2]?.toLowerCase() ?? ''))) {
      return { filters: ['pkg-manager-v1'], templateId: `uv:${sub}`, args: tokens.slice(2) }
    }
    return null
  }
  if (program === 'vite' && tokens[1]?.toLowerCase() === 'build') {
    return { filters: ['web-build-v1'], templateId: `vite${suffix}:build`, args: tokens.slice(2) }
  }
  if (program === 'next' && tokens[1]?.toLowerCase() === 'build') {
    return { filters: ['web-build-v1'], templateId: `next${suffix}:build`, args: tokens.slice(2) }
  }
  if (program === 'webpack' || program === 'tsup') {
    return { filters: ['web-build-v1'], templateId: `${program}${suffix || ':build'}`, args: tokens.slice(1) }
  }
  if (program === 'docker') {
    let cursor = 1
    while (cursor < tokens.length) {
      const tok = tokens[cursor]
      if (DOCKER_GLOBAL_VALUE_FLAGS.has(tok)) {
        cursor += 2
        continue
      }
      if (tok.startsWith('-')) {
        cursor += 1
        continue
      }
      break
    }
    const sub = tokens[cursor]?.toLowerCase()
    if (sub === 'ps' || sub === 'images' || sub === 'build') {
      return { filters: ['docker-v1'], templateId: `docker:${sub}`, args: tokens.slice(cursor + 1) }
    }
    if (sub === 'compose') {
      let cCursor = cursor + 1
      while (cCursor < tokens.length) {
        const tok = tokens[cCursor]
        if (DOCKER_COMPOSE_VALUE_FLAGS.has(tok)) {
          cCursor += 2
          continue
        }
        if (tok.startsWith('-')) {
          cCursor += 1
          continue
        }
        break
      }
      const cSub = tokens[cCursor]?.toLowerCase()
      if (cSub === 'ps' || cSub === 'build') {
        return { filters: ['docker-v1'], templateId: `docker:compose-${cSub}`, args: tokens.slice(cCursor + 1) }
      }
    }
    if (sub === 'buildx' && tokens[cursor + 1]?.toLowerCase() === 'build') {
      return { filters: ['docker-v1'], templateId: 'docker:buildx-build', args: tokens.slice(cursor + 2) }
    }
    return null
  }
  if (program === 'kubectl') {
    let cursor = 1
    while (cursor < tokens.length) {
      const tok = tokens[cursor]
      if (KUBECTL_GLOBAL_VALUE_FLAGS.has(tok)) {
        cursor += 2
        continue
      }
      if (tok.startsWith('-')) {
        cursor += 1
        continue
      }
      break
    }
    const sub = tokens[cursor]?.toLowerCase()
    if (sub === 'get' || sub === 'events') {
      return { filters: ['kubectl-v1'], templateId: `kubectl:${sub}`, args: tokens.slice(cursor + 1) }
    }
    return null
  }
  if (program === 'helm') {
    const sub = tokens[1]?.toLowerCase()
    if (sub === 'list' || sub === 'ls') {
      return { filters: ['kubectl-v1'], templateId: 'helm:list', args: tokens.slice(2) }
    }
    return null
  }
  if (program === 'gh') {
    const sub = tokens[1]?.toLowerCase()
    const action = tokens[2]?.toLowerCase()
    if (
      (sub === 'pr' && ['list', 'view', 'checks'].includes(action ?? ''))
      || (sub === 'issue' && ['list', 'view'].includes(action ?? ''))
      || (sub === 'run' && ['list', 'view'].includes(action ?? ''))
    ) {
      return { filters: ['gh-cli-v1'], templateId: `gh:${sub}-${action}`, args: tokens.slice(3) }
    }
    return null
  }
  if (program === 'terraform') {
    let cursor = 1
    while (cursor < tokens.length && tokens[cursor].startsWith('-')) {
      cursor += 1
    }
    if (tokens[cursor]?.toLowerCase() === 'plan') {
      return { filters: ['terraform-v1'], templateId: 'terraform:plan', args: tokens.slice(cursor + 1) }
    }
    return null
  }
  if (program === 'npm' || program === 'pnpm' || program === 'yarn' || program === 'bun') {
    return matchPackageManagerScript(program, tokens)
  }
  return null
}

function fallbackShellMatch(command, toonEnabled, genericEnabled, reason) {
  const protection = fallbackProtection(command)
  if (protection) {
    const preservedReason = protection === 'ambiguous-command' && reason === 'shell-control-operator'
      ? reason
      : protection
    return { matched: false, reason: preservedReason }
  }
  const filters = []
  if (toonEnabled) filters.push('json-toon-v1')
  if (genericEnabled) filters.push('terminal-clean-v1')
  if (filters.length === 0) return { matched: false, reason }
  return {
    matched: true,
    filter: filters[0],
    filters,
    templateId: filters[0] === 'json-toon-v1' ? 'shell:json-toon' : 'shell:terminal-clean',
  }
}

export function matchCommandTemplate(toolName, command, enabledFilters = []) {
  if (typeof toolName === 'string' && toolName.startsWith('mcp__')) {
    if (!enabledFilters.includes('json-toon-v1')) {
      return {
        matched: false,
        reason: 'filter-disabled:json-toon-v1',
        candidateFilter: 'json-toon-v1',
        templateId: 'mcp:json-toon',
      }
    }
    return {
      matched: true,
      filter: 'json-toon-v1',
      filters: ['json-toon-v1'],
      templateId: 'mcp:json-toon',
    }
  }
  if (!SUPPORTED_TOOLS.includes(toolName)) {
    return { matched: false, reason: 'unsupported-tool' }
  }
  const genericEnabled = enabledFilters.includes('terminal-clean-v1')
  const toonEnabled = enabledFilters.includes('json-toon-v1')
  if (toolName === 'job_output') {
    return {
      matched: false,
      reason: 'job-output-protected',
      templateId: 'job_output:protected',
    }
  }

  let candidate
  if (toolName === 'pwsh' && typeof command === 'string' && /^\s*Select-String\s/i.test(command)) {
    const parsed = tokenizeCommand(command, true)
    if (!parsed.ok) return { matched: false, reason: parsed.reason }
    candidate = matchSelectString(parsed.stages)
  } else {
    const parsed = extractEffectiveSimpleTokens(command)
    if (!parsed.ok) {
      if (parsed.reason !== 'shell-control-operator') return { matched: false, reason: parsed.reason }
      return fallbackShellMatch(command, toonEnabled, genericEnabled, parsed.reason)
    }
    candidate = resolveCandidate(parsed.tokens)
    if (!candidate) return fallbackShellMatch(command, toonEnabled, genericEnabled, 'no-matching-template')
    if (candidate.navigation) {
      const literal = tokenizeCommand(command, true)
      if (!literal.ok || literal.stages.length !== 1 || !STRUCTURED_PROGRAMS.has(normalizedProgram(literal.stages[0][0]))) {
        return { matched: false, reason: 'ambiguous-command', templateId: candidate.templateId }
      }
    }
  }
  if (candidate.matched === false) {
    return candidate
  }

  const eligible = []
  let firstBypassReason = null
  for (const filterId of candidate.filters) {
    const bypassReason = hasBypassFlag(candidate.args, filterId)
    if (bypassReason) {
      firstBypassReason ??= bypassReason
      continue
    }
    eligible.push(filterId)
  }
  if (eligible.length === 0) {
    if (toonEnabled && !candidate.templateId.startsWith('git:') && hasExplicitJsonOutputFlag(candidate.args)) {
      return {
        matched: true,
        filter: 'json-toon-v1',
        filters: ['json-toon-v1'],
        templateId: 'shell:json-toon',
      }
    }
    return { matched: false, reason: firstBypassReason ?? 'non-run-flag', templateId: candidate.templateId }
  }

  const active = eligible.filter((filterId) => enabledFilters.includes(filterId))
  if (active.length === 0) {
    return {
      matched: false,
      reason: `filter-disabled:${eligible[0]}`,
      candidateFilter: eligible[0],
      templateId: candidate.templateId,
    }
  }
  return {
    matched: true,
    filter: active[0],
    filters: active,
    templateId: candidate.templateId,
    ...(candidate.variant ? { variant: candidate.variant } : {}),
  }
}
