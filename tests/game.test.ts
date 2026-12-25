import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Game, WEEK, seeded } from '../src/game.ts'
import type { Line } from '../src/game.ts'
import { dist, distToPolyline, route } from '../src/geometry.ts'
import { texts } from '../src/i18n.ts'

const STEP = 1 / 30

const make = (seed: number, w = 1265, h = 790): Game => new Game(w, h, seeded(seed))

/** Joins each new station to the nearest line end, then spreads trains evenly. */
function botTurn(game: Game): void {
  for (const s of game.stations) {
    if (game.lines.some((l) => l.stops.includes(s.id))) continue
    const free = game.freeLine()
    if (free && game.freeTrains > 0) {
      // A new line starts at the new station and runs through its three nearest neighbours.
      const near = game.stations.filter((o) => o !== s).sort((a, b) => dist(a, s) - dist(b, s))
      const line = game.startLine(s.id)!
      for (const o of near.slice(0, 3)) game.extend(line, o.id)
      game.finishEdit(line)
      continue
    }
    const ends = game.lines
      .filter((l) => l.stops.length > 1 && !l.loop)
      .flatMap((l) => (['first', 'last'] as const).map((end) => ({ l, end, at: end === 'first' ? l.stops[0] : l.stops.at(-1)! })))
      .sort((a, b) => dist(game.stations[a.at], s) + a.l.stops.length * 25 - dist(game.stations[b.at], s) - b.l.stops.length * 25)
    for (const { l, end } of ends) {
      game.orient(l, end)
      if (game.extend(l, s.id) === 'ok') break
    }
  }
  while (game.freeTrains > 0) {
    const load = (l: Line): number => l.stops.length / (game.trainsOn(l.id).length + 0.01)
    const line = game.lines.filter((l) => l.stops.length > 1).sort((a, b) => load(b) - load(a))[0]
    if (!line || !game.addTrain(line)) break
  }
}

function play(seed: number, bot: boolean, limit = WEEK * 40, w?: number, h?: number): Game {
  const game = make(seed, w, h)
  let picks = 0
  for (let i = 0; game.phase !== 'over' && game.time < limit; i++) {
    if (bot && i % 30 === 0) botTurn(game)
    game.update(STEP)
    if (game.phase === 'upgrade') game.choose((['line', 'train', 'tunnel'] as const).filter((u) => game.upgrades.includes(u))[picks++ % 2])
    game.events.length = 0
    assert.ok(game.freeTunnels >= 0 && game.freeTrains >= 0)
    assert.ok(game.trains.every((t) => t.riders.length <= 6 && Number.isFinite(t.x + t.y + t.angle)))
  }
  return game
}

test('tracks run at multiples of 45 degrees and join the stations', () => {
  const { pts } = route({ x: 0, y: 0 }, { x: 200, y: 70 })
  assert.deepEqual(pts[0], { x: 0, y: 0 })
  assert.deepEqual(pts.at(-1), { x: 200, y: 70 })
  assert.equal(pts[1].y, 0)
  const a = pts.at(-2)!
  assert.ok(Math.abs(200 - a.x - (70 - a.y)) < 1e-9)
})

test('stations open apart from each other and on dry land', () => {
  for (let seed = 0; seed < 30; seed++) {
    const { stations, river } = play(seed, true, WEEK * 3)
    assert.ok(stations.length >= 3)
    for (const s of stations) {
      assert.ok(distToPolyline(s, river.pts) > river.half)
      for (const o of stations) if (o !== s) assert.ok(dist(s, o) >= 86)
    }
  }
})

test('a line can be extended, shortened, looped, opened and removed', () => {
  const game = make(1)
  game.tunnelTotal = 9
  const line = game.startLine(0)!
  assert.equal(game.extend(line, 1), 'ok')
  assert.equal(game.trains.length, 1)
  assert.equal(game.extend(line, 2), 'ok')
  assert.equal(game.extend(line, 0), 'ok')
  assert.equal(line.loop, true)
  assert.equal(game.caps.length, 0)
  assert.equal(game.extend(line, 2), 'removed')
  assert.equal(line.loop, false)
  assert.equal(game.extend(line, 1), 'removed')
  assert.deepEqual(line.stops, [0, 1])
  assert.equal(game.insert(line, 0, 1, 2), 'ok')
  assert.deepEqual(line.stops, [0, 2, 1])
  assert.equal(game.removeStop(line, 2), 'removed')
  game.deleteLine(line)
  assert.deepEqual(line.stops, [])
  assert.equal(game.freeTrains, 3)
})

test('crossing the river needs a tunnel', () => {
  for (let seed = 0; seed < 50; seed++) {
    const game = make(seed)
    if (!game.edge(0, 1).water) continue
    game.tunnelTotal = 0
    const line = game.startLine(0)!
    assert.equal(game.extend(line, 1), 'noTunnels')
    game.tunnelTotal = 1
    assert.equal(game.extend(line, 1), 'ok')
    assert.equal(game.freeTunnels, 0)
    return
  }
  assert.fail('no seed put the river between the first two stations')
})

test('passengers change lines to reach their shape', () => {
  const game = make(3)
  game.tunnelTotal = 9
  game.stations.forEach((s) => (s.nextPassenger = 1e9))
  const one = game.startLine(0)!
  game.extend(one, 1)
  const two = game.startLine(1)!
  game.extend(two, 2)
  game.stations[0].waiting = [2]
  let transfers = 0
  for (let i = 0; i < 30 * 40 && !game.delivered; i++) {
    game.stations.forEach((s) => (s.nextPassenger = 1e9))
    game.update(STEP)
    transfers += game.events.filter((e) => e.type === 'transfer').length
    game.events.length = 0
  }
  assert.equal(game.delivered, 1)
  assert.equal(transfers, 1)
})

test('trains survive edits to the track they are on', () => {
  const game = make(5)
  game.tunnelTotal = 9
  const line = game.startLine(0)!
  game.extend(line, 1)
  game.extend(line, 2)
  for (let i = 0; i < 3000 && game.phase === 'play'; i++) {
    if (i % 100 === 0) game.removeStop(line, 1)
    if (i % 100 === 50) game.insert(line, 0, 2, 1)
    game.update(STEP)
    assert.equal(game.trainsOn(line.id).length, 1)
  }
})

test('balance: idling ends early, simple play lasts weeks, nobody lasts forever', () => {
  const idle = play(1, false)
  assert.ok(idle.time < WEEK * 2, `idle ${idle.time}`)
  for (const [w, h] of [[1265, 790], [516, 890]]) {
    const weeks = Array.from({ length: 16 }, (_, seed) => play(seed, true, WEEK * 40, w, h).time / WEEK).sort((a, b) => a - b)
    console.log(`${w}x${h} bot weeks:`, weeks.map((x) => x.toFixed(1)).join(' '))
    assert.ok(weeks[8] > 3, 'median too short')
    assert.ok(weeks[15] < 40, 'never ends')
  }
})

test('both languages have the same number of rules and days', () => {
  assert.equal(texts.en.rules.length, texts.fi.rules.length)
  assert.equal(texts.en.days.length, 7)
  assert.equal(texts.fi.days.length, 7)
})
