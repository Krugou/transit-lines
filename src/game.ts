import { dist, distToPolyline, makeRiver, pointAt, route, waterSpan } from './geometry.ts'
import type { Path, Pt, River } from './geometry.ts'

/** 0 circle, 1 triangle, 2 square, 3 diamond. */
export type Shape = 0 | 1 | 2 | 3
export type Upgrade = 'train' | 'line' | 'tunnel'

// Balance. All times are in seconds, distances in map units.
export const DAY = 16
export const WEEK = DAY * 7
export const STATION_CAPACITY = 6
export const TRAIN_CAPACITY = 6
export const MAX_LINES = 7
export const MAX_TRAINS_PER_LINE = 4
const OVERFLOW_TIME = 40
const OVERFLOW_RECOVERY = 18
const TRAIN_SPEED = 95
const EXPRESS = 1.6
const ACCEL = 130
const EXCHANGE_TIME = 0.13
const MIN_DWELL = 0.35
const SPACING = 86
/** Changing trains costs a passenger as much as this many extra stops. */
const TRANSFER = 2

export interface Station extends Pt {
  id: number
  shape: Shape
  waiting: Shape[]
  /** 0 to 1; the game ends at 1. */
  overflow: number
  nextPassenger: number
  born: number
}

export interface Line {
  id: number
  /** Station ids in order. Empty when the line is not built. */
  stops: number[]
  loop: boolean
}

export interface Edge {
  /** Runs from the lower station id to the higher one. */
  path: Path
  /** Stretch of the path that is under water. */
  water: [number, number] | null
}

export interface Train {
  id: number
  line: number
  dir: 1 | -1
  /** Current leg. Kept until arrival even if the line is edited meanwhile. */
  from: number
  to: number
  d: number
  /** Station id while standing at a platform, otherwise -1. */
  at: number
  timer: number
  riders: Shape[]
  x: number
  y: number
  angle: number
  offset: Pt
}

export interface Cap extends Pt {
  line: number
  end: 'first' | 'last'
  station: number
  angle: number
}

export type GameEvent =
  | { type: 'station'; station: Station }
  | { type: 'deliver'; station: Station; shape: Shape }
  | { type: 'transfer'; station: Station }
  | { type: 'crowded'; station: Station }
  | { type: 'week' }
  | { type: 'over'; station: Station }

export type EditResult = 'ok' | 'removed' | 'none' | 'noTunnels'

