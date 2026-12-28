import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import test from 'node:test'
import { promisify } from 'node:util'
import { matchCommandTemplate } from '../lib/compactor/matcher.js'
import { SUPPORTED_FILTERS, getFilterSpec } from '../lib/compactor/registry.js'
import { createWasmCompactor } from '../lib/compactor/wasm-host.js'

const execFileAsync = promisify(execFile)

test('paths: route public CLI queries and literal PowerShell pipelines to one lossless rule', () => {
  const cases = [
    ['bash', "rg -n --no-heading --color never --sort path -F 'pub fn ' crates", 'rg:search'],
    ['pwsh', 'rg.exe -n -g "*.ts" "account" src', 'rg:search'],
    ['bash', "git grep -n -F -e 'export ' -- 'packages/core/*.ts'", 'git:grep'],
    ['bash', 'rg --line-number --column -F foo src', 'rg:search', 'search-paths-v1', 'column'],
    ['bash', 'git grep -n --column -F foo -- src', 'git:grep', 'search-paths-v1', 'column'],
    ['pwsh', 'git -C "D:\\My Repo" grep -n -I --no-color -- value src', 'git:grep'],
    ['bash', 'grep -rnH -F needle src', 'grep:search'],
    ['bash', 'grep --line-number --with-filename -e needle file', 'grep:search'],
    ['pwsh', "Select-String -Path 'src/*.ts' -Pattern 'foo|bar' -Context 1,3 | Out-String", 'pwsh:select-string'],
    ['pwsh', 'select-string -LiteralPath "D:\\My Repo\\a.ts" -Pattern "foo" -ErrorAction Stop | Select-Object -First 12 | Out-String -Width 400', 'pwsh:select-string'],
    ['pwsh', "Select-String -Path *.ts -Pattern 'foo' -Context 1, 2 |\n Select-Object -Last 5 |\r\n Out-String", 'pwsh:select-string'],
    ['bash', "git ls-files -- '*.rs'", 'git:ls-files', 'file-list-v1'],
    ['pwsh', 'git ls-tree -r --name-only HEAD', 'git:ls-tree', 'file-list-v1'],
    ['bash', 'rg --files --sort path crates', 'rg:files', 'file-list-v1'],
    ['pwsh', "rg -n --no-config --no-ignore --no-heading --color never --sort path -g '*.go' -F 'func ' cobra@v1.10.2", 'rg:search'],
    ['bash', 'rg --files node_modules/@scope/pkg', 'rg:files', 'file-list-v1'],
  ]
  for (const [tool, command, templateId, filter = 'search-paths-v1', variant] of cases) {
    const actual = matchCommandTemplate(tool, command, SUPPORTED_FILTERS)
    assert.deepEqual(actual, {
      matched: true, filter, filters: [filter], templateId,
      ...(variant ? { variant } : {}),
    }, command)
    const disabled = matchCommandTemplate(tool, command, ['terminal-clean-v1', 'json-toon-v1'])
    assert.equal(disabled.reason, 'filter-disabled:' + filter, command)
  }
})

