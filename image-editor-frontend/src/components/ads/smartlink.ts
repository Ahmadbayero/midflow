const SMARTLINK_URL = 'https://globalimmaturelunatic.com/s9t6d6phbm?key=0f861f1319f132436075e923d7c7b269'

export function openSmartlink(): void {

  try {
    const w = window.open(SMARTLINK_URL, '_blank', 'noopener,noreferrer')
    if (!w) {
      const link = document.createElement('a')
      link.href = SMARTLINK_URL
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
    }
  } catch {}
}

export function withSmartlink<T extends (...args: any[]) => any>(fn: T): T {
  return ((...args: Parameters<T>) => {
    openSmartlink()
    return fn(...args)
  }) as T
}
