import '@fontsource-variable/overpass/index.css'
import './style.css'
import { Sound } from './audio.ts'
import { Game, MAX_LINES, MAX_TRAINS_PER_LINE, WEEK } from './game.ts'
import type { Upgrade } from './game.ts'
import { detectLang, texts } from './i18n.ts'
import type { Lang, Plain } from './i18n.ts'
import { Input } from './input.ts'
import { LINE_COLORS, Renderer } from './render.ts'
import { load, save } from './store.ts'
import type { Best } from './store.ts'

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T

type Speed = 0 | 1 | 2
type DialogId = 'intro' | 'guide' | 'upgrade' | 'over'
const DIALOGS: DialogId[] = ['intro', 'guide', 'upgrade', 'over']

let lang = load<Lang>('lang', detectLang())
if (!(lang in texts)) lang = 'en'
let best = load<Best>('best', { passengers: 0, days: 0 })
let taught = load('taught', false)
let speed: Speed = 1
let lastSpeed: Speed = 1
let selected = -1
let record = false
let toast: { key: Plain; until: number } | null = null
let tapping = false
let overAt = 0

const canvas = $<HTMLCanvasElement>('map')
const sound = new Sound()
sound.muted = load('muted', false)
const view = new Renderer(canvas)
let game = newGame()

const t = (): (typeof texts)[Lang] => texts[lang]

/** The map takes the shape of the window, so it fills a phone as well as a desktop. */
function newGame(): Game {
  const phone = Math.min(innerWidth, innerHeight) < 600
  const area = phone ? 460_000 : 1_000_000
  const aspect = Math.min(2.3, Math.max(0.5, innerWidth / Math.max(200, innerHeight - 170)))
  return new Game(Math.sqrt(area * aspect), Math.sqrt(area / aspect))
}

const input = new Input(canvas, view, {
  game: () => game,
  active: () => game.phase === 'play' && !DIALOGS.some((id) => $<HTMLDialogElement>(id).open),
  selected: () => selected,
  select,
  edited(result, stops) {
    if (result === 'noTunnels') {
      sound.denied()
      say('noTunnels')
    } else if (result === 'removed') sound.undo()
    else {
      sound.connect(stops)
      if (stops > 1 && game.lines.some((l) => l.stops.length > 1 && !game.trainsOn(l.id).length)) say('noTrains')
    }
  },
  refused(reason) {
    sound.denied()
    say(reason)
  },
  tapping: (on) => (tapping = on),
})

// --- HUD --------------------------------------------------------------------

function say(key: Plain): void {
  toast = { key, until: performance.now() + 3500 }
}

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text
}

function select(line: number): void {
  selected = line === selected ? -1 : line
}

function setSpeed(next: Speed): void {
  if (next) lastSpeed = next
  speed = next
  for (const n of [0, 1, 2]) $(`s${n}`).setAttribute('aria-pressed', String(n === speed))
}

function buildChips(): void {
  const box = $('lines')
  box.replaceChildren()
  for (let id = 0; id < MAX_LINES; id++) {
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'chip'
    chip.style.setProperty('--c', LINE_COLORS[id])
    chip.append(document.createElement('span'))
    chip.addEventListener('click', () => select(id))
    box.append(chip)
  }
}

let panelState = ''

