/** Bytes that are written one after the other, for as many as there are. */
export class Bytes {
  private data = new Uint8Array(1 << 16);
  length = 0;

  private room(more: number): void {
    if (this.length + more <= this.data.length) return;
    const larger = new Uint8Array(Math.max(this.data.length * 2, this.length + more));
    larger.set(this.data.subarray(0, this.length));
    this.data = larger;
  }

  u8(value: number): void {
    this.room(1);
    this.data[this.length++] = value;
  }

  /** Sixteen bits, the lower ones first. */
  u16(value: number): void {
    this.u8(value & 255);
    this.u8((value >> 8) & 255);
  }

  text(value: string): void {
    for (let i = 0; i < value.length; i++) this.u8(value.charCodeAt(i));
  }

  bytes(values: Uint8Array): void {
    this.room(values.length);
    this.data.set(values, this.length);
    this.length += values.length;
  }

  /** All of it, in memory of its own. */
  all(): Uint8Array<ArrayBuffer> {
    return this.data.slice(0, this.length);
  }
}
