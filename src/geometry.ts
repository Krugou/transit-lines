export interface Pt {
  x: number
  y: number
}

export interface Path {
  pts: Pt[]
  /** Distance from the start at each point. */
  cum: number[]
  len: number
}

export const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y)

const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

export function makePath(pts: Pt[]): Path {
  const cum = [0]
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]))
  return { pts, cum, len: cum[cum.length - 1] }
}

/**
 * Metro-map track from a to b: one straight run and one 45-degree run with a rounded
 * bend. `diagonalFirst` picks which run comes first.
 */
export function route(a: Pt, b: Pt, diagonalFirst = false): Path {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const m = Math.min(Math.abs(dx), Math.abs(dy))
  const diag = { x: Math.sign(dx) * m, y: Math.sign(dy) * m }
  const corner = diagonalFirst ? { x: a.x + diag.x, y: a.y + diag.y } : { x: b.x - diag.x, y: b.y - diag.y }
  const l1 = dist(a, corner)
  const l2 = dist(corner, b)
  if (l1 < 2 || l2 < 2) return makePath([a, b])
  const r = Math.min(24, l1 / 2, l2 / 2)
  const p1 = lerp(corner, a, r / l1)
  const p2 = lerp(corner, b, r / l2)
  const pts = [a]
  for (let i = 0; i <= 6; i++) pts.push(lerp(lerp(p1, corner, i / 6), lerp(corner, p2, i / 6), i / 6))
  pts.push(b)
  return makePath(pts)
}

export function pointAt(path: Path, d: number): Pt & { angle: number } {
  const { pts, cum } = path
  let i = 1
  while (i < pts.length - 1 && cum[i] < d) i++
  const a = pts[i - 1]
  const b = pts[i]
  const span = cum[i] - cum[i - 1]
  const p = lerp(a, b, span ? Math.min(1, Math.max(0, (d - cum[i - 1]) / span)) : 0)
  return { ...p, angle: Math.atan2(b.y - a.y, b.x - a.x) }
}

export function distToPolyline(p: Pt, pts: Pt[]): number {
  let best = Infinity
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]
    const b = pts[i]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const l2 = dx * dx + dy * dy
    const t = l2 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0
    best = Math.min(best, Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t))
  }
  return best
}

export interface River {
  pts: Pt[]
  half: number
}

/** A meandering river across the short side of the map, running well past its edges. */
export function makeRiver(w: number, h: number, rnd: () => number): River {
  const vertical = w >= h
  const along = vertical ? h : w
  const across = vertical ? w : h
  const base = across * (0.36 + rnd() * 0.28)
  const lean = (rnd() - 0.5) * across * 0.3
  const swing = across * (0.06 + rnd() * 0.05)
  const phase = rnd() * Math.PI * 2
  const pts: Pt[] = []
  for (let t = -1.5; t <= 2.5; t += 0.03) {
    const a = t * along
    const c = base + lean * (t - 0.5) + Math.sin(phase + t * 4.2) * swing + Math.sin(phase * 2 + t * 9) * swing * 0.08
    pts.push(vertical ? { x: c, y: a } : { x: a, y: c })
  }
  return { pts, half: 25 }
}

/** The stretch of a path that lies over water, or null when it stays on land. */
export function waterSpan(path: Path, river: River): [number, number] | null {
  let from = -1
  let to = -1
  for (let d = 0; d <= path.len; d += 5) {
    if (distToPolyline(pointAt(path, d), river.pts) < river.half) {
      if (from < 0) from = d
      to = d
    }
  }
  return from < 0 ? null : [from, to]
}
