import assert from 'node:assert/strict'
import test from 'node:test'
import { matchCommandTemplate } from '../lib/compactor/matcher.js'
import { SUPPORTED_FILTERS } from '../lib/compactor/registry.js'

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
})
