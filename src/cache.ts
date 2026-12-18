export class TtlCache<T> {
  private readonly entries = new Map<string, { expiresAt: number; value: T }>();

  constructor(private readonly ttlMs: number) {}

  get(key: string, now: number): T | null {
    const found = this.entries.get(key);
    if (!found) return null;
    if (found.expiresAt <= now) {
      this.entries.delete(key);
      return null;
    }
    return found.value;
  }

  set(key: string, value: T, now: number): void {
    this.entries.set(key, { expiresAt: now + this.ttlMs, value });
  }
}
