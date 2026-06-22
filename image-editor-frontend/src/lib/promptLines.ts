export type PromptLineEntry = {
  rawIndex: number
  text: string
  rawValue: string
}

export function getPromptLineEntries(rawPrompt: unknown, softPromptNewline?: string): PromptLineEntry[] {
  const rawValue = typeof rawPrompt === 'string' ? rawPrompt : ''
  const lines = rawValue ? rawValue.split(/\r?\n/) : []

  return lines
    .map((line, rawIndex) => {
      const rawLine = softPromptNewline ? line.split(softPromptNewline).join('\n') : line
      return {
        rawIndex,
        text: rawLine.trim(),
        rawValue: rawLine,
      }
    })
    .filter((entry) => entry.text.length > 0)
}

export function getEffectivePromptLineEntries(
  rawPrompt: unknown,
  excludedPromptLineIndexes?: Set<number>,
  softPromptNewline?: string,
): PromptLineEntry[] {
  const entries = getPromptLineEntries(rawPrompt, softPromptNewline)
  if (!excludedPromptLineIndexes || excludedPromptLineIndexes.size === 0) {
    return entries
  }
  return entries.filter((entry) => !excludedPromptLineIndexes.has(entry.rawIndex))
}