test('paths: reject ambiguous commands and preserve explicit formats even with all fallbacks available', () => {
  for (const command of [
    'rg -n --json text', 'rg -n --heading text', 'rg -n -A5 text', 'rg -n -o text', 'rg -nI foo',
    'rg -n --color always text', 'rg -n --files-with-matches text', 'rg --files -0',
    'rg -n "$pattern" src', 'rg -n foo 2>&1', 'rg --files | sort', 'rg -n foo; git status',
    'rg --files @paths', 'rg --files @($folders)', 'rg -n text src/@{name=value}',
    'git grep -n --null foo', 'git grep --count -n foo', 'git grep --no-filename -n foo',
    'git ls-files --stage', 'git ls-files -z', 'git ls-files -t', 'git ls-tree -r HEAD',
    'git -p ls-files', 'git -c grep.heading=true grep -n text', 'git log --stat=80 --json',
    'git ls-tree -r -z --name-only HEAD', 'git ls-files --format="%(path)"',
    'grep -nH --color=always foo src', 'grep -nH -c foo', 'grep -nH -h foo file',
    'Select-String -Path *.js -Pattern foo | Select-Object -ExpandProperty Line | Out-String',
    'Select-String -Path *.js -Pattern foo | Out-String; Write-Output hi',
    'Select-String -Path *.js -Pattern foo | Out-String\nGet-Content secret',
    'Select-String -Path $files -Pattern foo | Out-String',
    'Select-String -Path *.js -Pattern foo | Select-Object -First $n | Out-String',
    'Select-String -Path *.js -Pattern foo | Out-String > file',
    'Get-ChildItem *.js | Select-String -Pattern foo | Out-String',
    'python -c "open(\'src/index.js\').read()"',
    'node -e "console.log(require(\'fs\').readFileSync(\'src/index.js\', \'utf8\'))"',
    'xxd src/index.js', 'od -c src/index.js', 'diff src/a.js src/b.js',
    'git log --stat -n 6', 'git log --stat=100', 'git log --patch-with-stat',
    'git diff -p', 'git diff -wp', 'git diff --patch', 'git diff --patch-with-raw',
    'git diff -U', 'git diff -U5', 'git diff --unified', 'git diff --unified=20',
    'git diff -p | Out-String', 'git show HEAD:src/main.ts', 'git cat-file blob HEAD:main.ts',
    '$x = Get-Content file; $x', '$x=Get-Content file', 'pwsh -c "Get-Content a.ts"',
    'env cat source.js', 'env LANG=C cat source.js', "bash -c 'cat src/index.js'",
    'echo $(cat src/code.ts)', '$x = $(Get-Content src/code.ts)', '[IO.File]::ReadAllText("app.js")',
    'cat<file.json', 'uv run cat example', 'poetry run cat example',
    'python3.11 -c "print(open(\'src/a.py\').read())"',
    'Get-ChildItem data.json | ForEach-Object { Get-Content $_ }',
    'Select-String -Path "C:\\$folder\\*.js" -Pattern foo | Out-String',
    'rg -n foo "C:\\$folder\\*.js"',
    'Get-ChildItem "C:\\$folder\\*.js"',
    'timeout 1 cat data.json',
    'zcat data.json.gz',
    'iex "Get-Content data.json"',
    'git diff $fmt 5ccb926 fe5e7fc -- lib/compactor/matcher.js',
  ]) {
    assert.equal(matchCommandTemplate('pwsh', command, SUPPORTED_FILTERS).matched, false, command)
  }
  assert.deepEqual(matchCommandTemplate('bash', 'rg -n foo -- --column', SUPPORTED_FILTERS), {
    matched: true,
    filter: 'search-paths-v1',
    filters: ['search-paths-v1'],
    templateId: 'rg:search',
  })
  assert.equal(matchCommandTemplate('bash', 'Select-String -Path *.js -Pattern foo | Out-String', SUPPORTED_FILTERS).matched, false)
  for (const command of ['mvn test && echo done', 'pytest -q | Select-Object -Last 20']) {
    const result = matchCommandTemplate('pwsh', command, SUPPORTED_FILTERS)
    assert.equal(result.matched, true, command)
    assert.ok(result.filters.includes('terminal-clean-v1'), command)
  }
  assert.equal(
    matchCommandTemplate('bash', 'git diff $fmt 5ccb926 fe5e7fc -- lib/compactor/matcher.js', SUPPORTED_FILTERS).reason,
    'ambiguous-command',
  )
})

test('paths: bare-name readers, unknown wrappers, and explicit Git presentation stay protected', () => {
  for (const command of [
    'timeout 1 cat data.json',
    'timeout 1 cat DATA',
    'zcat DATA',
  ]) {
    const result = matchCommandTemplate('pwsh', command, SUPPORTED_FILTERS)
    assert.equal(result.matched, false, command)
    assert.equal(result.reason, 'ambiguous-command', command)
  }
  assert.equal(matchCommandTemplate('pwsh', 'cat DATA', SUPPORTED_FILTERS).reason, 'protected-reader')
  assert.equal(matchCommandTemplate('pwsh', 'timeout 1 custom-cli DATA', SUPPORTED_FILTERS).matched, false)
  for (const command of [
    'git diff --abbrev=40 5ccb926 fe5e7fc -- lib/compactor/matcher.js',
    'git -c diff.context=30 diff 5ccb926 fe5e7fc -- lib/compactor/matcher.js',
    'git diff -C -C 5ccb926 fe5e7fc -- lib/compactor/matcher.js',
    'git diff --find-copies 5ccb926 fe5e7fc -- lib/compactor/matcher.js',
    'git -p diff 5ccb926 fe5e7fc -- lib/compactor/matcher.js',
    'git --paginate diff 5ccb926 fe5e7fc -- lib/compactor/matcher.js',
  ]) {
    const result = matchCommandTemplate('pwsh', command, SUPPORTED_FILTERS)
    assert.equal(result.matched, false, command)
    assert.equal(result.reason, 'git-diff-v1-bypass-flag', command)
  }
  const decorated = matchCommandTemplate(
    'pwsh',
    'git log --decorate -n 4 5ccb926 fe5e7fc',
    SUPPORTED_FILTERS,
  )
  assert.equal(decorated.matched, false)
  assert.equal(decorated.reason, 'git-log-v1-bypass-flag')
  assert.equal(
    matchCommandTemplate('pwsh', 'git -c color.ui=always diff 5ccb926 fe5e7fc -- lib/compactor/matcher.js', SUPPORTED_FILTERS).matched,
    true,
    'color-only global config remains supported',
  )
})

