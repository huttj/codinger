// The live demos of the landing page outside the reply (demo.js has the reply): the ⌘K
// palette, an artifact with comment mode and versions, the phone, workspaces with groups,
// sessions that work together, cost and estimates, and the crowd of critters.
{
const h = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const cr = (o) => window.critter(o)
const $ = (sel, root = document) => root.querySelector(sel)
const ICON = {
  bag: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18M16 10a4 4 0 0 1-8 0"/>',
  case: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
  home: '<path d="m3 10 9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>',
  snow: '<path d="M12 2v20M2 12h20M5 5l14 14M19 5 5 19"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"/>',
}
const svg = (name, size = 14, extra = '') => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${extra}>${ICON[name]}</svg>`
function toast(where, text, ms = 2400) {
  where.querySelector(':scope > .x-toast')?.remove()
  const t = document.createElement('div')
  t.className = 'x-toast'; t.textContent = text
  where.append(t); setTimeout(() => t.remove(), ms)
}

// ---- the ⌘K palette: it searches this page ------------------------------------------

const PAL_ITEMS = () => [
  ...[...document.querySelectorAll('section[id] h2, h3.sub[id]')].map((el) => ({ tab: 'Sections', title: el.firstChild.textContent.trim(), sub: 'Section of this page', go: `#${el.id || el.closest('section').id}` })),
  ...[...document.querySelectorAll('.new-card[href^="#"]:not([href="#"])')].map((el) => ({ tab: 'Sections', title: el.querySelector('b').firstChild.textContent.trim(), sub: el.querySelector(':scope > span').textContent, go: el.getAttribute('href') })),
  { tab: 'Sessions', title: 'Pricing page', sub: 'Launch · shop · has questions', go: '.hero-demo', look: { color: 'teal', hat: 'beret', held: 'pencil', status: 'asking' } },
  { tab: 'Sessions', title: 'Fix the build', sub: 'Launch · shop · working', go: '#workspaces', look: { color: 'moss', hat: 'hard-hat', face: 'smile' } },
  { tab: 'Sessions', title: 'Migrate to Postgres', sub: 'Backend · api · needs permission', go: '#workspaces', look: { color: 'grape', hat: 'wizard', eyewear: 'round-glasses', status: 'permission' } },
  { tab: 'Sessions', title: 'Screenshots', sub: 'Archived · helper of Pricing page', go: '#together', look: { color: 'ocean', hat: 'cap', child: true } },
  { tab: 'Artifacts', title: 'signups-by-plan', sub: 'v3 · Pricing page', go: '#artifacts' },
  { tab: 'Tasks', title: 'npm run dev', sub: 'shop · running · http://localhost:5173', go: '#sessions' },
  { tab: 'Files', title: 'src/pages/pricing.tsx', sub: 'Changed in this session', go: '#review' },
  { tab: 'Sections', title: 'Install', sub: 'Four commands, or let your agent do it', go: '#install' },
]
let pal = null
function openPalette() {
  if (pal) return pal.querySelector('input').focus()
  const items = PAL_ITEMS(), tabs = ['All', 'Sections', 'Sessions', 'Artifacts', 'Tasks', 'Files']
  let tab = 'All', sel = 0, shown = [], inList = false
  pal = document.createElement('div')
  pal.className = 'pal-back'
  pal.innerHTML = `<div class="pal" role="dialog" aria-label="Search"><input placeholder="Search this page, sessions, artifacts…" autocomplete="off">
    <div class="pal-tabs">${tabs.map((t) => `<button data-tab="${t}">${t}</button>`).join('')}</div><div class="pal-list"></div>
    <div class="pal-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>↵</kbd> open</span><span><kbd>←</kbd><kbd>→</kbd> change tab</span><span><kbd>esc</kbd> close</span></div></div>`
  document.body.append(pal)
  const input = $('input', pal), list = $('.pal-list', pal)
  const paint = () => {
    const q = input.value.trim().toLowerCase()
    shown = items.filter((i) => (tab === 'All' || i.tab === tab) && (!q || (i.title + ' ' + i.sub).toLowerCase().includes(q)))
    sel = Math.min(sel, Math.max(0, shown.length - 1))
    for (const b of pal.querySelectorAll('[data-tab]')) b.classList.toggle('on', b.dataset.tab === tab)
    list.innerHTML = shown.length ? shown.map((i, n) => `<button class="pal-row${n === sel ? ' on' : ''}" data-n="${n}">
      <span class="pal-ico">${i.look ? cr({ ...i.look, size: 18 }) : `<span class="pal-k">${i.tab[0]}</span>`}</span>
      <span class="pal-t"><b>${h(i.title)}</b><small>${h(i.sub)}</small></span><small class="pal-tab">${i.tab}</small></button>`).join('')
      : '<p class="pal-none">No match. Codinger also searches the files of the open session.</p>'
    list.querySelector('.on')?.scrollIntoView({ block: 'nearest' })
  }
  const go = (i) => {
    close()
    if (!i) return
    const el = i.go.startsWith('#') ? document.getElementById(i.go.slice(1)) : $(i.go)
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  const close = () => { pal?.remove(); pal = null }
  const move = (d) => {
    tab = tabs[(tabs.indexOf(tab) + d + tabs.length) % tabs.length]; sel = 0; paint()
    pal.querySelector('.pal-tabs .on').scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  input.addEventListener('input', () => { sel = 0; inList = false; paint() })
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { inList = true; sel = Math.min(sel + 1, shown.length - 1); paint(); e.preventDefault() }
    else if (e.key === 'ArrowUp') { if (!sel) inList = false; sel = Math.max(sel - 1, 0); paint(); e.preventDefault() }
    // As in the app: with text in the field, ← and → move the text cursor until ↓ goes into the list.
    else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && (inList || !input.value) && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) { inList = true; move(e.key === 'ArrowRight' ? 1 : -1); e.preventDefault() }
    else if (e.key === 'Enter') go(shown[sel])
    else if (e.key === 'Escape') close()
    else if (e.key === 'Tab') { move(e.shiftKey ? -1 : 1); e.preventDefault() }
  })
  pal.addEventListener('mousedown', (e) => { if (e.target === pal) close() })
  pal.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab]'); if (t) { tab = t.dataset.tab; sel = 0; paint(); input.focus() }
    const r = e.target.closest('.pal-row'); if (r) go(shown[+r.dataset.n])
  })
  paint(); input.focus()
}
window.openPalette = openPalette
addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); pal ? pal.remove() || (pal = null) : openPalette() } })
for (const el of document.querySelectorAll('[data-pal]')) el.addEventListener('click', (e) => { e.preventDefault(); openPalette() })
if (!/Mac|iPhone|iPad/.test(navigator.platform)) for (const k of document.querySelectorAll('.kbd-btn kbd')) k.textContent = 'Ctrl K'

