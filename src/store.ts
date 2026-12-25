export interface Best {
  passengers: number
  days: number
}

const PREFIX = 'transit-lines:'

// Storage can be blocked (private mode, embedded pages); the game still has to run.
export function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(PREFIX + key)
    return raw === null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}

export function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value))
  } catch {
    // Not persisted; nothing else depends on it.
  }
}