test('unknown programs and Git presentation environment never become generic fallback sources', () => {
  for (const command of [
    'unknown-cmd',
    'unknown-cmd --flag=value',
    'read-wrapper --file=DATA',
    'read-wrapper -- DATA',
    'tar -xOfDATA',
  ]) {
    const result = matchCommandTemplate('bash', command, SUPPORTED_FILTERS)
    assert.equal(result.matched, false, command)
    assert.equal(result.reason, 'ambiguous-command', command)
  }
  for (const [tool, command] of [
    [
      'bash',
      'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=diff.context GIT_CONFIG_VALUE_0=30 git diff 5ccb926 fe5e7fc -- lib/compactor/matcher.js',
    ],
    [
      'bash',
      'export GIT_CONFIG_COUNT=1; GIT_CONFIG_KEY_0=diff.context GIT_CONFIG_VALUE_0=30 git diff 5ccb926 fe5e7fc -- lib/compactor/matcher.js',
    ],
    [
      'pwsh',
      '$env:GIT_CONFIG_COUNT="1"; $env:GIT_CONFIG_KEY_0="diff.context"; $env:GIT_CONFIG_VALUE_0="30"; git diff 5ccb926 fe5e7fc -- lib/compactor/matcher.js',
    ],
    ['bash', 'git diff \\--unified=30 5ccb926 fe5e7fc -- lib/compactor/matcher.js'],
    ['bash', 'git diff 5ccb926 fe5e7fc -- lib/compactor/matcher.js 2>&1'],
  ]) {
    const result = matchCommandTemplate(tool, command, SUPPORTED_FILTERS)
    assert.equal(result.matched, false, command)
    assert.equal(result.reason, 'ambiguous-command', command)
  }
  const cargo = matchCommandTemplate('bash', 'RUST_LOG=info cargo test --lib 2>&1', SUPPORTED_FILTERS)
  assert.equal(cargo.matched, true)
  assert.equal(cargo.templateId, 'cargo:test')
  const coloredGit = matchCommandTemplate(
    'bash',
    'git -c color.ui=always diff 5ccb926 fe5e7fc -- lib/compactor/matcher.js',
    SUPPORTED_FILTERS,
  )
  assert.equal(coloredGit.matched, true)
  assert.equal(coloredGit.templateId, 'git:diff')
})