// ---- an artifact: versions, comment mode, publish -----------------------------------

const art = document.getElementById('art-demo')
if (art) {
  const NAME = 'signups-by-plan'
  const MONTHS = ['Aug', 'Sep', 'Oct', 'Nov']
  const PLANS = [['Free', '#9aa3ad', [420, 510, 560, 610]], ['Team', '#4c8dff', [180, 240, 470, 520]], ['Pro', '#e08a3c', [60, 80, 150, 170]]]
  const total = (m) => PLANS.reduce((s, p) => s + p[2][m], 0)
  const VERSIONS = { 1: 'First chart: total signups', 2: 'Split by plan', 3: 'Launch note and totals' }
  let v = 3, mode = false, comments = [], starred = false, hover = null
  art.innerHTML = `<div class="art-bar"><b class="art-name">${NAME}</b><button class="art-icon art-star" aria-label="Star">${svg('star', 15)}</button><span class="x-grow"></span>
    <button class="art-btn art-cm" aria-pressed="false">${svg('chat', 14)} Comment</button>
    <span class="art-ver"><button class="art-btn art-vbtn">v3 ▾</button><div class="art-vlist" hidden></div></span>
    <button class="art-btn art-pub">${svg('globe', 14)} Publish</button></div>
    <div class="art-page" data-theme></div>
    <p class="art-hint">Turn on <b>Comment</b>, or tap <kbd>Option</kbd> with the pointer on the page. Then click a word, a bar or a number. Drag across words to comment on more than one.</p>`
  const page = $('.art-page', art), live = document.getElementById('art-live')
  const vbtn = $('.art-vbtn', art), vlist = $('.art-vlist', art)

  function draw() {
    const W = Math.max(260, page.clientWidth - 32), H = 190, pad = 28, bw = Math.min(56, (W - pad * 2) / MONTHS.length * .55)
    const max = 1400, y = (n) => H - 22 - (n / max) * (H - 40)
    const x = (m) => pad + (m + .5) * ((W - pad * 2) / MONTHS.length)
    let bars = ''
    MONTHS.forEach((mo, m) => {
      if (v === 1) bars += `<rect data-pid="bar-${mo.toLowerCase()}" data-label="${mo}: ${total(m).toLocaleString()} signups" x="${x(m) - bw / 2}" y="${y(total(m))}" width="${bw}" height="${H - 22 - y(total(m))}" rx="3" fill="#4c8dff"/>`
      else {
        let acc = 0
        for (const [plan, col, vals] of PLANS) {
          const top = y(acc + vals[m]), bot = y(acc)
          bars += `<rect data-pid="bar-${mo.toLowerCase()}-${plan.toLowerCase()}" data-label="${mo}, ${plan}: ${vals[m]} signups" x="${x(m) - bw / 2}" y="${top}" width="${bw}" height="${bot - top - 1}" fill="${col}"/>`
          acc += vals[m]
        }
      }
      bars += `<text data-pid="axis-${mo.toLowerCase()}" data-label="${mo}" x="${x(m)}" y="${H - 6}" text-anchor="middle" class="art-ax">${mo}</text>`
    })
    const grid = [0, 500, 1000].map((n) => `<line x1="${pad}" x2="${W - pad}" y1="${y(n)}" y2="${y(n)}" class="art-grid"/><text x="${pad - 6}" y="${y(n) + 4}" text-anchor="end" class="art-ax">${n ? n / 1000 + 'k' : 0}</text>`).join('')
    const note = v === 3 ? `<g data-pid="note-launch" data-label="Pricing page live, Oct 14"><line x1="${x(2) - bw / 2 - 8}" x2="${x(2) - bw / 2 - 8}" y1="18" y2="${H - 22}" stroke="var(--muted)" stroke-dasharray="3 3"/><text x="${x(2) - bw / 2 - 12}" y="26" text-anchor="end" class="art-note">Pricing page live →</text></g>` : ''
    const legend = v === 1 ? '' : `<div class="art-legend">${PLANS.map(([p, c]) => `<span data-pid="legend-${p.toLowerCase()}" data-label="${p}"><i style="background:${c}"></i>${p}</span>`).join('')}</div>`
    const team = PLANS[1][2].reduce((a, b) => a + b, 0), all = MONTHS.reduce((s, _, m) => s + total(m), 0)
    const stats = v === 3 ? `<div class="art-stats"><div data-pid="stat-total" data-label="Signups since August: ${all.toLocaleString()}"><small>Signups since August</small><b>${all.toLocaleString()}</b></div><div data-pid="stat-team" data-label="Team share: ${Math.round(team / all * 100)}%"><small>Team share</small><b>${Math.round(team / all * 100)}%</b></div><div data-pid="stat-growth" data-label="Growth in October: +42%"><small>Growth in October</small><b class="up">+42%</b></div></div>` : ''
    page.innerHTML = `<h4 data-pid="title">Signups by plan</h4><p class="art-sub" data-pid="subtitle">New accounts each month, ${v === 1 ? 'all plans' : 'by the plan they chose'}.</p>${stats}
      <svg class="art-chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${grid}${bars}${note}</svg>${legend}
      <div class="art-box" hidden></div>`
    paintCards()
  }
  const markOf = (t) => t?.closest?.('[data-pid]')
  // The word under the pointer, as a range, or null when the pointer is not on a word.
  function wordAt(x, y) {
    const c = document.caretPositionFromPoint?.(x, y), r0 = c ? null : document.caretRangeFromPoint?.(x, y)
    const node = c ? c.offsetNode : r0?.startContainer, at = c ? c.offset : r0?.startOffset
    if (!node || node.nodeType !== 3 || !page.contains(node) || node.parentElement.closest('.art-card')) return null
    const s = node.data, w = /[\p{L}\p{N}%$+.,'’-]/u
    let a = at, b = at
    while (a > 0 && w.test(s[a - 1])) a--
    while (b < s.length && w.test(s[b])) b++
    while (b > a && /[.,]/.test(s[b - 1])) b--
    if (b - a < 1) return null
    const range = document.createRange(); range.setStart(node, a); range.setEnd(node, b)
    const r = range.getBoundingClientRect()
    return x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1 ? range : null
  }
  const paintWord = (range) => { if (!window.CSS?.highlights) return; if (range) CSS.highlights.set('art-word', new Highlight(range)); else CSS.highlights.delete('art-word') }
  const box = () => $('.art-box', page)
  function showBox(el) {
    const b = box(); if (!b) return
    if (!el || !mode) { b.hidden = true; return }
    const r = el.getBoundingClientRect(), p = page.getBoundingClientRect()
    Object.assign(b.style, { left: `${r.left - p.left - 3}px`, top: `${r.top - p.top - 3}px`, width: `${r.width + 6}px`, height: `${r.height + 6}px` })
    b.hidden = false
  }
  function setMode(on) {
    mode = on
    art.classList.toggle('commenting', on)
    $('.art-cm', art).setAttribute('aria-pressed', on)
    if (!on) showBox(null)
  }
  // Only the comment you write in is open; the others are numbered pins on their part of the page.
  let active = null
  function addComment(where, label, kind) {
    const c = { v, where, label, kind, text: '', id: Math.random().toString(36).slice(2, 7) }
    comments = comments.filter((x) => x.text.trim())
    comments.push(c)
    active = c
    paintCards()
  }
  function paintCards() {
    page.querySelectorAll('.art-card, .art-pin').forEach((x) => x.remove())
    page.querySelectorAll('.art-hl').forEach((x) => x.classList.remove('art-hl'))
    const p = page.getBoundingClientRect()
    comments.filter((c) => c.v === v).forEach((c, i) => {
      const el = page.querySelector(`[data-pid="${c.where}"]`)
      if (el) el.classList.add('art-hl')
      const r = (el ?? page).getBoundingClientRect()
      if (c !== active) {
        const pin = document.createElement('button')
        pin.className = 'art-pin'; pin.textContent = i + 1; pin.setAttribute('aria-label', `Comment ${i + 1}`)
        pin.style.left = `${Math.min(r.right - p.left - 8, page.clientWidth - 22)}px`; pin.style.top = `${Math.max(2, r.top - p.top - 10)}px`
        pin.addEventListener('click', (e) => { e.stopPropagation(); active = c; paintCards() })
        page.append(pin)
        return
      }
      const card = document.createElement('div')
      card.className = 'art-card'
      card.innerHTML = `<div class="art-card-q">${h(c.label)}</div><textarea rows="1" placeholder="Comment">${h(c.text)}</textarea><button class="art-x" aria-label="Discard">✕</button>`
      card.style.top = `${r.bottom - p.top + 6}px`
      card.style.left = `${Math.min(Math.max(8, r.left - p.left), page.clientWidth - 230)}px`
      page.append(card)
      const ta = $('textarea', card)
      ta.addEventListener('input', () => { c.text = ta.value; paintLive() })
      ta.addEventListener('blur', () => setTimeout(() => {
        if (card.contains(document.activeElement) || active !== c) return
        if (!c.text.trim()) return drop(c)
        active = null; paintCards()
      }, 150))
      $('.art-x', card).addEventListener('click', () => drop(c))
      ta.focus()
    })
    paintLive()
  }
  function drop(c) {
    comments = comments.filter((x) => x !== c)
    if (active === c) active = null
    paintCards()
  }
  function paintLive() {
    const done = comments.filter((c) => c.text.trim())
    live.textContent = done.length ? done.map((c) => `> [artifact ${NAME}@${c.v}, ${c.kind} ${c.where}] ${c.label}\n\n${c.text.trim()}`).join('\n\n')
      : 'Nothing yet. Turn on Comment and click a part of the chart.'
  }
  function paintVersions() {
    vbtn.textContent = `v${v} ▾`
    vlist.innerHTML = [3, 2, 1].map((n) => `<button data-v="${n}" class="${n === v ? 'on' : ''}"><b>v${n}</b><span>${VERSIONS[n]}</span><small>Pricing page · ${['', '41m', '18m', '2m'][n]} ago</small></button>`).join('')
  }
  page.addEventListener('pointermove', (e) => {
    if (!mode) return
    const m = markOf(e.target)
    if (m !== hover) { hover = m; showBox(m) }
    const word = e.buttons ? null : wordAt(e.clientX, e.clientY)
    paintWord(word); box()?.classList.toggle('faint', !!word)
  })
  page.addEventListener('pointerleave', () => { hover = null; showBox(null); paintWord(null) })
  page.addEventListener('click', (e) => {
    if (!mode || e.target.closest('.art-card, .art-pin')) return
    if (!getSelection().isCollapsed) return
    const word = wordAt(e.clientX, e.clientY), m = markOf(word ? word.startContainer.parentElement : e.target)
    if (!m) return
    paintWord(null)
    if (word) return addComment(m.dataset.pid, word.toString(), 'text in')
    const open = comments.find((c) => c.v === v && c.where === m.dataset.pid && c.kind === 'element')
    if (open) { active = open; return paintCards() }
    addComment(m.dataset.pid, m.dataset.label ?? m.textContent.trim(), 'element')
  })
  page.addEventListener('mouseup', () => setTimeout(() => {
    const s = getSelection()
    if (s.isCollapsed || !page.contains(s.anchorNode) || !(mode || altDown)) return
    const text = s.toString().trim(), m = markOf(s.anchorNode.parentElement)
    if (text.length < 2 || !m) return
    s.removeAllRanges()
    addComment(m.dataset.pid, text, 'text in')
  }, 0))
  let altDown = false, altUsed = false, over = false
  art.addEventListener('pointerenter', () => { over = true }); art.addEventListener('pointerleave', () => { over = false })
  addEventListener('keydown', (e) => { if (e.key === 'Alt') { altDown = true; altUsed = false } else altUsed = true })
  addEventListener('keyup', (e) => { if (e.key === 'Alt') { altDown = false; if (!altUsed && over) setMode(!mode) } })
  $('.art-cm', art).addEventListener('click', () => setMode(!mode))
  $('.art-star', art).addEventListener('click', (e) => { starred = !starred; e.currentTarget.classList.toggle('on', starred) })
  vbtn.addEventListener('click', () => { vlist.hidden = !vlist.hidden })
  vlist.addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (!b) return; v = +b.dataset.v; vlist.hidden = true; paintVersions(); draw() })
  document.addEventListener('mousedown', (e) => { if (!e.target.closest('.art-ver')) vlist.hidden = true })
  $('.art-pub', art).addEventListener('click', (e) => {
    const btn = e.currentTarget
    if (btn.disabled) return
    btn.disabled = true
    const t = document.createElement('div')
    t.className = 'art-pubtoast'
    t.innerHTML = '<span></span><i><b></b></i>'
    art.append(t)
    const steps = ['Reading the page on Prolifica…', 'Uploading index.html', 'Uploading data/signups.csv', `Published v${v} on Prolifica`]
    steps.forEach((s, i) => setTimeout(() => { $('span', t).textContent = s; $('b', t).style.width = `${(i + 1) / steps.length * 100}%` }, i * 650))
    setTimeout(() => { t.classList.add('out'); btn.disabled = false }, steps.length * 650 + 1400)
    setTimeout(() => t.remove(), steps.length * 650 + 1800)
  })
  paintVersions(); draw()
  new ResizeObserver(() => draw()).observe(art)
}

