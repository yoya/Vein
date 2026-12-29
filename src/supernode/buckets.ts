/** キーごとの使用量の上限。rate は 1 秒あたりの回復量、burst は一度に使える量。 */
export class Buckets {
  readonly #levels = new Map<string, { amount: number; at: number; fullAt: number }>();

  take(key: string, cost: number, rate: number, now: number, burst = rate): boolean {
    const level = this.#levels.get(key) ?? { amount: burst, at: now, fullAt: now };
    level.amount = Math.min(burst, level.amount + ((now - level.at) / 1000) * rate);
    level.at = now;
    const allowed = level.amount >= cost;
    if (allowed) level.amount -= cost;
    level.fullAt = now + ((burst - level.amount) / rate) * 1000;
    this.#levels.set(key, level);
    return allowed;
  }

  /** 満タンに戻ったものは、忘れても結果が変わらない。 */
  sweep(now: number): void {
    for (const [key, level] of this.#levels) {
      if (level.fullAt <= now) this.#levels.delete(key);
    }
  }
}