test('PowerShell AST confirms the two static Select-String templates and rejects a dynamic path', async (t) => {
  try {
    await execFileAsync('pwsh', ['-NoProfile', '-Command', 'exit 0'])
  } catch (error) {
    if (process.env.COMPACTOR_CLI_CI === '1' && process.platform === 'win32') {
      throw new Error(`pwsh is required by the compactor CLI workflow: ${error?.message ?? String(error)}`)
    }
    t.skip('pwsh is unavailable')
    return
  }
  const samples = [
    "Select-String -Path 'src/*.ts' -Pattern 'foo|bar' -Context 1,3 | Out-String",
    "Select-String -Path 'src/*.ts' -Pattern 'foo' | Select-Object -First 12 | Out-String -Width 400",
    'Select-String -Path "C:\\$folder\\*.js" -Pattern foo | Out-String',
  ]
  const quoted = samples.map(sample => `'${sample.replaceAll("'", "''")}'`).join(',')
  const script = [
    `$samples = @(${quoted})`,
    '$rows = foreach ($sample in $samples) {',
    '  $tokens = $null',
    '  $errors = $null',
    '  $ast = [System.Management.Automation.Language.Parser]::ParseInput($sample, [ref]$tokens, [ref]$errors)',
    '  $commands = @($ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.CommandAst] }, $true) | ForEach-Object { $_.GetCommandName().ToLowerInvariant() })',
    '  $variables = @($ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.VariableExpressionAst] }, $true) | ForEach-Object { $_.VariablePath.UserPath })',
    '  [pscustomobject]@{ errors = $errors.Count; commands = $commands; variables = $variables } | ConvertTo-Json -Compress',
    '}',
    '$rows -join "`n"',
  ].join('; ')
  const { stdout } = await execFileAsync('pwsh', ['-NoProfile', '-Command', script])
  const parsed = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
  assert.deepEqual(parsed[0], { errors: 0, commands: ['select-string', 'out-string'], variables: [] })
  assert.deepEqual(parsed[1], { errors: 0, commands: ['select-string', 'select-object', 'out-string'], variables: [] })
  assert.equal(parsed[2].errors, 0)
  assert.ok(parsed[2].variables.includes('folder'))

  assert.equal(matchCommandTemplate('pwsh', samples[0], SUPPORTED_FILTERS).matched, true)
  assert.equal(matchCommandTemplate('pwsh', samples[1], SUPPORTED_FILTERS).matched, true)
  assert.equal(matchCommandTemplate('pwsh', samples[2], SUPPORTED_FILTERS).matched, false)
})

const NAVIGATION_SAMPLE_CATEGORIES = ['success', 'sparse', 'failure', 'unknown', 'protected']

// ADR 0026 evidence checklist: every operation advertised by a verified navigation rule
// carries concrete samples for all five categories. The failure samples stay syntactically
// routable and are expected to produce non-clean output; unknown and protected samples must
// never enter a path transform.
const NAVIGATION_SAMPLE_MATRIX = {
  'rg -n': {
    tool: 'pwsh',
    filter: 'search-paths-v1',
    templateId: 'rg:search',
    kind: 'search',
    success: 'rg -n -F needle src',
    sparse: "rg -n -F needle -g '*.ts' src/one",
    failure: 'rg -n -F needle missing-dir',
    unknown: 'rg -n "$pattern" src',
    protected: 'rg -n --json needle src',
  },
  'git grep -n': {
    tool: 'pwsh',
    filter: 'search-paths-v1',
    templateId: 'git:grep',
    kind: 'search',
    success: 'git grep -n -F needle -- src',
    sparse: "git grep -n -F needle -- 'src/*.ts'",
    failure: 'git grep -n -F needle -- missing-dir',
    unknown: 'git grep -n -F "$pattern" -- src',
    protected: 'git grep -n --null -F needle -- src',
  },
  'grep -nH': {
    tool: 'bash',
    filter: 'search-paths-v1',
    templateId: 'grep:search',
    kind: 'search',
    success: 'grep -rnH -F needle src',
    sparse: 'grep -rnH -F needle src/one.ts',
    failure: 'grep -rnH -F needle missing-dir',
    unknown: 'grep -rnH -F "$pattern" src',
    protected: 'grep -nH -c needle src',
  },
  'Select-String': {
    tool: 'pwsh',
    filter: 'search-paths-v1',
    templateId: 'pwsh:select-string',
    kind: 'select-string',
    success: "Select-String -Path 'src/*.ts' -Pattern 'needle' | Out-String",
    sparse: "Select-String -Path 'src/one.ts' -Pattern 'needle' | Out-String",
    failure: "Select-String -Path 'missing/*.ts' -Pattern 'needle' | Out-String",
    unknown: "Select-String -Path $files -Pattern 'needle' | Out-String",
    protected: "Select-String -Path 'src/*.ts' -Pattern 'needle' | Select-Object -ExpandProperty Line | Out-String",
  },
  'git ls-files': {
    tool: 'pwsh',
    filter: 'file-list-v1',
    templateId: 'git:ls-files',
    kind: 'files',
    success: 'git ls-files',
    sparse: "git ls-files -- 'src/one.ts'",
    failure: 'git -C missing-repo ls-files',
    unknown: 'git ls-files $paths',
    protected: 'git ls-files --stage',
  },
  'git ls-tree -r --name-only': {
    tool: 'pwsh',
    filter: 'file-list-v1',
    templateId: 'git:ls-tree',
    kind: 'files',
    success: 'git ls-tree -r --name-only HEAD',
    sparse: 'git ls-tree -r --name-only HEAD -- src/one.ts',
    failure: 'git -C missing-repo ls-tree -r --name-only HEAD',
    unknown: 'git ls-tree -r --name-only $ref',
    protected: 'git ls-tree -r HEAD',
  },
  'rg --files': {
    tool: 'pwsh',
    filter: 'file-list-v1',
    templateId: 'rg:files',
    kind: 'files',
    success: 'rg --files src',
    sparse: "rg --files -g '*.ts' src/one",
    failure: 'rg --files missing-dir',
    unknown: 'rg --files @paths',
    protected: 'rg --files -0',
  },
}