// ---- the phone ------------------------------------------------------------------------

const phone = document.getElementById('phone-demo')
if (phone) {
  const ME = { color: 'teal', hat: 'beret', held: 'pencil' }
  const MACHINES = [
    ['MacBook Pro', [[{ ...ME, status: 'asking' }, 'Pricing page', 'shop · 1m'], [{ color: 'moss', hat: 'hard-hat', face: 'smile', walk: true }, 'Fix the build', 'shop · now'], [{ color: 'gold', face: 'moustache', neck: 'bowtie', status: 'waiting' }, 'Rate limits', 'api · 4m']]],
    ['Studio', [[{ color: 'grape', hat: 'wizard', eyewear: 'round-glasses', walk: true }, 'Render the video', 'film · now'], [{ color: 'slate', hat: 'headphones', held: 'coffee', tired: true }, 'Long refactor', 'api · 2h']]],
  ]
  let stage = 'lock', pick = null
  const time = () => new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M/i, '')
  function render() {
    phone.innerHTML = `<div class="ph-screen">
      <div class="ph-status"><span>${time()}</span><span class="ph-notch"></span><span>●●● ▮</span></div>
      <div class="ph-lock"${stage === 'lock' ? '' : ' hidden'}><div class="ph-clock">${time()}</div><div class="ph-date">${new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</div>
        <button class="ph-note" hidden><span class="ph-app">${cr({ ...ME, size: 26 })}</span><span><b>Pricing page</b><small>now</small><span>Where should the page go? /pricing · /plans</span></span></button></div>
      <div class="ph-app-view"${stage === 'lock' ? ' hidden' : ''}>
        <div class="ph-head"><button class="ph-menu" aria-label="Sessions">☰</button><span class="ph-cr">${cr({ ...ME, status: stage === 'done' ? 'waiting' : stage === 'working' ? undefined : 'asking', walk: stage === 'working', size: 22 })}</span><span><b>Pricing page</b><small>${stage === 'working' ? 'working' : stage === 'done' ? 'your turn' : 'has questions'} · shop</small></span></div>
        <div class="ph-body">
          <div class="ph-answer">Yes. The page builds and the tests pass. I left the annual plan out.</div>
          <div class="ph-ask"><div>Where should the page go?</div><div class="ph-chips"><button data-pick="/pricing" class="${pick === '/pricing' ? 'on' : ''}">/pricing</button><button data-pick="/plans" class="${pick === '/plans' ? 'on' : ''}">/plans</button></div></div>
          ${stage === 'working' || stage === 'done' ? `<div class="ph-user">Answer: ${pick}</div>` : ''}
          ${stage === 'done' ? `<div class="ph-answer">Done. The page is at <code>${pick}</code>, and the link in the header goes there.</div>` : ''}
        </div>
        <div class="ph-comp"><span>${pick && stage === 'session' ? '1 answer' : 'Message'}</span><button class="ph-send"${pick && stage === 'session' ? '' : ' disabled'}>Send</button></div>
        <div class="ph-drawer"><div class="ph-drawer-in">${MACHINES.map(([m, list]) => `<div class="ph-mach">${m}<span>+</span></div>${list.map(([look, t, sub]) => `<div class="ph-row${t === 'Pricing page' ? ' on' : ''}">${cr({ ...look, size: 20 })}<span><b>${t}</b><small>${sub}</small></span></div>`).join('')}`).join('')}</div></div>
        <div class="ph-edge"></div>
      </div>
      <div class="ph-bar"></div></div>`
  }
  function notify() {
    if (stage !== 'lock') return
    const n = $('.ph-note', phone)
    n.hidden = false; n.classList.add('in')
  }
  function openDrawer(frac) {
    const d = $('.ph-drawer', phone), inner = $('.ph-drawer-in', phone)
    d.classList.toggle('open', frac > 0)
    inner.style.transform = `translateX(${(frac - 1) * 100}%)`
    d.style.background = `rgba(0,0,0,${.35 * frac})`
  }
  phone.addEventListener('click', (e) => {
    if (e.target.closest('.ph-note')) { stage = 'session'; render() }
    else if (e.target.closest('[data-pick]')) { if (stage === 'session') { pick = e.target.closest('[data-pick]').dataset.pick; render() } }
    else if (e.target.closest('.ph-send')) { stage = 'working'; render(); setTimeout(() => { if (stage === 'working') { stage = 'done'; render() } }, 1800) }
    else if (e.target.closest('.ph-menu')) openDrawer(1)
    else if (e.target.closest('.ph-row') && !e.target.closest('.ph-row.on')) { openDrawer(0); toast(phone, 'This demo has one live session.') }
    else if (e.target.closest('.ph-drawer') && !e.target.closest('.ph-drawer-in')) openDrawer(0)
  })
  // A swipe from the left edge pulls the sessions out under the finger.
  phone.addEventListener('pointerdown', (e) => {
    const edge = e.target.closest('.ph-edge'), d = $('.ph-drawer.open', phone)
    if (!edge && !(d && e.target.closest('.ph-drawer-in'))) return
    const w = $('.ph-screen', phone).clientWidth * .82, x0 = e.clientX, open0 = d ? 1 : 0
    let frac = open0
    const inner = $('.ph-drawer-in', phone)
    inner.style.transition = 'none'
    const move = (ev) => { frac = Math.min(1, Math.max(0, open0 + (ev.clientX - x0) / w)); openDrawer(frac) }
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); inner.style.transition = ''; openDrawer(frac > (open0 ? .66 : .33) ? 1 : 0) }
    addEventListener('pointermove', move); addEventListener('pointerup', up)
  })
  const ctl = document.createElement('div')
  ctl.className = 'ph-ctl'
  ctl.innerHTML = '<button class="btn small" data-ph="push">Send a push</button><button class="btn small ghost" data-ph="reset">Start over</button>'
  phone.after(ctl)
  ctl.addEventListener('click', (e) => {
    const a = e.target.closest('[data-ph]')?.dataset.ph
    if (a === 'reset') { stage = 'lock'; pick = null; render(); setTimeout(notify, 600) }
    if (a === 'push') { if (stage !== 'lock') { stage = 'lock'; pick = null; render() } setTimeout(notify, 150) }
  })
  render()
  new IntersectionObserver((es, io) => { if (es[0].isIntersecting) { setTimeout(notify, 900); io.disconnect() } }, { threshold: .6 }).observe(phone)
}

