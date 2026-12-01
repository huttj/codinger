// The critter, as in web/src/components/Mascot.tsx and looks.tsx: every look, the status
// badges, how tired it is, the yellow aura of a starred session and the red shoes of a
// session that another session started. critter(o) returns an SVG string.

const BODY = { teal: '#2b98c6', tangerine: '#ff8c1a', ocean: '#3f8fd6', moss: '#5e9e4f', grape: '#8a5cc7', bubblegum: '#e57aa8', slate: '#7d8a99', gold: '#d9a521', midnight: '#3b4a7a' }
const K = '#222', BROWN = '#3a2a1f', RED = '#e5534b', BLUE = '#4c8dff', YELLOW = '#ffd54a', GREEN = '#3fb950', PINK = '#ff6fae', WHITE = '#ffffff', GOLD = '#f2c230'
const DRAWINGS = {
  hat: {
    'top-hat': [[1, 2, 14, 1, K], [4, -3, 8, 5, K], [4, 0, 8, 1, '#c0392b']],
    beanie: [[3, 0, 10, 2, '#3b6fd8'], [2, 2, 12, 1, '#2c56b0'], [7, -2, 2, 2, WHITE]],
    cap: [[3, 0, 9, 3, RED], [11, 2, 5, 1, '#b83b34'], [7, -1, 1, 1, '#b83b34']],
    cowboy: [[0, 2, 16, 1, '#8b5a2b'], [0, 1, 1, 1, '#8b5a2b'], [15, 1, 1, 1, '#8b5a2b'], [4, -1, 8, 3, '#a0522d'], [4, 1, 8, 1, '#5c3317'], [7, -1, 2, 1, '#8b5a2b']],
    wizard: [[7, -6, 2, 1, '#6c4bd1'], [6, -5, 4, 2, '#6c4bd1'], [5, -3, 6, 2, '#6c4bd1'], [4, -1, 8, 3, '#6c4bd1'], [2, 2, 12, 1, '#5a3cb8'], [6, -2, 1, 1, YELLOW], [9, 0, 1, 1, YELLOW]],
    crown: [[3, 1, 10, 2, GOLD], [3, -1, 2, 2, GOLD], [7, -2, 2, 3, GOLD], [11, -1, 2, 2, GOLD], [5, 1, 1, 1, RED], [7, 1, 2, 1, BLUE], [10, 1, 1, 1, GREEN]],
    party: [[7, -5, 2, 1, YELLOW], [7, -4, 2, 1, PINK], [6, -3, 4, 2, PINK], [5, -1, 6, 2, PINK], [4, 1, 8, 2, PINK], [6, -2, 4, 1, YELLOW], [4, 1, 8, 1, YELLOW]],
    beret: [[2, 1, 12, 2, '#c0392b'], [4, 0, 9, 1, '#c0392b'], [8, -1, 1, 1, '#c0392b']],
    fez: [[5, -1, 6, 4, '#b03a2e'], [5, -1, 6, 1, '#c0392b'], [10, -1, 1, 1, K], [11, 0, 1, 2, K]],
    chef: [[4, -5, 8, 2, WHITE], [3, -4, 10, 3, WHITE], [4, -1, 8, 4, '#f4f4f4'], [3, -4, 1, 3, '#d8d8d8'], [12, -4, 1, 3, '#d8d8d8'], [4, 2, 8, 1, '#d8d8d8']],
    viking: [[5, -1, 6, 1, '#9aa3ad'], [4, 0, 8, 2, '#9aa3ad'], [3, 2, 10, 1, '#6b737c'], [2, 0, 1, 2, '#f1e6c8'], [1, -2, 1, 2, '#f1e6c8'], [13, 0, 1, 2, '#f1e6c8'], [14, -2, 1, 2, '#f1e6c8']],
    propeller: { front: [[4, 0, 4, 3, RED], [8, 0, 4, 3, BLUE], [3, 2, 10, 1, YELLOW], [7, -1, 2, 1, '#666']], spin: [[3, -2, 5, 1, GREEN], [8, -2, 5, 1, YELLOW]] },
    headphones: [[2, -1, 12, 1, '#333'], [1, 0, 1, 2, '#333'], [14, 0, 1, 2, '#333'], [1, 2, 2, 3, RED], [13, 2, 2, 3, RED]],
    halo: [[5, -3, 6, 1, YELLOW], [4, -2, 1, 1, YELLOW], [11, -2, 1, 1, YELLOW], [5, -1, 6, 1, YELLOW]],
    flower: [[7, -1, 1, 1, PINK], [6, 0, 1, 1, PINK], [8, 0, 1, 1, PINK], [7, 1, 1, 1, PINK], [7, 0, 1, 1, YELLOW], [7, 2, 1, 1, GREEN]],
    bow: [[3, 0, 2, 3, PINK], [5, 1, 1, 1, '#d94f8a'], [6, 0, 2, 3, PINK]],
    antenna: [[7, 0, 1, 3, '#333'], [6, -2, 3, 2, GREEN]],
    pirate: [[2, 1, 12, 2, K], [4, -1, 8, 2, K], [6, -2, 4, 1, K], [7, 0, 2, 1, WHITE]],
    bucket: [[4, -1, 8, 3, '#c2b280'], [2, 2, 12, 1, '#a89968']],
    'hard-hat': [[5, -1, 6, 1, '#f5b400'], [4, 0, 8, 2, '#f5b400'], [2, 2, 12, 1, '#d99a00'], [7, -1, 2, 1, '#d99a00']],
    graduation: [[4, -1, 8, 1, K], [1, 0, 14, 1, K], [4, 1, 8, 2, K], [13, 1, 1, 3, YELLOW]],
    santa: [[3, 0, 10, 2, '#d62828'], [5, -1, 6, 1, '#d62828'], [9, -2, 3, 1, '#d62828'], [12, -3, 2, 2, WHITE], [2, 2, 12, 1, WHITE]],
  },
  hair: {
    spiky: [[3, 1, 2, 2, BROWN], [5, 0, 2, 3, BROWN], [7, -1, 2, 4, BROWN], [9, 0, 2, 3, BROWN], [11, 1, 2, 2, BROWN]],
    mohawk: [[7, -2, 2, 5, RED]],
    quiff: [[3, 1, 10, 2, BROWN], [8, -1, 5, 2, BROWN], [13, 0, 1, 1, BROWN]],
    curly: [[2, 1, 12, 2, '#5a3a24'], [3, 0, 3, 1, '#5a3a24'], [7, 0, 3, 1, '#5a3a24'], [11, 0, 2, 1, '#5a3a24'], [4, 1, 1, 1, '#3e271a'], [9, 1, 1, 1, '#3e271a']],
    long: [[2, 1, 12, 2, '#e2b04a'], [1, 2, 1, 3, '#e2b04a'], [14, 2, 1, 3, '#e2b04a'], [2, 3, 2, 1, '#e2b04a'], [12, 3, 2, 1, '#e2b04a']],
    bun: [[3, 2, 10, 1, BROWN], [4, 1, 8, 1, BROWN], [6, -1, 4, 2, BROWN]],
    pigtails: [[3, 2, 10, 1, '#e5a050'], [4, 1, 8, 1, '#e5a050'], [0, 2, 2, 2, '#e5a050'], [14, 2, 2, 2, '#e5a050'], [2, 2, 1, 1, PINK], [13, 2, 1, 1, PINK]],
    afro: [[3, -2, 10, 1, '#2b1d14'], [2, -1, 12, 1, '#2b1d14'], [1, 0, 14, 3, '#2b1d14']],
    'side-part': [[3, 1, 10, 1, '#7a4a2a'], [2, 2, 12, 1, '#7a4a2a'], [10, 3, 3, 1, '#7a4a2a'], [6, 1, 1, 1, '#9c6a46']],
    fringe: [[2, 1, 12, 2, K], [9, 3, 4, 1, K], [11, 4, 2, 1, K]],
  },
  eyewear: {
    'round-glasses': [[4, 3, 3, 1, K], [4, 6, 3, 1, K], [3, 4, 1, 2, K], [7, 4, 1, 2, K], [9, 3, 3, 1, K], [9, 6, 3, 1, K], [8, 4, 1, 2, K], [12, 4, 1, 2, K]],
    'square-glasses': [[3, 3, 5, 1, K], [3, 6, 5, 1, K], [3, 4, 1, 2, K], [7, 4, 1, 2, K], [8, 3, 5, 1, K], [8, 6, 5, 1, K], [8, 4, 1, 2, K], [12, 4, 1, 2, K]],
    'cat-eye-glasses': [[3, 3, 5, 1, '#c2185b'], [4, 6, 3, 1, '#c2185b'], [3, 4, 1, 2, '#c2185b'], [7, 4, 1, 2, '#c2185b'], [8, 3, 5, 1, '#c2185b'], [9, 6, 3, 1, '#c2185b'], [8, 4, 1, 2, '#c2185b'], [12, 4, 1, 2, '#c2185b'], [2, 2, 1, 1, '#c2185b'], [13, 2, 1, 1, '#c2185b']],
    shades: [[3, 4, 10, 2, '#111'], [2, 4, 1, 1, '#111'], [13, 4, 1, 1, '#111'], [4, 4, 1, 1, '#555'], [9, 4, 1, 1, '#555']],
    monocle: [[9, 3, 3, 1, '#c9a227'], [9, 6, 3, 1, '#c9a227'], [8, 4, 1, 2, '#c9a227'], [12, 4, 1, 2, '#c9a227'], [12, 7, 1, 2, '#c9a227']],
    eyepatch: [[4, 4, 3, 2, '#111'], [2, 4, 2, 1, '#111'], [7, 3, 7, 1, '#111']],
    '3d-glasses': [[3, 3, 10, 1, WHITE], [4, 4, 3, 2, RED], [9, 4, 3, 2, BLUE], [3, 4, 1, 2, WHITE], [7, 4, 2, 1, WHITE], [12, 4, 1, 2, WHITE]],
    goggles: [[2, 4, 12, 1, '#7a4a2a'], [4, 3, 3, 3, '#9fd8ff'], [9, 3, 3, 3, '#9fd8ff'], [5, 4, 1, 1, '#3a6e8f'], [10, 4, 1, 1, '#3a6e8f']],
  },
  face: {
    moustache: [[5, 7, 6, 1, BROWN]],
    handlebar: [[5, 7, 6, 1, BROWN], [4, 7, 1, 1, BROWN], [11, 7, 1, 1, BROWN], [3, 6, 1, 1, BROWN], [12, 6, 1, 1, BROWN]],
    beard: [[2, 7, 12, 3, '#5a3a24'], [6, 10, 4, 1, '#5a3a24'], [6, 7, 4, 1, '#3e271a']],
    goatee: [[6, 7, 4, 1, BROWN], [7, 8, 2, 2, BROWN]],
    blush: [[3, 6, 2, 1, '#ff9a9a'], [11, 6, 2, 1, '#ff9a9a']],
    freckles: [[4, 6, 1, 1, '#a5523a'], [6, 7, 1, 1, '#a5523a'], [9, 7, 1, 1, '#a5523a'], [11, 6, 1, 1, '#a5523a']],
    smile: [[6, 7, 1, 1, '#2a1f1a'], [7, 8, 2, 1, '#2a1f1a'], [9, 7, 1, 1, '#2a1f1a']],
    grin: [[6, 7, 4, 1, '#2a1f1a'], [7, 8, 2, 1, RED]],
    fangs: [[6, 7, 4, 1, '#2a1f1a'], [6, 8, 1, 1, WHITE], [9, 8, 1, 1, WHITE]],
  },
  neck: {
    bowtie: [[5, 8, 2, 2, RED], [7, 8, 2, 2, '#b83b34'], [9, 8, 2, 2, RED]],
    tie: [[7, 8, 2, 1, '#2c56b0'], [7, 9, 2, 3, '#3b6fd8']],
    scarf: [[2, 8, 12, 2, GREEN], [4, 8, 1, 2, WHITE], [8, 8, 1, 2, WHITE], [11, 10, 2, 2, GREEN]],
    'gold-chain': [[4, 8, 1, 1, GOLD], [5, 9, 6, 1, GOLD], [11, 8, 1, 1, GOLD], [7, 10, 2, 1, GOLD]],
    bandana: [[3, 8, 10, 1, RED], [6, 9, 4, 1, RED], [7, 10, 2, 1, RED], [5, 8, 1, 1, WHITE], [10, 8, 1, 1, WHITE]],
    lei: [[3, 8, 2, 1, PINK], [5, 9, 2, 1, YELLOW], [7, 9, 2, 1, PINK], [9, 9, 2, 1, YELLOW], [11, 8, 2, 1, PINK]],
    'name-badge': [[10, 7, 3, 2, WHITE], [10, 7, 3, 1, BLUE]],
    cape: { back: [[1, 3, 14, 9, '#c0392b']], front: [] },
  },
  held: {
    coffee: [[16, 5, 2, 3, BLUE], [16, 3, 1, 1, '#c8c8c8'], [17, 2, 1, 1, '#c8c8c8']],
    wand: [[16, 6, 1, 1, '#5c3317'], [17, 5, 1, 1, '#5c3317'], [17, 3, 1, 1, YELLOW], [16, 2, 1, 1, YELLOW]],
    balloon: [[15, -2, 3, 3, RED], [16, 1, 1, 5, '#999']],
    flower: [[16, 4, 1, 3, GREEN], [15, 2, 3, 2, PINK], [16, 2, 1, 1, YELLOW]],
    lightsaber: [[16, -1, 1, 6, '#7fe3ff'], [16, 5, 1, 2, '#555']],
    pencil: [[16, 2, 1, 1, '#ff9a9a'], [16, 3, 1, 4, '#f5b400'], [16, 7, 1, 1, '#333']],
    flag: [[16, 0, 1, 8, '#666'], [17, 0, 1, 2, RED]],
    umbrella: [[14, -1, 4, 1, BLUE], [15, -2, 2, 1, BLUE], [16, 0, 1, 6, '#333']],
  },
}
const SLOTS = ['face', 'hair', 'neck', 'eyewear', 'hat', 'held']
const BADGES = { permission: ['!', '#f5b400', '#2a1f1a'], asking: ['?', '#4c8dff', '#fff'], waiting: ['•', '#3fb950', '#fff'], error: ['×', '#e5534b', '#fff'], review: ['?', '#e08a3c', '#fff'] }
const parts = (d) => !d ? { back: [], front: [], spin: [] } : Array.isArray(d) ? { back: [], front: d, spin: [] } : { back: d.back ?? [], front: d.front ?? [], spin: d.spin ?? [] }
const rect = ([x, y, w, h, f], cls = '') => `<rect${cls ? ` class="${cls}"` : ''} x="${x}" y="${y}" width="${w}" height="${h}" fill="${f}"/>`
let auraId = 0

