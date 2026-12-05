const colors = [
  '#000000', '#0000AA', '#00AA00', '#00AAAA', '#AA0000', '#AA00AA', '#FFAA00', '#AAAAAA',
  '#555555', '#5555FF', '#55FF55', '#55FFFF', '#FF5555', '#FF55FF', '#FFFF55', '#FFFFFF',
]
const colorCodes = '0123456789abcdef'
type Format = { color?: string; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; obfuscated?: boolean }
type TextRun = Format & { text: string }

export function parseMcText(value: string): TextRun[] {
  const runs: TextRun[] = []
  let format: Format = {}
  let text = ''
  const flush = () => {
    if (text) runs.push({ text, ...format })
    text = ''
  }
  for (let i = 0; i < value.length; i++) {
    const code = value[i] === '§' ? value[i + 1]?.toLowerCase() : undefined
    if (!code || !`${colorCodes}klonmr`.includes(code)) {
      text += value[i]
      continue
    }
    flush()
    i++
    const color = colorCodes.indexOf(code)
    if (color >= 0) format = { color: colors[color] }
    else if (code === 'r') format = {}
    else if (code === 'l') format.bold = true
    else if (code === 'o') format.italic = true
    else if (code === 'n') format.underline = true
    else if (code === 'm') format.strike = true
    else if (code === 'k') format.obfuscated = true
  }
  flush()
  return runs
}

export function McText({ text }: { text: string }) {
  if (!text.includes('§')) return <>{text}</>
  return <>{parseMcText(text).map((run, index) => {
    const decoration = [run.underline && 'underline', run.strike && 'line-through'].filter(Boolean).join(' ')
    return (
      <span key={index} className={run.obfuscated ? 'mc-obfuscated' : undefined} style={{
        color: run.color, fontWeight: run.bold ? 'bold' : undefined, fontStyle: run.italic ? 'italic' : undefined,
        textDecoration: decoration || undefined,
      }}>{run.text}</span>
    )
  })}</>
}