// ---- workspaces and groups --------------------------------------------------------------

const ws = document.getElementById('ws-demo')
if (ws) {
  const S = (title, folder, ago, look, o = {}) => ({ title, folder, ago, look, ...o })
  const W = {
    shop: { name: 'Shop', icon: 'bag', groups: [
      { name: 'Launch', items: [S('Pricing page', 'shop', '1m', { color: 'teal', hat: 'beret', held: 'pencil', status: 'asking' }, { star: true }), S('Fix the build', 'shop', 'now', { color: 'moss', hat: 'hard-hat', face: 'smile', walk: true }), S('Pricing copy', 'shop', 'now', { color: 'bubblegum', hair: 'bun', held: 'flower', child: true })] },
      { name: 'Backend', items: [S('Migrate to Postgres', 'api', '2m', { color: 'grape', hat: 'wizard', eyewear: 'round-glasses', status: 'permission' }), S('Rate limits', 'api', '4m', { color: 'gold', face: 'moustache', neck: 'bowtie', status: 'waiting' }), S('Long refactor', 'api', '2h', { color: 'slate', hat: 'headphones', held: 'coffee', tired: true }, { cold: true })] },
    ] },
    acme: { name: 'Client: Acme', icon: 'case', groups: [
      { name: 'Audit', items: [S('Security review', 'acme-api', '12m', { color: 'midnight', hat: 'pirate', eyewear: 'monocle' }), S('Load tests', 'acme-api', '1h', { color: 'tangerine', hat: 'propeller', walk: true })] },
      { name: 'Reports', items: [S('Weekly report', 'acme-docs', '3h', { color: 'ocean', hair: 'curly', neck: 'tie', status: 'waiting' }, { cold: true })] },
    ] },
    home: { name: 'Home', icon: 'home', groups: [
      { name: 'Projects', items: [S('Garden planner', 'garden', '1d', { color: 'moss', hat: 'flower', face: 'freckles' }, { cold: true }), S('Recipe scraper', 'recipes', '5m', { color: 'tangerine', hat: 'chef', held: 'coffee', walk: true })] },
    ] },
  }
  let cur = 'shop', open = false, log = 'Drag a critter onto another group.'
  const count = (k) => W[k].groups.reduce((n, g) => n + g.items.length, 0)
  function render() {
    const w = W[cur]
    ws.innerHTML = `<div class="ws-side">
      <div class="ws-top"><button class="ws-sel">${svg(w.icon)} ${w.name} <span class="d-caret">▾</span></button>
        <div class="ws-list"${open ? '' : ' hidden'}>${Object.entries(W).map(([k, x]) => `<button data-ws="${k}" class="${k === cur ? 'on' : ''}">${svg(x.icon)} ${x.name}<small>${count(k)}</small></button>`).join('')}</div></div>
      ${w.groups.map((g, gi) => `<div class="ws-group" data-g="${gi}"><div class="ws-ghead">${h(g.name)} <small>${g.items.length}</small></div>
        ${[...g.items].sort((a, b) => (b.star ? 1 : 0) - (a.star ? 1 : 0)).map((s) => `<div class="ws-row" data-t="${h(s.title)}"><span class="ws-cr" title="">${cr({ ...s.look, starred: s.star, size: 24 })}</span>
          <span class="ws-txt"><b>${h(s.title)}</b><small>${s.folder} · ${s.ago}${s.cold ? ` <span class="ws-snow">${svg('snow', 10, 'stroke-width="2.6"')}</span>` : ''}</small></span>
          <button class="ws-star${s.star ? ' on' : ''}" aria-label="Star">${svg('star', 14)}</button></div>`).join('')}</div>`).join('')}
      <div class="ws-group ws-new" data-g="new"><div class="ws-ghead">+ New group</div></div>
    </div><div class="ws-help"><p class="ws-log">${h(log)}</p><ul>
      <li>Open <b>${w.name} ▾</b> and pick another workspace.</li>
      <li>Drag <b>Rate limits</b> onto <b>Launch</b>.</li>
      <li>Drag a critter onto <b>+ New group</b>.</li>
      <li>Click the star of <b>Fix the build</b>.</li></ul></div>`
  }
  const find = (t) => { for (const g of W[cur].groups) { const i = g.items.findIndex((s) => s.title === t); if (i >= 0) return [g, i] } }
  ws.addEventListener('click', (e) => {
    if (e.target.closest('.ws-sel')) { open = !open; render() }
    else if (e.target.closest('[data-ws]')) { cur = e.target.closest('[data-ws]').dataset.ws; open = false; log = `Workspace ${W[cur].name}: ${count(cur)} sessions.`; render() }
    else if (e.target.closest('.ws-star')) { const [g, i] = find(e.target.closest('.ws-row').dataset.t); g.items[i].star = !g.items[i].star; log = g.items[i].star ? `Starred ${g.items[i].title}. It comes first in ${g.name}.` : `Took the star off ${g.items[i].title}.`; render() }
  })
  document.addEventListener('mousedown', (e) => { if (open && !e.target.closest('.ws-top')) { open = false; render() } })
  ws.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('.ws-cr')
    if (!handle) return
    e.preventDefault()
    const row = handle.closest('.ws-row'), [g0, i0] = find(row.dataset.t), s = g0.items[i0]
    const ghost = document.createElement('div')
    ghost.className = 'ws-ghost'; ghost.innerHTML = cr({ ...s.look, walk: true, size: 34 })
    document.body.append(ghost)
    row.classList.add('dragging')
    let target = null
    const move = (ev) => {
      ghost.style.left = `${ev.clientX}px`; ghost.style.top = `${ev.clientY}px`
      ghost.hidden = true
      const t = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.ws-group')
      ghost.hidden = false
      if (t !== target) { target?.classList.remove('drop'); target = t; target?.classList.add('drop') }
    }
    const up = () => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); ghost.remove()
      if (target) {
        const gi = target.dataset.g
        let g = gi === 'new' ? null : W[cur].groups[+gi]
        if (gi === 'new') { g = { name: `Group ${W[cur].groups.length + 1}`, items: [] }; W[cur].groups.push(g) }
        if (g !== g0) { g0.items.splice(i0, 1); g.items.unshift(s); log = `Moved ${s.title} to ${g.name}.` }
        if (!g0.items.length) W[cur].groups.splice(W[cur].groups.indexOf(g0), 1)
      }
      render()
    }
    move(e)
    addEventListener('pointermove', move); addEventListener('pointerup', up)
  })
  render()
}

