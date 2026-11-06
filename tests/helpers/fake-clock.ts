export const FIXED_TIME = '2026-10-01T00:00:00.000Z'
const maxDateMilliseconds = 8_640_000_000_000_000

function checkTime(value: number): void {
  if (!Number.isSafeInteger(value) || Math.abs(value) > maxDateMilliseconds) {
    throw new RangeError(
      'The fake clock requires a representable integer timestamp.',
    )
  }
}

export class FakeClock {
  #time: number

  constructor(initialTime: string | number = FIXED_TIME) {
    this.#time =
      typeof initialTime === 'string' ? Date.parse(initialTime) : initialTime
    checkTime(this.#time)
  }

  now(): number {
    return this.#time
  }

  advance(milliseconds: number): void {
    if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) {
      throw new RangeError('Clock advancement must be a non-negative integer.')
    }
    const next = this.#time + milliseconds
    checkTime(next)
    this.#time = next
  }
}
