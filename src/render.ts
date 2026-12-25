import { STATION_CAPACITY, TRAIN_CAPACITY } from './game.ts'
import type { Game, Shape, Station, Train } from './game.ts'
import { pointAt, route } from './geometry.ts'
import type { Path, Pt } from './geometry.ts'
import type { Draft } from './input.ts'

export const LINE_COLORS = ['#e0685c', '#e3b34f', '#52b09d', '#6595da', '#a884cf', '#9dbb5c', '#dd93b4']

const LAND = '#171b1e'
const CONTOURS = ['#20272b', '#1d2327']
const WATER = '#1d2b33'
const WATER_LINE = '#263842'
const INK = '#ece7db'
const ALERT = '#f0795f'
const TRACK = 6.5
const STATION_R = 13

interface Ripple extends Pt {
  color: string
  age: number
  size: number
}

export interface Insets {
  top: number
  right: number
  bottom: number
  left: number
}

function trace(ctx: CanvasRenderingContext2D, shape: Shape, x: number, y: number, r: number): void {
  ctx.beginPath()
  if (shape === 0) ctx.arc(x, y, r, 0, Math.PI * 2)
  else if (shape === 1) {
    ctx.moveTo(x, y - r * 1.2)
    ctx.lineTo(x + r * 1.14, y + r * 0.78)
    ctx.lineTo(x - r * 1.14, y + r * 0.78)
  } else if (shape === 2) ctx.rect(x - r * 0.9, y - r * 0.9, r * 1.8, r * 1.8)
  else {
    ctx.moveTo(x, y - r * 1.28)
    ctx.lineTo(x + r * 1.1, y)
    ctx.lineTo(x, y + r * 1.28)
    ctx.lineTo(x - r * 1.1, y)
  }
  ctx.closePath()
}