// ---- sessions that work together ----------------------------------------------------

const tg = document.getElementById('together-demo')
if (tg) {
  const PARENT = { color: 'teal', hat: 'beret', held: 'pencil' }
  let kids, msg, extra
  const reset = () => {
    kids = [{ title: 'Pricing copy', look: { color: 'bubblegum', hair: 'bun', held: 'flower' }, st: 'working', line: 'Writes the plan blurbs' },
      { title: 'Screenshots', look: { color: 'ocean', hat: 'cap', eyewear: 'goggles' }, st: 'archived', line: 'Archived yesterday' }]
    msg = 'wait'; extra = 0
  }
  reset()
  const JOBS = ['Check the links', 'Write the changelog', 'Test on Safari', 'Compress the images']
  function render() {
    tg.innerHTML = `<div class="tg-tree">
      <div class="tg-node parent">${cr({ ...PARENT, status: msg === 'wait' ? 'asking' : undefined, size: 34 })}<span><b>Pricing page</b><small>parent</small></span></div>
      <div class="tg-kids">${kids.map((k) => `<div class="tg-node ${k.st}">${cr({ ...k.look, child: true, walk: k.st === 'working', size: 28 })}<span><b>${h(k.title)}</b><small>${h(k.line)}</small></span></div>`).join('')}
        <button class="tg-spawn">+ Start a helper</button></div></div>
      <div class="tg-msg st-${msg}">
        ${msg === 'wait' ? `<div class="tg-msg-head">${cr({ ...PARENT, size: 18 })}<b>Pricing page</b> → <b>Screenshots</b> <span class="tg-why">archived · waits for your yes</span></div>
          <div class="tg-msg-body">Take new screenshots of <code>/plans</code> at 390 px and 1280 px wide, and put them in <code>shots/</code>.</div>
          <input class="tg-note" placeholder="Note for the agent (optional)">
          <div class="tg-btns"><button class="btn small ghost" data-tg="no">Do not send</button><button class="btn small" data-tg="yes">Send</button></div>`
        : msg === 'sent' ? '<div class="tg-msg-head">Sent. <b>Screenshots</b> left the archive and works on it.</div>'
        : msg === 'replied' ? '<div class="tg-msg-head"><b>Screenshots</b> replied to <b>Pricing page</b>:</div><div class="tg-msg-body">Done: <code>shots/plans-390.png</code> and <code>shots/plans-1280.png</code>.</div><button class="btn small ghost" data-tg="reset">Start over</button>'
        : `<div class="tg-msg-head">Not sent. Pricing page gets your note${tg.querySelector('.tg-note')?.value ? '' : ''}.</div><button class="btn small ghost" data-tg="reset">Start over</button>`}
      </div>`
  }
  tg.addEventListener('click', (e) => {
    const a = e.target.closest('[data-tg]')?.dataset.tg
    if (a === 'yes') { msg = 'sent'; const k = kids.find((x) => x.title === 'Screenshots'); k.st = 'working'; k.line = 'Takes the screenshots'; render(); setTimeout(() => { msg = 'replied'; k.st = 'idle'; k.line = 'Done · 2 files'; render() }, 2200) }
    else if (a === 'no') { msg = 'declined'; render() }
    else if (a === 'reset') { reset(); render() }
    else if (e.target.closest('.tg-spawn')) {
      if (kids.length >= 5) return toast(tg, 'A parent can have only so many helpers at a time. Archive one first.')
      kids.push({ title: JOBS[extra++ % JOBS.length], look: window.randomLook(), st: 'working', line: 'Started just now' }); render()
    }
  })
  render()
}