function critter(o) {
  const body = BODY[o.color || 'teal'], ink = o.color === 'midnight' ? '#e8ecff' : '#2a1f1a', size = o.size || 48
  const ps = SLOTS.map((s) => parts(o[s] && DRAWINGS[s][o[s]]))
  const eyes = o.spent ? [[4, 6, 3, 1, ink], [9, 6, 3, 1, ink]]
    : o.tired ? [[4, 5, 3, 1, ink], [5, 6, 1, 1, ink], [9, 5, 3, 1, ink], [10, 6, 1, 1, ink]]
    : [[5, 4, 1, 2, ink], [10, 4, 1, 2, ink]]
  const b = BADGES[o.status]
  const id = `cr${++auraId}`
  const shoe = '#ff2a2a'
  const shape = `<g id="${id}">`
    + ps.flatMap((p) => p.back).map((p) => rect(p)).join('')
    + rect([3, 3, 10, 1, body]) + rect([2, 4, 12, 5, body]) + rect([3, 9, 10, 1, body]) + rect([0, 6, 2, 2, body]) + rect([14, 6, 2, 2, body])
    + eyes.map((p) => rect(p)).join('') + ps.flatMap((p) => p.front).map((p) => rect(p)).join('')
    + (ps.some((p) => p.spin.length) ? `<g class="cr-spin">${ps.flatMap((p) => p.spin).map((p) => rect(p)).join('')}</g>` : '')
    + `<g class="leg-a">${rect([4, 10, 2, 2, body])}${o.child ? rect([3, 10, 3, 2, shoe]) : ''}</g>`
    + `<g class="leg-b">${rect([10, 10, 2, 2, body])}${o.child ? rect([10, 10, 3, 2, shoe]) : ''}</g>`
    + '</g>'
  const aura = o.starred ? `<filter id="${id}a" x="-50%" y="-50%" width="200%" height="200%"><feMorphology in="SourceAlpha" operator="dilate" radius="1.5" result="thick"/><feGaussianBlur in="thick" stdDeviation="0.5" result="edge"/><feGaussianBlur in="thick" stdDeviation="1.8" result="glow"/><feMerge result="soft"><feMergeNode in="glow"/><feMergeNode in="edge"/></feMerge><feFlood flood-color="#ffc83d"/><feComposite in2="soft" operator="in"/></filter><use href="#${id}" class="cr-aura" filter="url(#${id}a)" shape-rendering="auto"/>` : ''
  return `<svg width="${size}" height="${size * 20 / 18}" viewBox="0 -6 18 20" overflow="visible" shape-rendering="crispEdges" class="cr${o.walk ? ' walk' : ''}" style="filter:saturate(${o.spent ? .5 : o.tired ? .7 : 1})" aria-hidden="true">`
    + aura + shape
    + (o.tired && !o.spent ? rect([14, 2, 1, 2, '#7cc4ff']) : '')
    + (o.spent ? '<text x="14" y="3" font-size="4" fill="#9aa">z</text>' : '')
    + (b ? `<rect x="13" y="0" width="5" height="5" rx="1" fill="${b[1]}" shape-rendering="auto"/><text x="15.5" y="4" font-size="4.2" font-weight="700" text-anchor="middle" fill="${b[2]}" font-family="system-ui">${b[0]}</text>` : '')
    + '</svg>'
}

// A random look, as an agent might pick with set_look.
function randomLook() {
  const pick = (a) => a[Math.floor(Math.random() * a.length)]
  const look = { color: pick(Object.keys(BODY)) }
  for (const s of SLOTS) if (Math.random() < (s === 'hat' ? .8 : .4)) look[s] = pick(Object.keys(DRAWINGS[s]))
  if (look.hat && look.hair && Math.random() < .7) delete look.hair
  return look
}

window.critter = critter
window.randomLook = randomLook
window.paintCritters = (root = document) => { for (const el of root.querySelectorAll('[data-critter]')) el.innerHTML = critter(JSON.parse(el.dataset.critter)) }