function drawPanel(): void {
  const panel = $('panel')
  const line = game.lines[selected]
  if (!line || line.stops.length < 2) {
    if (!input.draft) selected = -1
    panel.hidden = true
    panelState = ''
    return
  }
  const trains = game.trainsOn(line.id).length
  // Rebuild only on change, so buttons keep focus and clicks.
  const state = [lang, line.id, line.stops.length, trains, game.freeTrains].join()
  if (state === panelState) return
  const focused = (document.activeElement as HTMLElement | null)?.dataset.act
  panelState = state
  panel.hidden = false
  panel.style.setProperty('--c', LINE_COLORS[line.id])
  const button = (act: string, text: string, label: string, run: () => void, off = false): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.dataset.act = act
    b.textContent = text
    b.disabled = off
    if (text !== label) {
      b.className = 'sign'
      b.setAttribute('aria-label', label)
      b.title = label
    }
    b.addEventListener('click', run)
    return b
  }
  const name = document.createElement('b')
  name.textContent = t().line(line.id + 1)
  const stops = document.createElement('span')
  stops.className = 'stops'
  stops.textContent = t().stops(line.stops.length)
  const count = document.createElement('span')
  count.className = 'count'
  const amount = document.createElement('output')
  amount.textContent = t().trains(trains)
  count.append(
    button('less', '−', t().removeTrain, () => {
      if (game.removeTrain(line)) sound.undo()
    }, trains === 0),
    amount,
    button('more', '+', t().addTrain, () => {
      if (game.addTrain(line)) sound.connect(5)
    }, game.freeTrains === 0 || trains >= MAX_TRAINS_PER_LINE),
  )
  const remove = button('remove', t().removeLine, t().removeLine, () => {
    input.finish()
    game.deleteLine(line)
    sound.undo()
  })
  remove.className = 'plain'
  panel.replaceChildren(name, stops, count, remove)
  if (focused) panel.querySelector<HTMLElement>(`[data-act="${focused}"]`)?.focus()
}

function hint(): string {
  if (tapping) return t().hintTap
  if (toast && performance.now() < toast.until) return t()[toast.key] as string
  // The line panel already covers part of the map; don't stack a hint on it.
  if (game.phase !== 'play' || selected >= 0) return ''
  if (speed === 0) return t().paused
  if (game.stations.some((s) => s.overflow > 0.05)) return t().hintCrowded
  const built = game.lines.filter((l) => l.stops.length > 1)
  if (!built.length) return t().hintBuild
  if (game.freeTrains > 0 && game.week > 1) return t().hintTrain
  if (taught) return ''
  if (built.every((l) => l.stops.length < 3)) return t().hintExtend
  if (game.time < 45) return t().hintMore
  taught = true
  save('taught', true)
  return ''
}

function drawHud(): void {
  setText($('count'), String(game.delivered))
  setText($('date'), `${t().week} ${game.week}, ${t().days[game.day % 7]}`)
  $('progress').style.transform = `scaleX(${((game.time % WEEK) / WEEK).toFixed(3)})`
  setText($('trains'), String(game.freeTrains))
  setText($('tunnels'), String(game.freeTunnels))
  $('trains-box').classList.toggle('some', game.freeTrains > 0)
  $('tunnels-box').classList.toggle('some', game.freeTunnels > 0)
  setText($('hint'), hint())
  drawPanel()
  ;[...$('lines').children].forEach((el, id) => {
    const chip = el as HTMLButtonElement
    const built = game.lines[id].stops.length > 1
    const locked = id >= game.lineSlots
    chip.classList.toggle('built', built)
    chip.classList.toggle('locked', locked)
    chip.disabled = !built
    setText(chip.firstElementChild as HTMLElement, locked ? '' : String(id + 1))
    const label = locked ? t().lineLocked(id + 1) : built ? t().line(id + 1) : t().lineUnused(id + 1)
    if (chip.getAttribute('aria-label') !== label) chip.setAttribute('aria-label', label)
    const open = String(id === selected)
    if (chip.getAttribute('aria-expanded') !== open) chip.setAttribute('aria-expanded', open)
  })
}

// --- Language ---------------------------------------------------------------

function localize(): void {
  document.documentElement.lang = lang
  document.title = t().title
  document.querySelector('meta[name="description"]')!.setAttribute('content', t().description)
  document.querySelectorAll<HTMLElement>('[data-t]').forEach((el) => (el.textContent = t()[el.dataset.t as Plain]))
  document.querySelectorAll<HTMLElement>('[data-label]').forEach((el) => {
    const text = t()[el.dataset.label as Plain]
    el.setAttribute('aria-label', text)
    if (el instanceof HTMLButtonElement) el.title = text
  })
  const other: Lang = lang === 'en' ? 'fi' : 'en'
  document.querySelectorAll<HTMLElement>('.lang').forEach((el) => {
    el.textContent = other.toUpperCase()
    el.lang = other
  })
  $('rules').replaceChildren(
    ...t().rules.map((rule) => {
      const li = document.createElement('li')
      li.textContent = rule
      return li
    }),
  )
  showSound()
  showBest()
  fillUpgrade()
  fillOver()
}

