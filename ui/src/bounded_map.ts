export class BoundedMap<Key, Value> extends Map<Key, Value> {
  private readonly maxEntries: number;

  constructor(maxEntries: number) {
    super();
    this.maxEntries = maxEntries;
  }

  override set(key: Key, value: Value): this {
    this.delete(key);
    super.set(key, value);
    const oldest = this.keys().next();
    if (this.size > this.maxEntries && !oldest.done) this.delete(oldest.value);
    return this;
  }
}
