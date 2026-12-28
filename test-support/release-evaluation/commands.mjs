function toPosix(path) {
  return path.replaceAll('\\', '/')
}

function quotePosix(value) {
  return `'${String(value).replaceAll("'", "'\"'\"'")}'`
}

function quotePwsh(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

export function commandFor(task) {
  if (task.operation === 'git:log') return 'git log --no-color --no-decorate -n 12'
  if (task.platform === 'win32') {
    const path = quotePwsh(toPosix(task.path))
    if (task.operation === 'rg:search') {
      return `rg -n --no-heading --color never --sort path -F ${quotePwsh(task.pattern)} ${path}`
    }
    if (task.operation === 'git:grep') {
      return `git grep -n -F ${quotePwsh(task.pattern)} -- ${path}`
    }
    if (task.operation === 'pwsh:select-string') {
      const native = task.path.replaceAll('/', '\\')
      return `Select-String -Path ${quotePwsh(`${native}\\*`)} -Pattern ${quotePwsh(task.pattern)} -SimpleMatch | Out-String`
    }
    if (task.operation === 'git:ls-files') return `git ls-files -- ${path}`
    if (task.operation === 'git:ls-tree') return `git ls-tree -r --name-only HEAD ${path}`
    if (task.operation === 'rg:files') return `rg --files --sort path ${path}`
  } else {
    const path = quotePosix(task.path)
    if (task.operation === 'rg:search') {
      return `rg -n --no-heading --color never --sort path -F ${quotePosix(task.pattern)} ${path}`
    }
    if (task.operation === 'git:grep') {
      return `git grep -n -F ${quotePosix(task.pattern)} -- ${path}`
    }
    if (task.operation === 'grep:search') {
      return `grep -nH -F ${quotePosix(task.pattern)} -r ${path}`
    }
    if (task.operation === 'git:ls-files') return `git ls-files -- ${path}`
    if (task.operation === 'git:ls-tree') return `git ls-tree -r --name-only HEAD ${path}`
    if (task.operation === 'rg:files') return `rg --files --sort path ${path}`
  }
  throw new Error(`no command builder for ${task.platform}/${task.operation}`)
}
