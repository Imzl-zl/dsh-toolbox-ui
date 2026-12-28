// Independent decoder for the navigation wire format. It intentionally shares
// no parser or constants with either plugin version.
export function decodeNavigationDisplay(text) {
  if (typeof text !== 'string') throw new TypeError('navigation display must be a string')
  const lines = text.split('\n')
  const output = []
  let prefix = null
  let prefixKind = null
  let kind = null
  let start = 0
  const header = lines[0]?.replace(/\r$/, '')
  if (header?.startsWith('[search:') || header?.startsWith('[paths:')) {
    kind = header.startsWith('[paths:') ? 'files' : 'search'
    start = 1
  }
  for (let index = start; index < lines.length; index += 1) {
    const rawLine = lines[index]
    const carriageReturn = rawLine.endsWith('\r') ? '\r' : ''
    const line = carriageReturn ? rawLine.slice(0, -1) : rawLine
    if (line.startsWith('@file ') || line.startsWith('@dir ')) {
      prefix = line.slice(line.indexOf(' ') + 1)
      prefixKind = line.startsWith('@dir ') ? 'dir' : 'file'
      kind ??= line.startsWith('@dir ') ? 'files' : 'search'
      continue
    }
    if (line === '@end') {
      prefix = null
      prefixKind = null
      continue
    }
    if (prefix === null) {
      output.push(rawLine)
      continue
    }
    const marker = kind === 'search' && (line.startsWith('> ') || line.startsWith('  '))
      ? line.slice(0, 2)
      : ''
    const body = line.slice(marker.length)
    const separator = kind === 'files' || prefixKind === 'dir' ? '' : ':'
    output.push(`${marker}${prefix}${separator}${body}${carriageReturn}`)
  }
  return output.join('\n')
}