/** Small seeded generator (mulberry32), so tests are repeatable. */
export function seeded(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const key = (a: number, b: number): string => (a < b ? `${a}-${b}` : `${b}-${a}`)

export class Game {
  readonly w: number
  readonly h: number
  readonly river: River
  readonly maxStations: number
  stations: Station[] = []
  lines: Line[] = Array.from({ length: MAX_LINES }, (_, id) => ({ id, stops: [], loop: false }))
  trains: Train[] = []
  caps: Cap[] = []
  events: GameEvent[] = []
  phase: 'play' | 'upgrade' | 'over' = 'play'
  time = 0
  delivered = 0
  lineSlots = 3
  trainTotal = 3
  tunnelTotal = 3

  private rnd: () => number
  private edges = new Map<string, Edge>()
  private offsets = new Map<string, Pt>()
  /** Travel cost to the nearest station of a shape: cost[shape][station]. */
  private cost: number[][] = []
  private nextStation = 12
  private nextTrainId = 0

  constructor(w: number, h: number, rnd: () => number = Math.random) {
    this.w = w
    this.h = h
    this.rnd = rnd
    this.river = makeRiver(w, h, rnd)
    this.maxStations = Math.max(18, Math.min(28, Math.floor((w * h) / 32000)))
    for (const shape of [0, 1, 2] as Shape[]) this.spawnStation(shape)
    this.stations.forEach((s, i) => (s.nextPassenger = 3 + i * 2))
  }

  // --- Readouts -----------------------------------------------------------

  get day(): number {
    return Math.floor(this.time / DAY)
  }

  get week(): number {
    return Math.floor(this.time / WEEK) + 1
  }

  /** Share of the map in use. It widens as stations open and the camera follows it. */
  get reach(): number {
    return Math.min(1, 0.56 + this.stations.length * 0.024)
  }

  get freeTrains(): number {
    return this.trainTotal - this.trains.length
  }

  get freeTunnels(): number {
    return this.tunnelTotal - this.lines.reduce((sum, l) => sum + this.tunnelsFor(l.stops, l.loop), 0)
  }

  get upgrades(): Upgrade[] {
    return this.lineSlots < MAX_LINES ? ['train', 'line', 'tunnel'] : ['train', 'tunnel']
  }

  trainsOn(line: number): Train[] {
    return this.trains.filter((t) => t.line === line)
  }

  freeLine(): Line | undefined {
    return this.lines.slice(0, this.lineSlots).find((l) => l.stops.length === 0)
  }

  /** Consecutive station pairs along a line, including the closing one of a loop. */
  pairs(stops: number[], loop: boolean): [number, number][] {
    const out: [number, number][] = []
    for (let i = 1; i < stops.length; i++) out.push([stops[i - 1], stops[i]])
    if (loop) out.push([stops[stops.length - 1], stops[0]])
    return out
  }

  edge(a: number, b: number): Edge {
    const k = key(a, b)
    let edge = this.edges.get(k)
    if (!edge) {
      const p = this.stations[Math.min(a, b)]
      const q = this.stations[Math.max(a, b)]
      // Of the two possible bends, take the one that passes fewer other stations.
      const clashes = (path: Path): number =>
        this.stations.filter((s) => s !== p && s !== q && distToPolyline(s, path.pts) < 22).length
      const one = route(p, q)
      const two = route(p, q, true)
      const path = clashes(two) < clashes(one) ? two : one
      edge = { path, water: waterSpan(path, this.river) }
      this.edges.set(k, edge)
    }
    return edge
  }

  /** Sideways shift that keeps lines sharing a track side by side. */
  offset(line: number, a: number, b: number): Pt {
    return this.offsets.get(`${line}:${key(a, b)}`) ?? { x: 0, y: 0 }
  }

  hasEdge(line: Line, a: number, b: number): boolean {
    return this.offsets.has(`${line.id}:${key(a, b)}`)
  }

  // --- Editing ------------------------------------------------------------

  startLine(station: number): Line | null {
    const line = this.freeLine()
    if (!line) return null
    line.stops = [station]
    line.loop = false
    return line
  }

  /** Make the given end the last stop, so that edits always work on the tail. */
  orient(line: Line, end: 'first' | 'last'): void {
    if (end === 'last') return
    line.stops.reverse()
    for (const t of this.trainsOn(line.id)) t.dir = t.dir === 1 ? -1 : 1
    this.refresh()
  }

  /** Drag the tail of a line onto a station: extend, step back, or open/close a loop. */
  extend(line: Line, station: number): EditResult {
    const { stops } = line
    const n = stops.length
    if (line.loop) {
      if (station !== stops[n - 1]) return 'none'
      return this.apply(line, stops, false, 'removed')
    }
    if (station === stops[n - 1]) return 'none'
    if (n > 1 && station === stops[n - 2]) return this.apply(line, stops.slice(0, -1), false, 'removed')
    if (n > 2 && station === stops[0]) return this.apply(line, stops, true, 'ok')
    if (stops.includes(station)) return 'none'
    return this.apply(line, [...stops, station], false, 'ok')
  }

  /** Insert a station between neighbouring stops a and b. */
  insert(line: Line, a: number, b: number, station: number): EditResult {
    if (line.stops.includes(station)) return 'none'
    const i = this.pairs(line.stops, line.loop).findIndex(([p, q]) => key(p, q) === key(a, b))
    if (i < 0) return 'none'
    const stops = [...line.stops]
    stops.splice(i + 1, 0, station)
    return this.apply(line, stops, line.loop, 'ok')
  }

  removeStop(line: Line, station: number): EditResult {
    if (line.stops.length < 3 || !line.stops.includes(station)) return 'none'
    const stops = line.stops.filter((s) => s !== station)
    return this.apply(line, stops, line.loop && stops.length > 2, 'removed')
  }

  /** End of an edit. A line with fewer than two stops goes away. */
  finishEdit(line: Line): void {
    if (line.stops.length < 2) this.deleteLine(line)
  }

  deleteLine(line: Line): void {
    while (this.removeTrain(line)) {
      // Empty the line first.
    }
    line.stops = []
    line.loop = false
    this.refresh()
  }

  addTrain(line: Line): boolean {
    const own = this.trainsOn(line.id)
    if (this.freeTrains < 1 || line.stops.length < 2 || own.length >= MAX_TRAINS_PER_LINE) return false
    // Start at the stop farthest from the trains already running.
    let from = 0
    let best = -1
    line.stops.forEach((id, i) => {
      const gap = Math.min(...own.map((t) => dist(t, this.stations[id])), 1e6)
      if (gap > best) {
        best = gap
        from = i
      }
    })
    const last = line.stops.length - 1
    const dir = !line.loop && from === last ? -1 : 1
    const a = line.stops[from]
    const b = line.stops[(from + dir + last + 1) % (last + 1)]
    const s = this.stations[a]
    const angle = pointAt(this.edge(a, b).path, a < b ? 0 : this.edge(a, b).path.len).angle
    this.trains.push({
      id: this.nextTrainId++,
      line: line.id,
      dir,
      from: b,
      to: a,
      d: this.edge(a, b).path.len,
      at: a,
      timer: MIN_DWELL,
      riders: [],
      x: s.x,
      y: s.y,
      angle,
      offset: { ...this.offset(line.id, a, b) },
    })
    this.refresh()
    return true
  }

  removeTrain(line: Line): boolean {
    const own = this.trainsOn(line.id)
    if (!own.length) return false
    const train = own.reduce((a, b) => (b.riders.length < a.riders.length ? b : a))
    this.stations[train.to].waiting.push(...train.riders)
    this.trains.splice(this.trains.indexOf(train), 1)
    this.refresh()
    return true
  }

  choose(upgrade: Upgrade): void {
    if (this.phase !== 'upgrade' || !this.upgrades.includes(upgrade)) return
    if (upgrade === 'train') this.trainTotal++
    if (upgrade === 'line') this.lineSlots++
    if (upgrade === 'tunnel') this.tunnelTotal += 2
    this.phase = 'play'
  }

  private tunnelsFor(stops: number[], loop: boolean): number {
    return this.pairs(stops, loop).filter(([a, b]) => this.edge(a, b).water).length
  }

  private apply(line: Line, stops: number[], loop: boolean, result: EditResult): EditResult {
    const before = this.tunnelsFor(line.stops, line.loop)
    const extra = this.tunnelsFor(stops, loop) - before
    if (extra > 0 && extra > this.freeTunnels) return 'noTunnels'
    line.stops = stops
    line.loop = loop
    if (stops.length > 1 && !this.trainsOn(line.id).length) this.addTrain(line)
    this.refresh()
    return result
  }

  // --- Derived state ------------------------------------------------------

  /** Recompute everything that depends on the network's shape. */
  private refresh(): void {
    this.layoutOffsets()
    this.layoutCaps()
    this.cost = ([0, 1, 2, 3] as Shape[]).map((shape) => this.costsTo(shape))
  }

  private layoutOffsets(): void {
    this.offsets.clear()
    const shared = new Map<string, number[]>()
    for (const line of this.lines) {
      for (const [a, b] of this.pairs(line.stops, line.loop)) {
        const k = key(a, b)
        shared.set(k, [...(shared.get(k) ?? []), line.id])
      }
    }
    for (const [k, ids] of shared) {
      const [a, b] = k.split('-').map(Number)
      const p = this.stations[a]
      const q = this.stations[b]
      const len = dist(p, q) || 1
      ids.forEach((id, i) => {
        const shift = (i - (ids.length - 1) / 2) * 7.5
        this.offsets.set(`${id}:${k}`, { x: (-(q.y - p.y) / len) * shift, y: ((q.x - p.x) / len) * shift })
      })
    }
  }

  /** Place each line's end handle in a free compass direction around its terminus. */
  private layoutCaps(): void {
    this.caps = []
    const taken = new Map<number, Set<number>>()
    const use = (station: number, octant: number): void => {
      if (!taken.has(station)) taken.set(station, new Set())
      taken.get(station)!.add(((octant % 8) + 8) % 8)
    }
    const leaving = (a: number, b: number): number => {
      const { path } = this.edge(a, b)
      const { angle } = pointAt(path, a < b ? 0 : path.len)
      return Math.round((a < b ? angle : angle + Math.PI) / (Math.PI / 4))
    }
    for (const line of this.lines) {
      for (const [a, b] of this.pairs(line.stops, line.loop)) {
        use(a, leaving(a, b))
        use(b, leaving(b, a))
      }
    }
    for (const line of this.lines) {
      const n = line.stops.length
      if (n < 2 || line.loop) continue
      for (const end of ['first', 'last'] as const) {
        const station = end === 'first' ? line.stops[0] : line.stops[n - 1]
        const next = end === 'first' ? line.stops[1] : line.stops[n - 2]
        const s = this.stations[station]
        use(station, this.passengerSide(s) > 0 ? 0 : 4)
        const out = leaving(station, next) + 4
        const octant = [0, 1, -1, 2, -2, 3, -3].map((o) => out + o).find((o) => !taken.get(station)!.has(((o % 8) + 8) % 8)) ?? out
        use(station, octant)
        const angle = (octant * Math.PI) / 4
        this.caps.push({ line: line.id, end, station, angle, x: s.x + Math.cos(angle) * 31, y: s.y + Math.sin(angle) * 31 })
      }
    }
  }

  /** Waiting passengers stand to the right of a station, or to the left near the map's edge. */
  passengerSide(s: Station): 1 | -1 {
    return s.x > this.w - 70 ? -1 : 1
  }

  private costsTo(shape: Shape): number[] {
    const cost = this.stations.map((s) => (s.shape === shape ? 0 : Infinity))
    const running = this.lines.filter((l) => l.stops.length > 1 && this.trains.some((t) => t.line === l.id))
    for (let changed = true; changed; ) {
      changed = false
      for (const line of running) {
        const n = line.stops.length
        for (let i = 0; i < n; i++) {
          for (let j = 0; j < n; j++) {
            if (i === j) continue
            // Trains on a loop all run the same way round.
            const hops = line.loop ? (j - i + n) % n : Math.abs(i - j)
            const c = hops + TRANSFER + cost[line.stops[j]]
            if (c < cost[line.stops[i]]) {
              cost[line.stops[i]] = c
              changed = true
            }
          }
        }
      }
    }
    return cost
  }

  /** Cost of riding on from stop i in the given direction, including the turn at the terminus. */
  private rideCost(line: Line, i: number, dir: number, shape: Shape): number {
    const n = line.stops.length
    const end = dir > 0 ? n - 1 : 0
    let best = Infinity
    for (let j = 0; j < n; j++) {
      if (j === i) continue
      const ahead = (j - i) * dir > 0
      const hops = line.loop ? (j - i + n) % n : ahead ? Math.abs(j - i) : Math.abs(end - i) + Math.abs(end - j)
      best = Math.min(best, hops + this.cost[shape][line.stops[j]])
    }
    return best
  }

  // --- Simulation ---------------------------------------------------------

  update(dt: number): void {
    if (this.phase !== 'play') return
    const week = this.week
    this.time += dt
    if (this.week > week) {
      this.trainTotal++
      this.phase = 'upgrade'
      this.events.push({ type: 'week' })
      return
    }
    this.nextStation -= dt
    if (this.nextStation <= 0) {
      this.nextStation = 17 + this.rnd() * 9 + this.stations.length * 0.5
      if (this.stations.length < this.maxStations) this.spawnStation(this.pickShape())
    }
    this.spawnPassengers(dt)
    for (const train of this.trains) this.moveTrain(train, dt)
    for (const s of this.stations) {
      const crowded = s.waiting.length > STATION_CAPACITY
      if (crowded && s.overflow === 0) this.events.push({ type: 'crowded', station: s })
      s.overflow = Math.max(0, s.overflow + (crowded ? dt / OVERFLOW_TIME : -dt / OVERFLOW_RECOVERY))
      if (s.overflow >= 1) {
        this.phase = 'over'
        this.events.push({ type: 'over', station: s })
        return
      }
    }
  }

  private pickShape(): Shape {
    // The first diamond opens early in the second week, later ones stay rare.
    if (this.stations.length >= 7 && !this.stations.some((s) => s.shape === 3)) return 3
    const r = this.rnd()
    return r < 0.5 ? 0 : r < 0.78 ? 1 : r < 0.94 ? 2 : 3
  }

  private spawnStation(shape: Shape): void {
    const margin = 46
    // The opening stations sit near the middle, so the first line is short.
    const spread = this.stations.length < 3 ? 0.72 : 1
    const rw = this.w * this.reach * spread
    const rh = this.h * this.reach * spread
    const tracks = this.lines.flatMap((l) => this.pairs(l.stops, l.loop).map(([a, b]) => this.edge(a, b).path.pts))
    for (let attempt = 0; attempt < 160; attempt++) {
      const p = {
        x: (this.w - rw) / 2 + margin + this.rnd() * (rw - margin * 2),
        y: (this.h - rh) / 2 + margin + this.rnd() * (rh - margin * 2),
      }
      if (distToPolyline(p, this.river.pts) < this.river.half + 26) continue
      if (this.stations.some((s) => dist(s, p) < SPACING)) continue
      if (tracks.some((pts) => distToPolyline(p, pts) < 26)) continue
      const station: Station = {
        ...p,
        id: this.stations.length,
        shape,
        waiting: [],
        overflow: 0,
        nextPassenger: 5 + this.rnd() * 5,
        born: this.time,
      }
      this.stations.push(station)
      this.events.push({ type: 'station', station })
      this.refresh()
      return
    }
  }

  private spawnPassengers(dt: number): void {
    // Demand grows steadily: the average gap between passengers shrinks week by week.
    const gap = Math.max(4.5, 15.5 * Math.pow(0.9, this.time / WEEK))
    for (const s of this.stations) {
      s.nextPassenger -= dt
      if (s.nextPassenger > 0) continue
      s.nextPassenger = gap * (0.5 + this.rnd())
      const shapes = [...new Set(this.stations.map((o) => o.shape))].filter((shape) => shape !== s.shape)
      const weight = (shape: Shape): number => [5, 4, 3, 2][shape]
      let r = this.rnd() * shapes.reduce<number>((sum, shape) => sum + weight(shape), 0)
      s.waiting.push(shapes.find((shape) => (r -= weight(shape)) < 0) ?? shapes[0])
    }
  }

  private moveTrain(t: Train, dt: number): void {
    const line = this.lines[t.line]
    if (t.at >= 0) {
      t.timer -= dt
      if (t.timer <= 0 && !this.exchange(t, line)) this.depart(t, line)
    } else {
      const { path, water } = this.edge(t.from, t.to)
      const top = TRAIN_SPEED * (water ? EXPRESS : 1)
      const v = Math.min(top, 14 + Math.sqrt(2 * ACCEL * Math.max(0, Math.min(t.d, path.len - t.d))))
      t.d += v * dt
      if (t.d >= path.len) {
        t.d = path.len
        this.arrive(t, line)
      }
    }
    const { path } = this.edge(t.from, t.to)
    const p = pointAt(path, t.from < t.to ? t.d : path.len - t.d)
    const o = this.offset(t.line, t.from, t.to)
    const k = 1 - Math.exp(-dt * 9)
    t.offset.x += (o.x - t.offset.x) * k
    t.offset.y += (o.y - t.offset.y) * k
    t.x = p.x + t.offset.x
    t.y = p.y + t.offset.y
    // A train looks the same both ways round, so turn by the smaller angle.
    let turn = (p.angle - t.angle) % Math.PI
    if (turn > Math.PI / 2) turn -= Math.PI
    if (turn < -Math.PI / 2) turn += Math.PI
    t.angle += turn * k
  }

  private arrive(t: Train, line: Line): void {
    t.at = t.to
    t.timer = MIN_DWELL
    this.turn(t, line)
  }

  private turn(t: Train, line: Line): void {
    const i = line.stops.indexOf(t.at)
    if (line.loop || i === 0) t.dir = 1
    else if (i === line.stops.length - 1) t.dir = -1
  }

  /** Move one passenger on or off. Returns false once nobody is left to move. */
  private exchange(t: Train, line: Line): boolean {
    const s = this.stations[t.at]
    const home = t.riders.indexOf(s.shape)
    if (home >= 0) {
      t.riders.splice(home, 1)
      this.delivered++
      this.events.push({ type: 'deliver', station: s, shape: s.shape })
      t.timer = EXCHANGE_TIME
      return true
    }
    const i = line.stops.indexOf(t.at)
    if (i < 0 || line.stops.length < 2) return false
    this.turn(t, line)
    const off = t.riders.findIndex((shape) => this.cost[shape][s.id] < this.rideCost(line, i, t.dir, shape))
    if (off >= 0) {
      s.waiting.push(...t.riders.splice(off, 1))
      this.events.push({ type: 'transfer', station: s })
      t.timer = EXCHANGE_TIME
      return true
    }
    if (t.riders.length >= TRAIN_CAPACITY) return false
    const on = s.waiting.findIndex((shape) => {
      const ride = this.rideCost(line, i, t.dir, shape)
      return ride < Infinity && ride + TRANSFER <= this.cost[shape][s.id] + 1
    })
    if (on < 0) return false
    t.riders.push(...s.waiting.splice(on, 1))
    t.timer = EXCHANGE_TIME
    return true
  }

  private depart(t: Train, line: Line): void {
    const n = line.stops.length
    if (n < 2) return
    const i = line.stops.indexOf(t.at)
    let to: number
    if (i < 0) {
      // Its stop was taken off the line: rejoin at the nearest one.
      const here = this.stations[t.at]
      to = line.stops.reduce((a, b) => (dist(this.stations[b], here) < dist(this.stations[a], here) ? b : a))
    } else {
      this.turn(t, line)
      to = line.stops[(i + t.dir + n) % n]
    }
    t.from = t.at
    t.to = to
    t.d = 0
    t.at = -1
  }
}
