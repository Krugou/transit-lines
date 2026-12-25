import type { EditResult, Game } from './game.ts'
import { dist, distToPolyline } from './geometry.ts'
import type { Pt } from './geometry.ts'
import type { Renderer } from './render.ts'

export type Draft = { line: number; pointer: Pt } & (
  | { kind: 'extend' }
  /** Bending the track between stops a and b. Armed once pulled clear of the track. */
  | { kind: 'insert'; a: number; b: number; armed: boolean }
)

interface Host {
  game(): Game
  active(): boolean
  selected(): number
  select(line: number): void
  edited(result: EditResult, stops: number): void
  refused(reason: 'noLines'): void
  tapping(on: boolean): void
}

/** Pointer editing: drag, or tap stations one after another. */
export class Input {
  draft: Draft | null = null
  private pointer = -1
  private start: Pt = { x: 0, y: 0 }
  private moved = false
  private changed = false
  /** Between taps, the draft follows the pointer without a button held. */
  private tapping = false
  private canvas: HTMLCanvasElement
  private view: Renderer
  private host: Host

  constructor(canvas: HTMLCanvasElement, view: Renderer, host: Host) {
    this.canvas = canvas
    this.view = view
    this.host = host
    canvas.addEventListener('pointerdown', (e) => this.down(e))
    canvas.addEventListener('pointermove', (e) => this.move(e))
    canvas.addEventListener('pointerup', (e) => this.up(e))
    canvas.addEventListener('pointercancel', (e) => {
      if (e.pointerId === this.pointer) this.finish()
    })
    canvas.addEventListener('contextmenu', (e) => e.preventDefault())
  }

  /** Hit radius in map units: generous on screen, but never wider than half the station gap. */
  private reach(px: number, min: number): number {
    return Math.min(40, Math.max(min, px / this.view.scale))
  }

  private stationAt(p: Pt): number {
    let best = -1
    let gap = this.reach(22, 22)
    for (const s of this.host.game().stations) {
      const d = dist(s, p)
      if (d < gap) {
        gap = d
        best = s.id
      }
    }
    return best
  }

  private down(e: PointerEvent): void {
    if (!this.host.active() || e.button !== 0 || this.pointer >= 0) return
    const game = this.host.game()
    const p = this.view.toMap(e.clientX, e.clientY)
    const station = this.stationAt(p)
    this.start = { x: e.clientX, y: e.clientY }

    if (this.tapping && this.draft) {
      const { stops } = game.lines[this.draft.line]
      this.draft.pointer = p
      if (station < 0 || station === stops[stops.length - 1]) this.finish()
      else this.visit(station)
      return
    }

    this.moved = false
    this.changed = false
    const cap = game.caps
      .map((c) => ({ c, d: dist(c, p) }))
      .filter(({ d }) => d < this.reach(20, 16))
      .sort((a, b) => a.d - b.d)[0]
    if (cap && (station < 0 || cap.d < dist(game.stations[station], p))) {
      game.orient(game.lines[cap.c.line], cap.c.end)
      this.draft = { kind: 'extend', line: cap.c.line, pointer: p }
    } else if (station >= 0) {
      const line = this.lineFrom(station)
      if (line < 0) return this.host.refused('noLines')
      this.draft = { kind: 'extend', line, pointer: p }
    } else {
      const edge = this.trackAt(p)
      if (!edge) return this.host.select(-1)
      this.draft = { kind: 'insert', ...edge, pointer: p, armed: false }
    }
    this.pointer = e.pointerId
    this.canvas.setPointerCapture(e.pointerId)
  }

  /** Which line a drag from a station draws: the selected one, a new one, or any ending here. */
  private lineFrom(station: number): number {
    const game = this.host.game()
    const ending = game.caps.filter((c) => c.station === station)
    const own = ending.find((c) => c.line === this.host.selected())
    if (!own) {
      const line = game.startLine(station)
      if (line) return line.id
    }
    const cap = own ?? ending[0]
    if (!cap) return -1
    game.orient(game.lines[cap.line], cap.end)
    return cap.line
  }

