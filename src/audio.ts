// Soft sine chimes on a pentatonic scale, so overlapping events always sound consonant.
const SCALE = [261.63, 293.66, 329.63, 392, 440, 523.25, 587.33, 659.25, 783.99, 880]

export class Sound {
  muted = false
  private ctx: AudioContext | null = null
  private out: GainNode | null = null
  private last = new Map<string, number>()

  /** Call from a user gesture; browsers block audio before one. */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume()
      return
    }
    if (typeof AudioContext === 'undefined') return
    const ctx = new AudioContext()
    const out = ctx.createGain()
    out.gain.value = this.muted ? 0 : 0.5
    const soft = ctx.createBiquadFilter()
    soft.type = 'lowpass'
    soft.frequency.value = 2600
    const echo = ctx.createDelay(1)
    echo.delayTime.value = 0.23
    const feedback = ctx.createGain()
    feedback.gain.value = 0.26
    out.connect(soft)
    soft.connect(ctx.destination)
    soft.connect(echo)
    echo.connect(feedback)
    feedback.connect(echo)
    feedback.connect(ctx.destination)
    this.ctx = ctx
    this.out = out
  }

  setMuted(muted: boolean): void {
    this.muted = muted
    if (this.ctx && this.out) this.out.gain.setTargetAtTime(muted ? 0 : 0.5, this.ctx.currentTime, 0.03)
  }

  private note(freq: number, delay = 0, gain = 0.2, length = 0.6): void {
    if (!this.ctx || !this.out || this.muted) return
    const t = this.ctx.currentTime + delay
    const osc = this.ctx.createOscillator()
    const env = this.ctx.createGain()
    osc.frequency.value = freq
    env.gain.setValueAtTime(0, t)
    env.gain.linearRampToValueAtTime(gain, t + 0.012)
    env.gain.exponentialRampToValueAtTime(0.0001, t + length)
    osc.connect(env)
    env.connect(this.out)
    osc.start(t)
    osc.stop(t + length + 0.05)
  }

  private throttled(key: string, seconds: number): boolean {
    const now = this.ctx?.currentTime ?? 0
    if (now - (this.last.get(key) ?? -9) < seconds) return true
    this.last.set(key, now)
    return false
  }

  station(shape: number): void {
    this.note(SCALE[3 + shape], 0, 0.16, 1.1)
    this.note(SCALE[5 + shape], 0.11, 0.13, 1.3)
  }

  deliver(shape: number): void {
    if (!this.throttled('deliver', 0.09)) this.note(SCALE[5 + shape], 0, 0.07, 0.35)
  }

  transfer(): void {
    if (this.throttled('transfer', 0.16)) return
    this.note(SCALE[2], 0, 0.08, 0.4)
    this.note(SCALE[4], 0.07, 0.08, 0.5)
  }

  connect(step: number): void {
    this.note(SCALE[Math.min(step, SCALE.length - 1)], 0, 0.15, 0.35)
  }

  undo(): void {
    this.note(SCALE[1], 0, 0.12, 0.25)
  }

  denied(): void {
    if (!this.throttled('denied', 0.4)) this.note(146.8, 0, 0.18, 0.3)
  }

  warn(): void {
    if (this.throttled('warn', 2.4)) return
    this.note(196, 0, 0.12, 0.35)
    this.note(196, 0.22, 0.12, 0.35)
  }

  upgrade(): void {
    ;[0, 2, 3, 5].forEach((n, i) => this.note(SCALE[n], i * 0.09, 0.13, 0.9))
  }

  over(): void {
    ;[5, 3, 2, 0].forEach((n, i) => this.note(SCALE[n] / 2, i * 0.22, 0.2, 1.4))
  }
}
