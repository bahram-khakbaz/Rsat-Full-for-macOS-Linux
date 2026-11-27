const promptPattern = /^([\w][\w.-]*(?:\([\w./:-]+\))*[>#])(?=$|\s|[^%<>=])/
const errorPattern = /^(?:%\s*(?:Error\b|Invalid input\b|Incomplete command\b|Ambiguous command\b|Unrecognized command\b|Unknown command\b|Access denied\b|Authorization failed\b)|(?:Error|Failed|Fatal)\s*:)/i
const warningPattern = /^(?:%\s*(?:Warning|Caution)\b|(?:Warning|Caution)\s*:)/i
const syslogPattern = /(?:^|\s)%[A-Z0-9_]+-([0-7])-[A-Z0-9_]+:/

export function terminalColorRanges(text, columns, theme) {
  const prompt = text.match(promptPattern)
  if (prompt && !text.startsWith(prompt[1] + '>')) {
    return [
      {start: 0, end: prompt[1].length, color: theme.cyan},
      {start: prompt[1].length, end: columns, color: theme.blue},
    ]
  }
  const message = text.trimStart()
  const level = message.match(syslogPattern)?.[1]
  const color = errorPattern.test(message) || (level !== undefined && Number(level) <= 3)
    ? theme.red : warningPattern.test(message) || level === '4' ? theme.yellow : null
  return color ? [{start: text.length - message.length, end: columns, color}] : []
}

function coloredCells(line, columns, theme) {
  const text = line.translateToString(true, 0, columns)
  const ranges = terminalColorRanges(text, columns, theme)
  if (!ranges.length) return []
  const groups = []
  for (const {start, end, color} of ranges) {
    let offset = start
    while (offset < end) {
      const cell = line.getCell(offset)
      const width = Math.max(1, cell?.getWidth() ?? 1)
      const previous = groups.at(-1)
      if (cell?.getChars() && cell.isFgDefault() && !cell.isInverse()) {
        if (previous?.color === color && previous.x + previous.width === offset) previous.width += width
        else groups.push({x: offset, width, color})
      }
      offset += width
    }
  }
  return groups
}

export function decorateTerminal(term, theme) {
  const colored = new Set()
  let anchor

  const paint = (reflow = false) => {
    const buffer = term.buffer.active
    if (buffer.type !== 'normal') return
    const cursor = buffer.baseY + buffer.cursorY
    const first = reflow ? 0 : Math.max(0, Math.min(anchor?.line ?? cursor, buffer.baseY))
    const last = reflow ? buffer.length : Math.min(buffer.length, buffer.baseY + term.rows)
    const byLine = new Map(Array.from(colored, entry => [entry.marker.line, entry]))
    for (let row = first; row < last; row++) {
      const line = buffer.getLine(row)
      const groups = line && !line.isWrapped ? coloredCells(line, term.cols, theme) : []
      const signature = JSON.stringify(groups)
      const previous = byLine.get(row)
      if (!reflow && previous?.signature === signature) continue
      previous?.marker.dispose()
      if (!groups.length) continue
      const marker = term.registerMarker(row - cursor)
      if (!marker) continue
      const entry = {marker, signature}
      colored.add(entry)
      marker.onDispose(() => colored.delete(entry))
      for (const {x, width, color} of groups) {
        term.registerDecoration({marker, x, width, foregroundColor: color})
      }
    }
    anchor?.dispose()
    anchor = term.registerMarker()
  }

  const write = term.onWriteParsed(() => paint())
  const resize = term.onResize(() => paint(true))
  return {
    dispose() {
      write.dispose()
      resize.dispose()
      anchor?.dispose()
      for (const entry of colored) entry.marker.dispose()
    },
  }
}