  private trackAt(p: Pt): { line: number; a: number; b: number } | null {
    const game = this.host.game()
    let gap = this.reach(15, 9)
    let best: { line: number; a: number; b: number } | null = null
    for (const line of game.lines) {
      for (const [a, b] of game.pairs(line.stops, line.loop)) {
        const o = game.offset(line.id, a, b)
        const d = distToPolyline({ x: p.x - o.x, y: p.y - o.y }, game.edge(a, b).path.pts)
        if (d < gap) {
          gap = d
          best = { line: line.id, a, b }
        }
      }
    }
    return best
  }

  private move(e: PointerEvent): void {
    if (!this.draft) {
      if (e.pointerType === 'mouse') this.hover(e)
      return
    }
    if (!this.tapping && e.pointerId !== this.pointer) return
    const from = this.draft.pointer
    const to = this.view.toMap(e.clientX, e.clientY)
    this.draft.pointer = to
    if (this.tapping) return
    if (Math.hypot(e.clientX - this.start.x, e.clientY - this.start.y) > 8) this.moved = true
    if (!this.moved) return
    // Sample along the move so that a quick flick doesn't jump over a station.
    const steps = Math.max(1, Math.ceil(dist(from, to) / 15))
    for (let i = 1; i <= steps && this.draft; i++) {
      const p = { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }
      this.arm(p)
      const station = this.stationAt(p)
      if (station >= 0) this.visit(station)
    }
  }

  private arm(p: Pt): void {
    const d = this.draft
    if (d?.kind !== 'insert' || d.armed) return
    d.armed = distToPolyline(p, this.host.game().edge(d.a, d.b).path.pts) > 24
  }

  private hover(e: PointerEvent): void {
    const p = this.view.toMap(e.clientX, e.clientY)
    const game = this.host.game()
    const grab =
      this.host.active() &&
      (this.stationAt(p) >= 0 || game.caps.some((c) => dist(c, p) < this.reach(20, 16)) || this.trackAt(p) !== null)
    this.canvas.style.cursor = grab ? 'pointer' : 'default'
  }

  private visit(station: number): void {
    const d = this.draft!
    const game = this.host.game()
    const line = game.lines[d.line]
    let result: EditResult
    if (d.kind === 'extend') result = game.extend(line, station)
    else if (station === d.a || station === d.b) {
      if (!d.armed) return
      const pairs = game.pairs(line.stops, line.loop)
      result = game.removeStop(line, station)
      if (result === 'removed') {
        // Keep hold of the track that now bridges the gap.
        const next = (from: number): number => pairs.flatMap(([a, b]) => (a === from ? [b] : b === from ? [a] : [])).find((s) => s !== d.a && s !== d.b) ?? -1
        const beyond = next(station)
        this.changed = true
        this.host.edited(result, line.stops.length)
        if (beyond < 0) return this.finish()
        if (station === d.a) d.a = beyond
        else d.b = beyond
        d.armed = false
        return
      }
    } else {
      result = game.insert(line, d.a, d.b, station)
      if (result === 'ok') {
        d.a = station
        d.armed = false
      }
    }
    if (result === 'none') return
    if (result !== 'noTunnels') this.changed = true
    this.host.edited(result, line.stops.length)
  }

  private up(e: PointerEvent): void {
    if (e.pointerId !== this.pointer) return
    this.pointer = -1
    if (this.draft && !this.moved && !this.changed) {
      if (this.draft.kind === 'extend') {
        this.tapping = true
        this.host.tapping(true)
        return
      }
      const { line } = this.draft
      this.draft = null
      this.host.select(line)
      return
    }
    this.finish()
  }

  finish(): void {
    const { draft } = this
    this.draft = null
    this.pointer = -1
    if (this.tapping) this.host.tapping(false)
    this.tapping = false
    if (draft) this.host.game().finishEdit(this.host.game().lines[draft.line])
  }
}