function showSound(): void {
  const label = sound.muted ? t().unmute : t().mute
  $('sound').classList.toggle('muted', sound.muted)
  $('sound').setAttribute('aria-label', label)
  $('sound').title = label
}

function showBest(): void {
  $('intro-best').textContent = best.passengers ? t().bestIs(best.passengers) : ''
}

// --- Dialogs ----------------------------------------------------------------

const ICONS: Record<Upgrade, string> = {
  train: '<rect x="4" y="6" width="36" height="20" rx="5"/><path d="M14 13v6M22 13v6M30 13v6"/>',
  line: '<path d="M4 25h12l12-18h12"/><circle cx="22" cy="16" r="5" fill="#353d42"/>',
  tunnel: '<path d="M5 28V18a17 14 0 0134 0v10M15 28v-8a7 6 0 0114 0v8"/>',
}

function fillUpgrade(): void {
  if (game.phase !== 'upgrade') return
  const text: Record<Upgrade, [string, string]> = {
    train: [t().upTrain, t().upTrainText],
    line: [t().upLine, t().upLineText],
    tunnel: [t().upTunnel, t().upTunnelText],
  }
  $('upgrade-title').textContent = t().weekDone(game.week - 1)
  $('choices').replaceChildren(
    ...game.upgrades.map((kind) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.dataset.upgrade = kind
      b.innerHTML = `<svg viewBox="0 0 44 32" aria-hidden="true">${ICONS[kind]}</svg><b></b><small></small>`
      b.querySelector('b')!.textContent = text[kind][0]
      b.querySelector('small')!.textContent = text[kind][1]
      b.addEventListener('click', () => {
        game.choose(kind)
        sound.connect(6)
        $<HTMLDialogElement>('upgrade').close()
      })
      return b
    }),
  )
}

function fillOver(): void {
  if (game.phase !== 'over') return
  $('over-text').textContent = t().overText(game.delivered, game.day + 1)
  $('over-best').textContent = record ? t().newBest : t().bestIs(best.passengers)
  $('over-best').classList.toggle('record', record)
}

function openDialog(id: DialogId): void {
  input.finish()
  $<HTMLDialogElement>(id).showModal()
}

function restart(): void {
  input.finish()
  game = newGame()
  selected = -1
  record = false
  overAt = 0
  toast = null
  setSpeed(1)
  view.layout(game, insets())
}

$('reset-scores').addEventListener('click', () => {
  if (!confirm(t().resetConfirm)) return
  best = { passengers: 0, days: 0 }
  record = false
  save('best', best)
  showBest()
})

// --- Loop -------------------------------------------------------------------

function handleEvents(): void {
  for (const e of game.events) {
    if (e.type === 'station') {
      // The opening stations are simply there.
      if (e.station.id < 3) continue
      sound.station(e.station.shape)
      view.ripple(e.station, undefined, 60)
      $('say').textContent = t().sayStation(game.stations.length)
    } else if (e.type === 'deliver') {
      sound.deliver(e.shape)
      view.ripple(e.station, undefined, 16)
    } else if (e.type === 'transfer') sound.transfer()
    else if (e.type === 'week') {
      sound.upgrade()
      openDialog('upgrade')
      fillUpgrade()
      $('choices').querySelector('button')?.focus()
    } else if (e.type === 'over') {
      input.finish()
      sound.over()
      view.ripple(e.station, '#f0795f', 90)
      record = game.delivered > best.passengers
      if (record) {
        best = { passengers: game.delivered, days: game.day + 1 }
        save('best', best)
        showBest()
      }
      // Let the player see which station it was before the summary covers it.
      overAt = performance.now() + 1500
    }
  }
  game.events.length = 0
}

let bars = { top: 80, bottom: 80 }

/** Room taken by the HUD. The hint and line panel float over the map instead of moving it. */
function insets(): { top: number; right: number; bottom: number; left: number } {
  return { ...bars, left: 8, right: 8 }
}