// ---- cost and estimates -----------------------------------------------------------------

const cost = document.getElementById('cost-demo')
if (cost) {
  let seed = 7
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const DAYS = 30
  const day = (i) => { const d = new Date(); d.setDate(d.getDate() - (DAYS - 1 - i)); return d }
  const SERIES = [
    { name: 'MacBook Pro', color: '#4c8dff', on: true, vals: Array.from({ length: DAYS }, (_, i) => +(14 + 10 * Math.sin(i / 3) + rnd() * 16 + (i % 7 > 4 ? -10 : 0)).toFixed(2)) },
    { name: 'Studio', color: '#e08a3c', on: true, vals: Array.from({ length: DAYS }, (_, i) => +(Math.max(0, 6 + rnd() * 12 + (i > 18 ? 8 : 0) + (i % 7 > 4 ? -6 : 0))).toFixed(2)) },
  ]
  SERIES.forEach((s) => { s.vals = s.vals.map((x) => Math.max(1, x)) })
  const EST = [
    ['Pricing page', '25 min · $4.10', '7 min · $1.62', .28],
    ['Migrate to Postgres', '2 h · $18.00', '41 min · $9.40', .34],
    ['Fix the flaky test', '10 min · $1.20', '14 min · $1.95', 1.4],
    ['Rate limits', '40 min · $6.00', 'open', null],
  ]
  cost.innerHTML = `<div class="cost-chart"><div class="cost-bar"><b>Cost each day</b><span class="x-grow"></span>${SERIES.map((s, i) => `<button class="cost-tog on" data-s="${i}"><i style="background:${s.color}"></i>${s.name}</button>`).join('')}</div>
      <div class="cost-plot"><svg></svg><div class="cost-tip" hidden></div></div><small class="d-muted">Example data, at API prices</small></div>
    <div class="cost-side">
      <div class="cost-limits"><b>Plan limits</b><div><span>5-hour</span><i><b style="width:32%"></b></i><small>32%</small></div><div><span>Week</span><i><b style="width:58%"></b></i><small>58%</small></div></div>
      <div class="cost-est"><b>Estimates and what the work took</b>${EST.map(([t, e, a, r]) => `<div class="cost-row"><span>${t}</span><small>${e}</small><small class="${r == null ? 'open' : 'took'}">${r == null ? 'still open' : 'took ' + a}</small><em class="${r == null ? '' : r <= 1 ? 'good' : 'over'}">${r == null ? '…' : r + '×'}</em></div>`).join('')}
      <p class="d-muted">Agents learn from the ratios: the next estimate takes them into account.</p></div>
    </div>`
  const plot = $('.cost-plot', cost), tip = $('.cost-tip', cost)
  function draw() {
    const W = plot.clientWidth, H = 250, L = 34, B = 22, T = 8
    const shown = SERIES.filter((s) => s.on)
    const max = Math.max(10, ...shown.flatMap((s) => s.vals)) * 1.1
    const x = (i) => L + i * (W - L - 8) / (DAYS - 1), y = (v) => T + (H - T - B) * (1 - v / max)
    const ticks = [0, max / 2, max].map((v) => `<line x1="${L}" x2="${W - 8}" y1="${y(v)}" y2="${y(v)}" class="art-grid"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end" class="art-ax">$${Math.round(v)}</text>`).join('')
    const dates = [0, 10, 20, 29].map((i) => `<text x="${x(i)}" y="${H - 5}" text-anchor="${i === 29 ? 'end' : i ? 'middle' : 'start'}" class="art-ax">${day(i).toLocaleDateString([], { month: 'short', day: 'numeric' })}</text>`).join('')
    const lines = shown.map((s) => `<path d="${s.vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round"/>`).join('')
    $('svg', plot).outerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${ticks}${dates}${lines}<line class="cost-x" y1="${T}" y2="${H - B}" visibility="hidden"/>${shown.map((s, k) => `<circle class="cost-dot" data-k="${k}" r="4" fill="${s.color}" visibility="hidden"/>`).join('')}</svg>`
    const svgEl = $('svg', plot)
    svgEl.onpointermove = (e) => {
      const r = svgEl.getBoundingClientRect(), i = Math.round((e.clientX - r.left - L) / ((W - L - 8) / (DAYS - 1)))
      if (i < 0 || i >= DAYS) return
      const xl = $('.cost-x', svgEl); xl.setAttribute('x1', x(i)); xl.setAttribute('x2', x(i)); xl.setAttribute('visibility', 'visible')
      shown.forEach((s, k) => { const c = svgEl.querySelector(`[data-k="${k}"]`); c.setAttribute('cx', x(i)); c.setAttribute('cy', y(s.vals[i])); c.setAttribute('visibility', 'visible') })
      tip.hidden = false
      tip.innerHTML = `<b>${day(i).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}</b>${shown.map((s) => `<span><i style="background:${s.color}"></i>${s.name}<em>$${s.vals[i].toFixed(2)}</em></span>`).join('')}${shown.length > 1 ? `<span>Total<em>$${shown.reduce((n, s) => n + s.vals[i], 0).toFixed(2)}</em></span>` : ''}`
      const tx = x(i) + 12 + tip.offsetWidth > W ? x(i) - 12 - tip.offsetWidth : x(i) + 12
      tip.style.left = `${tx}px`; tip.style.top = '8px'
    }
    svgEl.onpointerleave = () => { tip.hidden = true; svgEl.querySelectorAll('.cost-x, .cost-dot').forEach((n) => n.setAttribute('visibility', 'hidden')) }
  }
  cost.addEventListener('click', (e) => {
    const b = e.target.closest('.cost-tog'); if (!b) return
    const s = SERIES[+b.dataset.s]
    if (s.on && SERIES.filter((x) => x.on).length === 1) return
    s.on = !s.on; b.classList.toggle('on', s.on); draw()
  })
  draw()
  new ResizeObserver(() => draw()).observe(plot)
}

// ---- the crowd: click a critter for another look -----------------------------------------

const crowd = document.getElementById('crowd')
if (crowd) {
  const CROWD = [
    { color: 'teal', hat: 'top-hat', neck: 'bowtie', held: 'wand' },
    { color: 'ocean', hat: 'beret', held: 'pencil', starred: true },
    { color: 'moss', hat: 'hard-hat', face: 'smile', walk: true },
    { color: 'grape', hat: 'wizard', eyewear: 'round-glasses' },
    { color: 'bubblegum', hair: 'pigtails', face: 'blush', held: 'balloon', child: true },
    { color: 'gold', hat: 'crown', neck: 'cape', held: 'flag' },
    { color: 'slate', hat: 'headphones', eyewear: 'shades', held: 'coffee' },
    { color: 'midnight', hat: 'viking', face: 'moustache', held: 'lightsaber' },
    { color: 'tangerine', hat: 'propeller', eyewear: 'goggles', neck: 'scarf', walk: true },
    { color: 'moss', hat: 'santa', face: 'beard', held: 'umbrella' },
    { color: 'ocean', hair: 'mohawk', eyewear: '3d-glasses', neck: 'gold-chain' },
    { color: 'grape', hat: 'flower', face: 'freckles', neck: 'lei' },
  ]
  crowd.innerHTML = CROWD.map((o, i) => `<button class="crowd-one" data-i="${i}" aria-label="Another look">${cr({ ...o, size: 54 })}</button>`).join('')
  crowd.addEventListener('click', (e) => {
    const b = e.target.closest('.crowd-one'); if (!b) return
    const o = CROWD[+b.dataset.i]
    CROWD[+b.dataset.i] = { ...window.randomLook(), walk: o.walk, starred: o.starred, child: o.child }
    b.innerHTML = cr({ ...CROWD[+b.dataset.i], size: 54 })
    b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop')
  })
}

window.paintCritters()
}