test('seven verified navigation operations each carry success, sparse, failure, unknown, and protected samples', () => {
  const verified = ['search-paths-v1', 'file-list-v1']
    .flatMap((filter) => getFilterSpec(filter).verification.operations)
  assert.deepEqual(Object.keys(NAVIGATION_SAMPLE_MATRIX).sort(), verified.sort())

  for (const [operation, sample] of Object.entries(NAVIGATION_SAMPLE_MATRIX)) {
    for (const category of NAVIGATION_SAMPLE_CATEGORIES) {
      assert.equal(typeof sample[category], 'string', `${operation} is missing a ${category} sample`)
      const result = matchCommandTemplate(sample.tool, sample[category], SUPPORTED_FILTERS)
      if (category === 'unknown' || category === 'protected') {
        assert.equal(result.matched, false, `${operation} ${category} sample must stay raw: ${sample[category]}`)
        continue
      }
      assert.equal(result.matched, true, `${operation} ${category} sample must route: ${sample[category]}`)
      assert.equal(result.filter, sample.filter, `${operation} ${category}`)
      assert.equal(result.templateId, sample.templateId, `${operation} ${category}`)
    }
  }

  const searchPath = 'src/含 空格/module.ts'
  const searchNormal = Array.from({ length: 24 }, (_, line) =>
    `${searchPath}:${line + 1}:export const value_${line} = ${line}\n`).join('')
  const searchSparse = `${searchPath}:1:export const value_0 = 0\n`
  const selectNormal = Array.from({ length: 24 }, (_, line) =>
    `${line % 2 === 0 ? '> ' : '  '}${searchPath}:${line + 1}:export const value_${line} = ${line}\n`).join('')
  const filesNormal = Array.from({ length: 24 }, (_, line) =>
    `lib/feature/模块-${String(line).padStart(2, '0')}.ts\n`).join('')
  const filesSparse = 'lib/feature/模块-00.ts\n'
  const payloads = {
    search: { filter: 'search-paths-v1', normal: searchNormal, sparse: searchSparse },
    'select-string': { filter: 'search-paths-v1', variant: 'select-string', normal: selectNormal, sparse: searchSparse },
    files: { filter: 'file-list-v1', normal: filesNormal, sparse: filesSparse },
  }

  const wasm = createWasmCompactor()
  try {
    for (const payload of Object.values(payloads)) {
      const transform = (stdout, exitCode = 0, stderr = '') => wasm.transform({
        filter: payload.filter,
        tool: 'pwsh',
        stdout,
        stderr,
        exitCode,
        ...(payload.variant ? { variant: payload.variant } : {}),
      })
      const success = transform(payload.normal)
      assert.equal(success.decision, 'replace', `${payload.filter} success sample must transform`)
      assert.equal(success.facts?.lossless, true)
      assert.deepEqual(success.losses ?? [], [])
      assert.ok(Buffer.byteLength(success.streams.stdout) < Buffer.byteLength(payload.normal))

      const sparse = transform(payload.sparse)
      assert.equal(sparse.decision, 'keep')
      assert.deepEqual(sparse.diagnostics, ['insufficient-path-gain'])

      const failure = transform(payload.normal, 1, 'fatal: native failure')
      assert.equal(failure.decision, 'keep')
      assert.deepEqual(failure.diagnostics, ['non-clean-output'])
    }
  } finally {
    wasm.dispose()
  }
})