function measure(): void {
  const dock = document.querySelector('.dock')!.getBoundingClientRect()
  bars = { top: $('top').getBoundingClientRect().height - 4, bottom: innerHeight - dock.top + 4 }
}

let before = performance.now()

function frame(now: number): void {
  const dt = Math.min(0.1, (now - before) / 1000)
  before = now
  if (!DIALOGS.some((id) => $<HTMLDialogElement>(id).open)) {
    // Small fixed-size steps keep double speed as smooth as normal speed.
    let left = dt * speed
    while (left > 1e-6 && game.phase === 'play') {
      const step = Math.min(left, 1 / 60)
      game.update(step)
      left -= step
    }
  }
  handleEvents()
  if (game.stations.some((s) => s.overflow > 0.35) && speed && game.phase === 'play' && !DIALOGS.some((id) => $<HTMLDialogElement>(id).open)) sound.warn()
  if (overAt && now > overAt) {
    overAt = 0
    openDialog('over')
    fillOver()
  }
  view.layout(game, insets(), 1 - Math.exp(-dt * 1.6))
  view.draw(game, input.draft, selected, dt)
  drawHud()
  requestAnimationFrame(frame)
}

// --- Wiring -----------------------------------------------------------------

function toggleSound(): void {
  sound.setMuted(!sound.muted)
  save('muted', sound.muted)
  showSound()
}

$('s0').addEventListener('click', () => setSpeed(speed ? 0 : lastSpeed))
$('s1').addEventListener('click', () => setSpeed(1))
$('s2').addEventListener('click', () => setSpeed(2))
$('sound').addEventListener('click', toggleSound)
$('help').addEventListener('click', () => openDialog('guide'))
$('play').addEventListener('click', () => $<HTMLDialogElement>('intro').close())
$('resume').addEventListener('click', () => $<HTMLDialogElement>('guide').close())
$('restart').addEventListener('click', () => {
  $<HTMLDialogElement>('guide').close()
  restart()
})
$('again').addEventListener('click', () => {
  $<HTMLDialogElement>('over').close()
  restart()
})
document.querySelectorAll('.lang').forEach((el) =>
  el.addEventListener('click', () => {
    lang = lang === 'en' ? 'fi' : 'en'
    save('lang', lang)
    localize()
    measure()
  }),
)
// An upgrade has to be chosen, and the summary has nothing behind it to return to.
for (const id of ['upgrade', 'over']) $(id).addEventListener('cancel', (e) => e.preventDefault())
$('over').addEventListener('close', () => {
  if (game.phase === 'over') restart()
})
$('upgrade').addEventListener('close', () => {
  // Browsers let a repeated Escape through; the choice still has to be made.
  if (game.phase === 'upgrade') openDialog('upgrade')
})

addEventListener('pointerdown', () => sound.unlock(), { capture: true })
addEventListener('keydown', (e) => {
  sound.unlock()
  if (e.ctrlKey || e.metaKey || e.altKey || DIALOGS.some((id) => $<HTMLDialogElement>(id).open)) return
  const k = e.key.toLowerCase()
  if (k === ' ') {
    // Space would also press a focused button.
    e.preventDefault()
    if (!e.repeat) setSpeed(speed ? 0 : lastSpeed)
  } else if (k === '1') setSpeed(1)
  else if (k === '2') setSpeed(2)
  else if (k === 'm') toggleSound()
  else if (k === 'escape') {
    if (input.draft) input.finish()
    else selected = -1
  }
})
addEventListener('keyup', (e) => {
  if (e.key === ' ' && !DIALOGS.some((id) => $<HTMLDialogElement>(id).open)) e.preventDefault()
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden && game.phase === 'play' && !DIALOGS.some((id) => $<HTMLDialogElement>(id).open)) setSpeed(0)
})
addEventListener('resize', measure)

buildChips()
localize()
setSpeed(1)
drawHud()
measure()
void document.fonts.ready.then(measure)
view.layout(game, insets())
$<HTMLDialogElement>('intro').showModal()
requestAnimationFrame(frame)

// For play-testing from the console; removed from production builds.
if (import.meta.env.DEV) Object.assign(window, { transit: { game: () => game, view, input } })
