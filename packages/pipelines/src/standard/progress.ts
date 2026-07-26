export class StandardProgress {
  #completed = 0;

  constructor(readonly total: number) {
    if (!Number.isSafeInteger(total) || total <= 0) throw new TypeError("Invalid work total");
  }

  complete(): number {
    this.#completed = Math.min(this.total, this.#completed + 1);
    return this.#completed / this.total;
  }
}