export class Renderer {
  scale = 1
  private center: Pt = { x: 0, y: 0 }
  private origin: Pt = { x: 0, y: 0 }
  private size = { w: 0, h: 0 }
  private ripples: Ripple[] = []
  private clock = 0
  private ctx: CanvasRenderingContext2D
  private canvas: HTMLCanvasElement
  private still = matchMedia('(prefers-reduced-motion: reduce)')

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d', { alpha: false })!
  }

  /** Fit the part of the map in use between the HUD bars. */
  layout(game: Game, insets: Insets, blend = 1): void {
    const w = innerWidth
    const h = innerHeight
    const dpr = Math.min(devicePixelRatio || 1, 2.5)
    const pw = Math.round(w * dpr)
    const ph = Math.round(h * dpr)
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw
      this.canvas.height = ph
      blend = 1
    }
    this.size = { w, h }
    const aw = Math.max(80, w - insets.left - insets.right)
    const ah = Math.max(80, h - insets.top - insets.bottom)
    const target = Math.min(aw / (game.w * game.reach), ah / (game.h * game.reach))
    this.scale += (target - this.scale) * blend
    this.center = { x: game.w / 2, y: game.h / 2 }
    this.origin = { x: insets.left + aw / 2, y: insets.top + ah / 2 }
  }

  toMap(x: number, y: number): Pt {
    return {
      x: (x - this.origin.x) / this.scale + this.center.x,
      y: (y - this.origin.y) / this.scale + this.center.y,
    }
  }

  ripple(p: Pt, color = INK, size = 34): void {
    if (!this.still.matches) this.ripples.push({ x: p.x, y: p.y, color, size, age: 0 })
  }

  draw(game: Game, draft: Draft | null, selected: number, dt: number): void {
    const { ctx } = this
    this.clock += dt
    const k = this.canvas.width / this.size.w
    ctx.setTransform(k, 0, 0, k, 0, 0)
    ctx.fillStyle = LAND
    ctx.fillRect(0, 0, this.size.w, this.size.h)
    ctx.translate(this.origin.x, this.origin.y)
    ctx.scale(this.scale, this.scale)
    ctx.translate(-this.center.x, -this.center.y)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'

    this.drawRiver(game)
    this.drawLines(game, selected)
    if (draft) this.drawDraft(game, draft)
    this.drawRipples(dt)
    for (const s of game.stations) this.drawStation(game, s, draft)
    for (const t of game.trains) this.drawTrain(t)
    for (const s of game.stations) this.drawWaiting(game, s)
  }

  private drawRiver(game: Game): void {
    const { ctx } = this
    const { pts, half } = game.river
    const path = new Path2D()
    pts.forEach((p, i) => (i ? path.lineTo(p.x, p.y) : path.moveTo(p.x, p.y)))
    const band = (width: number, color: string): void => {
      ctx.lineWidth = width
      ctx.strokeStyle = color
      ctx.stroke(path)
    }
    // Nested strokes read as contour lines on the banks and depth lines in the water.
    for (const [i, reach] of [108, 72, 36].entries()) {
      band((half + reach) * 2, i % 2 ? CONTOURS[1] : CONTOURS[0])
      band((half + reach) * 2 - 3, LAND)
    }
    band(half * 2, WATER)
    band(half * 1.2, WATER_LINE)
    band(half * 1.2 - 2.4, WATER)
    band(half * 0.45, WATER_LINE)
    band(half * 0.45 - 2.4, WATER)
  }

  private trackPath(path: Path, o: Pt): Path2D {
    const p = new Path2D()
    path.pts.forEach((q, i) => (i ? p.lineTo(q.x + o.x, q.y + o.y) : p.moveTo(q.x + o.x, q.y + o.y)))
    return p
  }

  private drawLines(game: Game, selected: number): void {
    const { ctx } = this
    // Track that was edited away stays faintly visible while a train finishes its leg.
    for (const t of game.trains) {
      if (t.at >= 0 || game.hasEdge(game.lines[t.line], t.from, t.to)) continue
      ctx.globalAlpha = 0.3
      ctx.lineWidth = TRACK
      ctx.strokeStyle = LINE_COLORS[t.line]
      ctx.stroke(this.trackPath(game.edge(t.from, t.to).path, { x: 0, y: 0 }))
      ctx.globalAlpha = 1
    }
    for (const line of game.lines) {
      const color = LINE_COLORS[line.id]
      for (const [a, b] of game.pairs(line.stops, line.loop)) {
        const { path, water } = game.edge(a, b)
        const o = game.offset(line.id, a, b)
        const track = this.trackPath(path, o)
        if (line.id === selected) {
          ctx.globalAlpha = 0.28
          ctx.lineWidth = TRACK + 9
          ctx.strokeStyle = color
          ctx.stroke(track)
          ctx.globalAlpha = 1
        }
        ctx.lineWidth = TRACK
        ctx.strokeStyle = color
        ctx.stroke(track)
        if (water) {
          // Tunnels are hollow: two rails with dashes between.
          const under = new Path2D()
          for (let d = water[0]; d <= water[1]; d += 4) {
            const p = pointAt(path, d)
            if (d === water[0]) under.moveTo(p.x + o.x, p.y + o.y)
            else under.lineTo(p.x + o.x, p.y + o.y)
          }
          ctx.lineCap = 'butt'
          ctx.lineWidth = TRACK - 2.8
          ctx.strokeStyle = WATER
          ctx.setLineDash([7, 4])
          ctx.stroke(under)
          ctx.setLineDash([])
          ctx.lineCap = 'round'
        }
      }
    }
    for (const cap of game.caps) {
      const s = game.stations[cap.station]
      const nx = -Math.sin(cap.angle) * 8
      const ny = Math.cos(cap.angle) * 8
      ctx.lineWidth = TRACK
      ctx.strokeStyle = LINE_COLORS[cap.line]
      ctx.beginPath()
      ctx.moveTo(s.x, s.y)
      ctx.lineTo(cap.x, cap.y)
      ctx.moveTo(cap.x - nx, cap.y - ny)
      ctx.lineTo(cap.x + nx, cap.y + ny)
      ctx.stroke()
    }
  }

  private drawDraft(game: Game, draft: Draft): void {
    const { ctx } = this
    const line = game.lines[draft.line]
    if (line.loop && draft.kind === 'extend') return
    const anchors =
      draft.kind === 'extend' ? [game.stations[line.stops[line.stops.length - 1]]] : [game.stations[draft.a], game.stations[draft.b]]
    ctx.globalAlpha = 0.6
    ctx.lineWidth = TRACK
    ctx.strokeStyle = LINE_COLORS[draft.line]
    for (const a of anchors) if (a) ctx.stroke(this.trackPath(route(a, draft.pointer), { x: 0, y: 0 }))
    ctx.globalAlpha = 1
  }

  private drawRipples(dt: number): void {
    const { ctx } = this
    this.ripples = this.ripples.filter((r) => (r.age += dt) < 1)
    for (const r of this.ripples) {
      ctx.globalAlpha = (1 - r.age) * 0.6
      ctx.strokeStyle = r.color
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(r.x, r.y, STATION_R + r.size * (1 - (1 - r.age) ** 3), 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  }

  private drawStation(game: Game, s: Station, draft: Draft | null): void {
    const { ctx } = this
    const age = this.still.matches ? 1 : Math.min(1, (game.time - s.born) / 0.5 + (s.id < 3 ? 1 : 0))
    const r = STATION_R * (1 - (1 - age) ** 3)
    if (r < 0.5) return
    if (s.overflow > 0) {
      ctx.lineWidth = 5
      ctx.strokeStyle = '#39302e'
      ctx.beginPath()
      ctx.arc(s.x, s.y, 25, 0, Math.PI * 2)
      ctx.stroke()
      ctx.strokeStyle = ALERT
      ctx.beginPath()
      ctx.arc(s.x, s.y, 25, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * s.overflow)
      ctx.stroke()
    }
    if (draft && game.lines[draft.line].stops.includes(s.id)) {
      ctx.fillStyle = LINE_COLORS[draft.line]
      ctx.globalAlpha = 0.25
      ctx.beginPath()
      ctx.arc(s.x, s.y, 23, 0, Math.PI * 2)
      ctx.fill()
      ctx.globalAlpha = 1
    }
    trace(ctx, s.shape, s.x, s.y, r)
    ctx.fillStyle = LAND
    ctx.strokeStyle = INK
    ctx.lineWidth = 4.5
    ctx.fill()
    ctx.stroke()
  }

  private drawWaiting(game: Game, s: Station): void {
    const { ctx } = this
    const side = game.passengerSide(s)
    const shown = Math.min(s.waiting.length, 18)
    const rows = Math.ceil(shown / 3)
    const crowded = s.waiting.length > STATION_CAPACITY
    const pulse = crowded && !this.still.matches ? 0.75 + Math.sin(this.clock * 5) * 0.25 : 1
    for (let i = 0; i < shown; i++) {
      const x = s.x + side * (STATION_R + 14 + (i % 3) * 12)
      const y = s.y + (Math.floor(i / 3) - (rows - 1) / 2) * 12
      trace(ctx, s.waiting[i], x, y, 4.4)
      ctx.lineWidth = 3
      ctx.strokeStyle = LAND
      ctx.stroke()
      ctx.globalAlpha = i >= STATION_CAPACITY ? pulse : 1
      ctx.fillStyle = i >= STATION_CAPACITY ? ALERT : INK
      ctx.fill()
      ctx.globalAlpha = 1
    }
  }

  private drawTrain(t: Train): void {
    const { ctx } = this
    ctx.save()
    ctx.translate(t.x, t.y)
    ctx.rotate(t.angle)
    ctx.beginPath()
    ctx.roundRect(-18, -9.5, 36, 19, 4.5)
    ctx.fillStyle = LINE_COLORS[t.line]
    ctx.strokeStyle = LAND
    ctx.lineWidth = 2.5
    ctx.stroke()
    ctx.fill()
    ctx.fillStyle = LAND
    for (let i = 0; i < TRAIN_CAPACITY; i++) {
      const x = -11 + (i % 3) * 11
      const y = i < 3 ? -4.3 : 4.3
      if (i < t.riders.length) {
        trace(ctx, t.riders[i], x, y, 3.5)
        ctx.fill()
      }
    }
    ctx.restore()
  }
}
