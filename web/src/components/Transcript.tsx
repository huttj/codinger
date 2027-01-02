import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { AgentActivity, Anchor, Block, Event, ImageRef, Part, Task } from '../../../shared/types.ts'
import { addDraft, api, changed, draftsOf, media, removeDraft, rewind, sendAsksOf, sentEventsOf, setPanel, state, streamKey, uid, useKey, useStore, here, idFrom, cwdOf, machineOf, phone, loadingEarlier, transcripts } from '../store.ts'
import { HoldCard, HoldDone, ReadDone, RemoteHold, StartCard, AppAsk, ChromeCard, EncryptionAsk, heldIdOf } from './HoldCard.tsx'
import { mediaKind } from '../../../shared/media.ts'
import { anchorFromRange, keepPicked, passageQuote, rangesFor, setHighlights } from '../anchoring.ts'
import { IconText } from './IconText.tsx'
import { critterUrl } from '../critterIcon.tsx'
import { holdKeyboard, kTokens, linkText, renderInline, renderMd, renderText } from '../util.ts'
import { AssistantMessage, type Reaction } from './AssistantMessage.tsx'
import { focusField, RichInput, Thumbs } from './Inputs.tsx'
import { foldItems, revealItem, trackItems, type TrackedItem } from '../items.ts'
import { itemsOf, segmentsOf, type Segment } from '../../../shared/blocks.ts'
import { isReaction } from '../emoji.ts'
import { ARTIFACT_QUOTE_WORDS, splitQuote } from '../../../shared/asks.ts'
import { highlight, langOfPath } from '../highlight.ts'
import { CARD_W, GUTTER_GAP, Margin, focusPassage, rangesOfNote } from './Margin.tsx'
import { StateMark, TasksDialog, lastDraw, stateLabel } from './TasksDialog.tsx'
import { cacheOf, minutes, moneyLong } from '../cache.ts'
import { BoardIcon } from './BoardIcons.tsx'
import { BOARD_PATH } from '../../../shared/board.ts'
import { AgentsIcon, MailIcon, BlockIcon, CheckIcon, ChevronIcon, DashIcon, XIcon, FileIcon, GlobeIcon, ListIcon, PencilIcon, SearchIcon, OpenIcon, TerminalIcon, TimerIcon, ToolIcon, TrashIcon } from './Icons.tsx'
import { shortPath } from './DirPicker.tsx'
import { ArtifactIcon, ArtifactLine, SHOW_ARTIFACT, showArtifactIn } from './Artifacts.tsx'
import { ToSession } from './ToSession.tsx'
import { revealArtifactNote } from './ArtifactNotes.tsx'
import { MediaLine, SHOW_FILE } from './MediaLine.tsx'
import { FileChip, WithPastes } from './Paste.tsx'
import { openFile } from './FileBrowser.tsx'
import { baseName } from './FileView.tsx'
import { PROVIDER_NAMES } from '../../../shared/providers.ts'

type PermEvent = Extract<Event, { t: 'permission' }>
type Folded = {
  results: Map<string, Extract<Event, { t: 'tool_result' }>>
  resolved: Map<string, string>
  items: Map<string, TrackedItem>     // questions and items to consider, by "<msg>:<id>"
  sent: Map<string, Anchor[]>
  reacts: Map<string, Reaction[]>    // reactions sent, by message
  permOf: Map<string, PermEvent>     // tool_use id → its approval request
  linked: Set<string>                // approval requests shown on their tool line
  held: Set<string>                  // messages sent with send_message that waited for your OK
}

const inputKey = (input: unknown) => JSON.stringify(input ?? null)

function fold(events: Event[]): Folded {
  const f: Folded = { results: new Map(), resolved: new Map(), items: new Map(), sent: new Map(), reacts: new Map(), permOf: new Map(), linked: new Set(), held: new Set() }
  const uses: { id: string; name: string; key: string }[] = []
  for (const e of events) {
    if (e.t === 'tool_result') { f.results.set(e.toolUseId, e); const h = heldIdOf(e.text); if (h) f.held.add(h) }
    else if (e.t === 'permission_resolved') f.resolved.set(e.requestId, e.resolution)
    else if (e.t === 'assistant') { for (const b of e.blocks) if (b.type === 'tool_use') uses.push({ id: b.id, name: b.name, key: inputKey(b.input) }) }
    else if (e.t === 'permission') {
      // Older logs lack toolUseId. A request is for a tool that is still waiting:
      // no approval and no result yet. Prefer the same input, then the same tool,
      // then the latest such call.
      let id = e.toolUseId
      if (!id) {
        const open = uses.filter((u) => !f.permOf.has(u.id) && !f.results.has(u.id))
        const key = inputKey(e.input)
        id = (open.findLast((u) => u.key === key) ?? open.findLast((u) => u.name === e.toolName) ?? open.at(-1))?.id
      }
      if (id) { f.permOf.set(id, e); f.linked.add(e.requestId) }
    } else if (e.t === 'user') for (const p of e.parts) {
      if (p.kind === 'note' && isReaction(p.text) && !p.images?.length) f.reacts.set(p.anchor.msg, [...(f.reacts.get(p.anchor.msg) ?? []), { anchor: p.anchor, emoji: p.text.trim(), whole: !!p.whole, quote: p.quote }])
      else if (p.kind === 'note') f.sent.set(p.anchor.msg, [...(f.sent.get(p.anchor.msg) ?? []), p.anchor])
    }
  }
  return f
}

type Fresh = { sid: string; on?: boolean; seq?: number }
// The mark of each session, kept when you go to another session and come back.
// touched: you clicked, scrolled or typed in the chat since the mark came, so you saw what is there.
const marks = new Map<string, { seq: number; touched: boolean }>()
const ENGAGED_MS = 60_000  // no input in the chat for this long: you are not engaged in it
const isOwn = (e: Event) => e.t === 'user' && !e.from

// Where the response that ended with result seq (none: the last result) starts: the seq of the
// event before it, which is the end of the turn before or your last message, whichever is later.
// Null when you sent a message after that response.
function startOf(events: Event[], seq?: number): number | null {
  const end = events.findLastIndex((e) => e.t === 'result' && (seq === undefined || e.seq === seq))
  if (end < 0 || events.slice(end).some(isOwn)) return null
  return events.slice(0, end).findLast((e) => e.t === 'result' || isOwn(e))?.seq ?? 0
}

// The scroll position that shows a new response from its top. The message before it shows too
// when it is short: at most this part of the view.
const SHORT = 0.3
function topOf(el: HTMLElement, mark: HTMLElement): number {
  const at = mark.getBoundingClientRect().top
  const before = mark.previousElementSibling
  const top = before?.matches('.user-wrap') ? before.getBoundingClientRect().top : at
  const first = at - top <= el.clientHeight * SHORT ? top : at
  return el.scrollTop + first - el.getBoundingClientRect().top - 12
}

// How many groups a phone renders at first, and adds at a time.
const PAGE = 20
const itemsIn = (g: Group) => g.kind === 'one' ? [g.item] : g.items
const seqOf = (g?: Group) => g ? itemsIn(g)[0].e.seq : 0
const lastSeqOf = (g: Group) => itemsIn(g).at(-1)!.e.seq

// Room for a column of text plus the comment gutter beside it.
const GUTTER_MIN = 560 + GUTTER_GAP + CARD_W + 60

export function Transcript({ sid }: { sid: string }) {
  const st = useStore()
  const events = st.events[sid]
  const meta = st.sessions.find((s) => s.id === sid)
  const base = useMemo(() => fold(events ?? []), [events])
  // What you sent includes a send whose message is not in the events yet (store.ts sentEventsOf):
  // its replies, reactions and comments count. The transcript shows only the events.
  const withSent = sentEventsOf(sid)
  const sentFold = useMemo(() => withSent === events ? base : fold(withSent), [withSent, events, base])
  const itemFold = useMemo(() => foldItems(withSent), [withSent])
  // Item status also follows the drafts, so it is worked out on every render.
  const folded: Folded = { ...base, reacts: sentFold.reacts, sent: sentFold.sent, items: new Map(trackItems(sid, withSent, itemFold).map((t) => [t.key, t])) }
  // Comments on a message keep it in view.
  const drafted = draftsOf(sid).flatMap((d) => d.kind === 'note' ? [d.anchor.msg] : []).sort().join(' ')
  const steps = useMemo(() => st.showSteps ? new Set<string>() : interim(events ?? [], base, new Set(drafted.split(' '))), [events, base, drafted, st.showSteps])
  const groups = useMemo(() => group(events ?? [], base, steps), [events, base, steps])
  const scroller = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const column = useRef<HTMLDivElement>(null)
  const over = useRef<HTMLDivElement>(null)
  // The scroll position that shows the end of the messages at the bottom, above the empty space after them.
  const end = (el: HTMLElement) => el.scrollHeight - (over.current?.offsetHeight ?? 0) - el.clientHeight
  // A published transcript starts at the top, for a reader; a session follows its end.
  const stick = useRef(!state.share)
  const [gutter, setGutter] = useState(!state.share)

  // Follow new output while you're at the end of the messages; stay put if you scrolled away,
  // up or into the empty space after them, and while you write a comment.
  // Only a scroll by hand decides it: the page's own scrolls and a change of height are not you.
  const hand = useRef(-Infinity)
  const byHand = () => { hand.current = performance.now() }
  // A response that ended while you were not engaged in the chat shows from its top, not its end.
  // seq: the result of the first such response (none: the last result, once the events are here).
  // It starts again with each session, before the page tells the server that the session is seen.
  const [freshOf, setFresh] = useState<Fresh>({ sid: '' })
  let fresh = freshOf
  if (freshOf.sid !== sid) {
    const kept = marks.get(sid)
    setFresh(fresh = kept && !kept.touched ? { sid, on: !state.share, seq: kept.seq } : { sid, on: !state.share && !!meta?.unread, seq: meta?.unreadAt })
  }
  const from = useMemo(() => fresh.on && events ? startOf(events, fresh.seq) : null, [fresh, events])
  const mark = from === null ? -1 : groups.findIndex((g) => (g.kind === 'one' ? [g.item] : g.items).some(({ e }) => e.seq > from && e.t !== 'user'))
  const markEl = useRef<HTMLDivElement>(null)
  // On a phone only the newest groups render, and more of them as you scroll up: all the messages of a
  // long session take a phone seconds. seq: the first event that renders. It starts with PAGE groups,
  // and more when your last message or a new response is before them.
  const [backOf, setBack] = useState({ sid: '', seq: 0 })
  let back = backOf
  const paged = phone && !state.share
  if (paged && events && back.sid !== sid) {
    const own = groups.findLastIndex((g) => g.kind === 'one' && isOwn(g.item.e))
    setBack(back = { sid, seq: seqOf(groups[Math.max(0, Math.min(groups.length - PAGE, own < 0 ? Infinity : own, mark < 0 ? Infinity : mark - 1))]) })
  }
  // After a rewind to before that event: the newest groups again.
  const at = paged ? groups.findIndex((g) => lastSeqOf(g) >= back.seq) : 0
  const start = at < 0 ? Math.max(0, groups.length - PAGE) : at
  const earlier = loadingEarlier(sid)
  // While pinned, the top of the new response stays in place as images load. Any input, or a
  // scroll that is not from here, ends it. at: the last scroll position set here.
  const pin = useRef<{ at: number } | null>(null)
  const letGo = useRef(false)   // the jump to the top stopped the following, not you
  const acted = useRef(0)
  const engaged = () => document.visibilityState === 'visible' && document.hasFocus() && performance.now() - acted.current < ENGAGED_MS
  const follow = () => {
    const el = scroller.current
    if (!el?.clientHeight || document.activeElement?.closest('.note-card, [data-hold-keyboard]')) return
    if (pin.current && markEl.current) {
      el.scrollTop = Math.max(0, Math.min(end(el), topOf(el, markEl.current)))
      pin.current.at = el.scrollTop
      stick.current = Math.abs(el.scrollTop - end(el)) < 4
      letGo.current = !stick.current
    } else if (stick.current) el.scrollTop = end(el)
  }
  // Messages that come in above keep the ones on view where they are (Safari does not do it on its
  // own). The places are read in the render, before the page changes.
  const first = groups[start] && itemsIn(groups[start])[0].key
  const held = useRef<{ first?: string; sid: string; at: [Element, number][] }>({ sid: '', at: [] })
  if (held.current.first !== first || held.current.sid !== sid) {
    const top = scroller.current?.getBoundingClientRect().top ?? 0
    const at: [Element, number][] = []
    if (held.current.sid === sid && !stick.current && !pin.current) for (const c of column.current?.children ?? []) {
      const b = c.getBoundingClientRect()
      if (b.bottom > top && !c.matches('.earlier')) at.push([c, b.top])
      if (at.length === 8) break
    }
    held.current = { first, sid, at }
  }
  useLayoutEffect(() => {
    const el = scroller.current, was = held.current.at.find(([c]) => c.isConnected)
    held.current.at = []
    if (!el || !was || !inner.current) return
    // For a moment more, images and the like that load in the messages above do not move it either.
    // Meanwhile the browser's own scroll anchoring is off: both together would move it twice.
    el.style.setProperty('overflow-anchor', 'none')
    el.scrollTop += was[0].getBoundingClientRect().top - was[1]
    const offset = () => was[0].getBoundingClientRect().top - inner.current!.getBoundingClientRect().top
    let at = offset()
    const ro = new ResizeObserver(() => {
      if (!inner.current || !was[0].isConnected) return
      const now = offset()
      // Only for a real move: any set of scrollTop ends a smooth scroll that goes on.
      if (!stick.current && !pin.current && Math.abs(now - at) >= 1) el.scrollTop += now - at
      at = now
    })
    ro.observe(inner.current)
    const stop = () => { ro.disconnect(); el.style.removeProperty('overflow-anchor') }
    const t = setTimeout(stop, 3000)
    return () => { clearTimeout(t); stop() }
  }, [first])
  // Near the top of what renders: another page of groups. It looks again after each one.
  const topEl = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!start || !topEl.current) return
    const io = new IntersectionObserver((es) => {
      if (es.some((x) => x.isIntersecting)) setBack({ sid, seq: seqOf(groups[Math.max(0, start - PAGE)]) })
    }, { root: scroller.current, rootMargin: '1200px 0px 0px 0px' })
    io.observe(topEl.current)
    return () => io.disconnect()
  }, [sid, start, groups])
  // Something goes to an earlier message (store.ts showFrom): it renders now, and the end is not followed.
  useEffect(() => {
    if (!paged || !events) return
    const show = (seq: number) => {
      // With groups to spare above it: a page that comes in during the scroll to it would end that scroll.
      const i = groups.findIndex((g) => lastSeqOf(g) >= seq)
      if (!start || i < 0 || i - start >= PAGE / 2) return
      stick.current = false
      pin.current = null
      flushSync(() => setBack({ sid, seq: seqOf(groups[Math.max(0, i - 2 * PAGE)]) }))
    }
    transcripts.add(show)
    return () => { transcripts.delete(show) }
  }, [sid, start, groups])
  useLayoutEffect(() => { stick.current = !state.share; letGo.current = false; pin.current = null }, [sid])
  const last = useRef<{ sid: string; seq: number } | null>(null)
  useLayoutEffect(() => {
    if (!events || state.share) return
    const was = last.current?.sid === sid ? last.current.seq : null
    last.current = { sid, seq: events.at(-1)?.seq ?? 0 }
    // The session opened now.
    if (was === null) {
      acted.current = performance.now()
      if (!fresh.on) return
      pin.current = { at: -1 }
      // With no seq, hold on to the result that is the last one now: later ones do not move the mark.
      const seq = fresh.seq ?? events.findLast((e) => e.t === 'result')?.seq
      if (seq === undefined) return
      if (marks.get(sid)?.seq !== seq) marks.set(sid, { seq, touched: false })
      if (fresh.seq === undefined) setFresh({ sid, on: true, seq })
      return
    }
    const news = events.slice(events.findLastIndex((e) => e.seq <= was) + 1)
    // Your own message: the mark goes, and the chat follows its end again if the jump stopped that.
    if (news.some(isOwn)) {
      pin.current = null
      if (letGo.current) { stick.current = true; letGo.current = false }
      marks.delete(sid)
      if (fresh.on) setFresh({ sid })
    }
    const ended = news.find((e) => e.t === 'result')
    // The mark stays at the first response you did not see, also when more turns end after it
    // (a message from Codinger or another session starts them).
    if (!ended || (mark >= 0 && !marks.get(sid)?.touched) || engaged()) return
    // Scrolled away by hand: the mark comes, but the chat stays where it is.
    if (stick.current) pin.current = { at: -1 }
    marks.set(sid, { seq: ended.seq, touched: false })
    setFresh({ sid, on: true, seq: ended.seq })
  }, [events, sid])
  useLayoutEffect(follow, [events?.length, sid, mark])
  // A click on the button at the bottom (EndToast): to the mark, or to the end, which the chat then follows.
  const goDown = (to: 'mark' | 'end') => {
    const el = scroller.current
    if (!el) return
    const top = to === 'mark' && markEl.current ? Math.min(end(el), topOf(el, markEl.current)) : end(el)
    pin.current = null
    letGo.current = false
    hand.current = 0   // a scroll by hand just before does not make this one yours
    stick.current = top >= end(el)
    el.scrollTo({ top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }
  // You are engaged while you move the pointer, scroll or type in the chat.
  useEffect(() => {
    const chat = scroller.current?.closest('.session-main, .artifact-chat-session')
    if (!chat || state.share) return
    let x = -1, y = -1
    const act = (e: globalThis.Event) => {
      // The browser can send a pointer move when the page scrolls under a pointer that is still.
      if (e.type === 'pointermove') {
        const p = e as PointerEvent
        if (p.screenX === x && p.screenY === y) return
        x = p.screenX; y = p.screenY
      }
      acted.current = performance.now()
      // A pointer move, or a modifier key alone (Cmd+Tab to another app), does not show that you saw it.
      if (e.type === 'pointermove' || (e instanceof KeyboardEvent && ['Meta', 'Control', 'Alt', 'Shift'].includes(e.key))) return
      const m = marks.get(sid)
      if (m) m.touched = true
    }
    const unpin = () => { pin.current = null }
    const ends = ['pointerdown', 'wheel', 'touchmove', 'keydown'], acts = ['pointermove', ...ends]
    for (const t of acts) chat.addEventListener(t, act, { capture: true, passive: true })
    for (const t of ends) window.addEventListener(t, unpin, { capture: true, passive: true })
    return () => {
      for (const t of acts) chat.removeEventListener(t, act, { capture: true })
      for (const t of ends) window.removeEventListener(t, unpin, { capture: true })
    }
  }, [sid, !!events])
  // Messages that get shorter or longer later (a fold, an image) do not move the end out of view.
  useEffect(() => {
    if (!inner.current) return
    const ro = new ResizeObserver(follow)
    ro.observe(inner.current)
    return () => ro.disconnect()
  }, [sid, !!events])

  // The composer lines up with the text column, which moves over for the margin.
  useEffect(() => { scroller.current?.closest('.session-main')?.classList.toggle('gutter', gutter) }, [gutter, !!events])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const ro = new ResizeObserver(() => setGutter(!state.share && el.clientWidth >= GUTTER_MIN))
    ro.observe(el)
    return () => ro.disconnect()
  }, [!!events])

  // Select any of Claude's text and a comment opens on it, focused, as in Marginer.
  // A touch screen sends no mouseup after a selection, so there the comment opens when the
  // finger lets go, or (for a change the page sees no touch for) once the selection stops changing.
  useEffect(() => {
    if (state.share) return
    const at = (n: Node) => (n.nodeType === 1 ? n as Element : n.parentElement)
    // The selection, if it is text of one of this session's messages that takes a comment.
    const target = () => {
      const sel = getSelection()
      if (!sel || sel.isCollapsed || !sel.rangeCount || !sel.toString().trim()) return null
      const r = sel.getRangeAt(0)
      const msgOf = (n: Node) => at(n)?.closest<HTMLElement>('[data-msg]')
      const el = msgOf(r.startContainer)
      if (!el || el !== msgOf(r.endContainer) || el.dataset.sid !== sid) return null
      if (at(r.commonAncestorContainer)?.closest('.ri-edit, textarea, input, button, summary')) return null
      return { sel, r, el }
    }
    // A comment on range r of message el: from a selection (sel), or a pick on a touch screen
    // (none). hold: from a touch, which may bring up the keyboard (holdKeyboard), once the
    // selection is read. now: inside the touch that ends a pick: the card renders and its
    // field takes the focus in it, as iOS types only into a field focused so.
    const commentOn = (r: Range, el: HTMLElement, sel: Selection | null, { hold = false, now = false } = {}) => {
      const raw = sel ? sel.toString() : r.toString()
      // A selection of a whole paragraph or list item goes on it as a whole, as from the
      // reaction button: the same passage the button picks (the shortest; between two, the first).
      const flat = (t: string) => t.replace(/\s+/g, ' ').trim()
      const text = flat(raw)
      let whole: HTMLElement | null = null
      for (const b of el.querySelectorAll<HTMLElement>('li, tr, [data-block]')) {
        if (!r.intersectsNode(b) || b.closest('.run-card, details:not([open])') || (b.closest('.ask-card') && !b.closest('.ask-q')) || (flat(b.innerText) !== text && flat(b.textContent ?? '') !== text)) continue
        if (!whole || b.getBoundingClientRect().height < whole.getBoundingClientRect().height) whole = b
      }
      const all = document.createRange()
      if (whole) all.selectNodeContents(whole)
      const anchor = anchorFromRange(whole ? all : r, el)
      if (!anchor) return
      const quote = whole ? passageQuote(whole) : raw.trim().replace(/\n{3,}/g, '\n\n')
      // A comment inside an item to consider or a question counts as the reply to it.
      const itemKey = at(r.commonAncestorContainer)?.closest<HTMLElement>('[data-item]')?.dataset.item
      // Only now: the hidden field's focus clears the selection.
      if (hold) holdKeyboard()
      // One empty comment at a time: starting a new one drops the untouched last one.
      for (const d of draftsOf(sid)) if (d.kind === 'note' && !d.text.trim() && !d.images.length) removeDraft(sid, d.id)
      const id = uid()
      keepPicked(id, r)
      sel?.removeAllRanges()
      const add = () => addDraft(sid, { id, kind: 'note', anchor, quote, text: '', images: [], createdAt: Date.now(), ...(whole ? { whole: true } : {}), ...(itemKey ? { itemKey } : {}) })
      if (!now) return add()
      flushSync(add)
      focusField(document.querySelector<HTMLElement>(`.note-card[data-id="${id}"] .ri-edit`))
    }
    const comment = (hold = false) => {
      const t = target()
      if (t) commentOn(t.r, t.el, t.sel, { hold })
    }
    const up = () => setTimeout(() => comment(), 0)
    const touch = matchMedia('(pointer: coarse)')
    let wait = 0, down = 0
    const settle = () => { clearTimeout(wait); if (touch.matches && !down) wait = window.setTimeout(() => comment(), 300) }
    const fingers = (e: TouchEvent) => {
      down = e.touches.length
      clearTimeout(wait)
      if (down) return
      if (touch.matches && target()) comment(true); else settle()
    }
    // On a touch screen with the keyboard up, Codinger picks the text itself: iOS starts a
    // selection only inside the field that has the focus (WebKit's
    // textInteractionGesture:shouldBeginAtPoint:), so then a long press on a message was only a
    // tap that closed the keyboard. A finger held still for a moment picks the word under it; a
    // drag grows the pick word by word; letting go opens the comment on it, focused. Without the
    // keyboard iOS's own selection works, and this stays out of it. Settings can turn it off.
    let hold = 0, from: { x: number; y: number } | null = null
    let pick: { el: HTMLElement; first: Range; r: Range } | null = null
    // The word at a point of message el, or the one character there if it is not in a word.
    const wordAt = (el: HTMLElement, x: number, y: number) => {
      const d = document as Document & { caretRangeFromPoint?(x: number, y: number): Range | null }
      let c: Range | null = d.caretRangeFromPoint?.(x, y) ?? null
      if (!c) { const p = document.caretPositionFromPoint?.(x, y); if (p) { c = document.createRange(); c.setStart(p.offsetNode, p.offset) } }
      const n = c?.startContainer
      if (!n || n.nodeType !== Node.TEXT_NODE || !el.contains(n) || at(n)?.closest('.ri-edit, textarea, input, button, summary, .rail-row, .note-card')) return null
      const t = n.textContent ?? '', w = /[\p{L}\p{N}_'’-]/u
      let a = c!.startOffset, b = a
      while (a > 0 && w.test(t[a - 1])) a--
      while (b < t.length && w.test(t[b])) b++
      if (a === b) { if (b < t.length) b++; else if (a > 0) a--; else return null }
      const r = document.createRange()
      r.setStart(n, a); r.setEnd(n, b)
      return r
    }
    const unpick = () => { clearTimeout(hold); from = null; pick = null; setHighlights('pick', 'pick', []); document.removeEventListener('touchmove', grow) }
    const press = (e: TouchEvent) => {
      unpick()
      const el = e.target instanceof Node ? at(e.target) : null
      // A press that something else took (a reaction button, or where one will be) picks nothing.
      const ed = document.activeElement
      if (!touch.matches || !state.touchPick || e.touches.length !== 1 || e.defaultPrevented || !ed?.matches('input, textarea, [contenteditable]') || ed.matches('[data-hold-keyboard]')) return
      const msg = el?.closest<HTMLElement>('[data-msg]')
      if (!msg || msg.dataset.sid !== sid || el!.closest('.ri-edit, textarea, input, button, summary, a, .rail-row, .note-card')) return
      const p = { x: e.touches[0].clientX, y: e.touches[0].clientY }
      from = p
      hold = window.setTimeout(() => {
        const r = from && wordAt(msg, p.x, p.y)
        if (!r) return
        pick = { el: msg, first: r, r }
        setHighlights('pick', 'pick', [r])
        // Only now a listener that can stop the scroll: one all the time would slow every scroll.
        document.addEventListener('touchmove', grow, { passive: false })
      }, 350)
    }
    // Before the pick a move is a scroll, and ends it; after, the page holds still and the pick grows.
    const drag = (e: TouchEvent) => {
      const t = e.touches[0]
      if (!pick && from && Math.hypot(t.clientX - from.x, t.clientY - from.y) > 10) unpick()
    }
    function grow(e: TouchEvent) {
      const t = e.touches[0]
      if (!pick) return
      e.preventDefault()
      const w = wordAt(pick.el, t.clientX, t.clientY)
      if (!w) return
      const r = document.createRange()
      const before = w.compareBoundaryPoints(Range.START_TO_START, pick.first) < 0
      r.setStart(before ? w.startContainer : pick.first.startContainer, before ? w.startOffset : pick.first.startOffset)
      const after = w.compareBoundaryPoints(Range.END_TO_END, pick.first) > 0
      r.setEnd(after ? w.endContainer : pick.first.endContainer, after ? w.endOffset : pick.first.endOffset)
      pick.r = r
      setHighlights('pick', 'pick', [r])
    }
    const lift = (e: TouchEvent) => {
      const p = pick
      unpick()
      if (!p || e.type !== 'touchend') return
      // No click after it: a click would take the focus, and close the keyboard.
      e.preventDefault()
      commentOn(p.r, p.el, null, { now: true })
    }
    document.addEventListener('mouseup', up)
    document.addEventListener('selectionchange', settle)
    for (const t of ['touchstart', 'touchend', 'touchcancel'] as const) document.addEventListener(t, fingers, { passive: true })
    document.addEventListener('touchstart', press, { passive: true })
    document.addEventListener('touchmove', drag, { passive: true })
    for (const t of ['touchend', 'touchcancel'] as const) document.addEventListener(t, lift, { passive: false })
    return () => {
      clearTimeout(wait)
      unpick()
      document.removeEventListener('mouseup', up)
      document.removeEventListener('selectionchange', settle)
      for (const t of ['touchstart', 'touchend', 'touchcancel'] as const) document.removeEventListener(t, fingers)
      document.removeEventListener('touchstart', press)
      document.removeEventListener('touchmove', drag)
      for (const t of ['touchend', 'touchcancel'] as const) document.removeEventListener(t, lift)
    }
  }, [sid])

  if (!events) return <div className="transcript"><div className="empty">Loading…</div></div>

  return (
    <div className="transcript-wrap">
    <div
      className="transcript" ref={scroller}
      // New output is followed only while you are at the end; any move up lets go at once.
      // A scroll within half a second of a scroll by hand is by hand too (a flick goes on by itself).
      onScroll={(e) => {
        if (pin.current && pin.current.at >= 0 && Math.abs(e.currentTarget.scrollTop - pin.current.at) > 4) pin.current = null
        if (performance.now() - hand.current > 500) return
        byHand()
        const el = e.currentTarget
        stick.current = Math.abs(el.scrollTop - end(el)) < 4
        letGo.current = false
      }}
      onWheel={(e) => { byHand(); if (e.deltaY < 0) stick.current = false }}
      onTouchMove={byHand}
      onPointerDown={(e) => { if (e.target === e.currentTarget) byHand() }}
      onKeyDown={(e) => { byHand(); if (['ArrowUp', 'PageUp', 'Home'].includes(e.key)) stick.current = false }}
    >
      <div className={`transcript-inner${gutter ? ' gutter' : ''}`} ref={inner}>
        <div className="column" ref={column}>
          {(start > 0 || earlier) && <div key="earlier" className="earlier" ref={topEl}>Loading earlier messages…</div>}
          {groups.flatMap((g, i) => i < start ? [] : [
            ...(i === mark ? [<div key="fresh" className="fresh-mark" role="separator" ref={markEl}><span>New</span></div>] : []),
            g.kind === 'one'
              ? <ItemView key={g.item.key} sid={sid} item={g.item} f={folded} />
              : <Activity key={g.items[0].key} sid={sid} items={g.items} f={folded} live={i === groups.length - 1 && meta?.status === 'working'} />,
          ])}
          {!st.share && sendAsksOf(st.sessions, sid).filter(({ mail }) => !base.held.has(mail.id)).map(({ to, mail }) => <HoldCard key={mail.id} to={to} x={mail} />)}
          {!st.share && (meta?.outbox ?? []).filter((x) => !base.held.has(x.id)).map((x) => <RemoteHold key={x.id} sid={sid} x={x} />)}
          <Live sid={sid} working={meta?.status === 'working'} follow={follow} />
        </div>
        {!st.share && <Margin sid={sid} inner={inner} column={column} gutter={gutter} events={withSent} />}
      </div>
      {!st.share && <div className="transcript-over" ref={over} aria-hidden="true" />}
    </div>
    {!st.share && <div className="chat-toasts">
      <OpenToast scroller={scroller} keys={[...folded.items.values()].filter((t) => t.status === 'open').map((t) => t.key)} />
      <EndToast key={sid} scroller={scroller} inner={inner} markEl={markEl} mark={mark} end={end} go={goDown} />
    </div>}
    </div>
  )
}

// While open questions or items are out of view, a toast at the bottom of the
// transcript points toward the nearest one; clicking it goes there.
// Each dot hops on its own: after a random wait, for a random time.
// The text that comes in while the agent writes. Each delta from the server renders only this
// (useKey(streamKey(sid))), not the whole transcript.
function Live({ sid, working, follow }: { sid: string; working: boolean; follow: () => void }) {
  useKey(streamKey(sid))
  const streaming = state.streaming[sid] ?? ''
  useLayoutEffect(follow, [streaming])
  return streaming ? <AssistantMessage sid={sid} msg="live" text={streaming} live /> : working ? <WorkingDots /> : null
}

function WorkingDots() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const timers = ([...ref.current!.children] as HTMLElement[]).map((dot) => {
      const t = { id: 0 }
      const hop = () => {
        const duration = 220 + Math.random() * 280
        dot.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(-5px)' }, { transform: 'translateY(0)' }], { duration, easing: 'ease-out' })
        t.id = window.setTimeout(hop, duration + 150 + Math.random() * 1300)
      }
      t.id = window.setTimeout(hop, Math.random() * 600)
      return t
    })
    return () => timers.forEach((t) => clearTimeout(t.id))
  }, [])
  return <div className="working-dots" ref={ref}><span /><span /><span /></div>
}

function OpenToast({ scroller, keys }: { scroller: React.RefObject<HTMLDivElement | null>; keys: string[] }) {
  const [target, setTarget] = useState<{ key: string; dir: 'up' | 'down' } | null>(null)
  const sig = keys.join('|')
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const check = () => {
      const view = el.getBoundingClientRect()
      let best: { key: string; dir: 'up' | 'down'; dist: number } | null = null
      for (const key of keys) {
        const r = el.querySelector(`[data-item="${CSS.escape(key)}"]`)?.getBoundingClientRect()
        if (!r || !r.height) continue
        const dir = r.bottom < view.top + 20 ? 'up' : r.top > view.bottom - 20 ? 'down' : null
        if (!dir) { best = null; break } // one is on screen: no need to point
        const dist = dir === 'up' ? view.top - r.bottom : r.top - view.bottom
        if (!best || dist < best.dist) best = { key, dir, dist }
      }
      setTarget(best && { key: best.key, dir: best.dir })
    }
    check()
    el.addEventListener('scroll', check, { passive: true })
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => { el.removeEventListener('scroll', check); ro.disconnect() }
  }, [sig])
  if (!target) return null
  return (
    <button key={sig} className={`open-toast items ${target.dir}`} onClick={() => revealItem(target.key)}>
      <ChevronIcon size={12} className="toast-arrow" />
      {keys.length} open
    </button>
  )
}

// Scrolled up, a button at the bottom goes down: "New" to the mark of the first response you did not
// see, while it is below the view; else "Latest" to the end, when that is more than half a view away.
function EndToast({ scroller, inner, markEl, mark, end, go }: {
  scroller: React.RefObject<HTMLDivElement | null>; inner: React.RefObject<HTMLDivElement | null>; markEl: React.RefObject<HTMLDivElement | null>
  mark: number; end: (el: HTMLElement) => number; go: (to: 'mark' | 'end') => void
}) {
  const [to, setTo] = useState<'mark' | 'end' | null>(null)
  useEffect(() => {
    const el = scroller.current
    if (!el || !inner.current) return
    const check = () => {
      const at = markEl.current?.getBoundingClientRect().top
      setTo(at !== undefined && at > el.getBoundingClientRect().bottom - 20 ? 'mark' : end(el) - el.scrollTop > el.clientHeight / 2 ? 'end' : null)
    }
    check()
    el.addEventListener('scroll', check, { passive: true })
    const ro = new ResizeObserver(check)
    ro.observe(el)
    ro.observe(inner.current)
    return () => { el.removeEventListener('scroll', check); ro.disconnect() }
  }, [mark])
  if (!to) return null
  return (
    <button key={to} className={`open-toast down ${to === 'mark' ? 'new' : 'latest'}`} onClick={() => go(to)}>
      <ChevronIcon size={12} className="toast-arrow" />
      {to === 'mark' ? 'New' : 'Latest'}
    </button>
  )
}

// The transcript as a list of items, one per thing that shows. Thinking and tool
// calls between two pieces of Claude's text are activity, and fold into one row.
type Item = { key: string; e: Event; block?: Block; i?: number; activity: boolean }
type Group = { kind: 'one'; item: Item } | { kind: 'activity'; items: Item[] }

// Claude's text between tool calls is a step on the way. Once the turn is over,
// all but its last text fold into the activity rows, unless they hold questions,
// items to consider, an answer or comments. Tool calls that only keep the session's own records
// (its notes, its memory, its name) do not end a step: an answer the agent wrote before
// it updated its notes is still part of its last text. A turn with no user message
// before it (Claude Code woke the agent when a background agent ended) continues the
// turn before it, so the status lines of the earlier wake-ups fold too.
function interim(events: Event[], f: Folded, drafted: Set<string>): Set<string> {
  const out = new Set<string>()
  let texts: { key: string; text: string; work: boolean }[] = []
  for (const e of events) {
    if (e.t === 'user') texts = []
    else if (e.t === 'assistant' && !e.synthetic) e.blocks.forEach((b, i) => {
      if (b.type === 'text') texts.push({ key: `${e.seq}.${i}`, text: b.text, work: false })
      else if (b.type === 'tool_use' && !upkeep(b)) for (const t of texts) t.work = true
    })
    else if (e.t === 'result') {
      for (const t of texts.slice(0, -1)) if (t.work && !f.sent.has(t.key) && !f.reacts.has(t.key) && !drafted.has(t.key) && !itemsOf(t.text).length && !hasAnswer(segmentsOf(t.text))) out.add(t.key)
      // A later wake-up means work went on in the background since these texts.
      for (const t of texts) t.work = true
    }
  }
  return out
}

// An <answer> card in the text, at any depth.
const hasAnswer = (segs: Segment[]): boolean => segs.some((s) => !('text' in s) && (s.kind === 'answer' || hasAnswer(s.body)))

const UPKEEP_TOOL = new Set(['mcp__codinger__set_title', 'mcp__codinger__set_look', 'mcp__codinger__save_estimate', 'mcp__codinger__save_actual', 'mcp__codinger__claim_changes', 'ToolSearch', 'TodoWrite'])
const upkeep = (b: Extract<Block, { type: 'tool_use' }>) =>
  UPKEEP_TOOL.has(b.name)
  || (/^(Read|Edit|Write|MultiEdit)$/.test(b.name) && /\/\.codinger\/notes\/|\/\.claude\/projects\/[^/]+\/memory\//.test(String(b.input?.file_path ?? '')))

// Ends of turns that a wake-up continues: Claude Code started the next turn with no user
// message before it (a background agent ended). They fold with the activity around them.
function continued(events: Event[]): Set<number> {
  const out = new Set<number>()
  let end: number | undefined
  for (const e of events) {
    if (e.t === 'user') end = undefined
    else if (e.t === 'result') end = e.isError ? undefined : e.seq
    else if (e.t === 'assistant' && end !== undefined) { out.add(end); end = undefined }
  }
  return out
}

function items(events: Event[], f: Folded, steps: Set<string>): Item[] {
  const out: Item[] = []
  const woke = continued(events)
  for (const e of events) {
    // A task's end shows where the agent hears of it: in a message from Codinger, or folded into yours.
    if (isTaskEnd(e)) continue
    switch (e.t) {
      case 'assistant':
        // Messages to other sessions stay in view, out of the folded activity. So does a read of
        // another session that waited for your OK (its block, then your answer).
        e.blocks.forEach((b, i) => out.push({ key: `${e.seq}.${i}`, e, block: b, i, activity: b.type === 'tool_use' ? !MAIL_TOOL[b.name] && b.name !== SHOW_ARTIFACT && b.name !== SHOW_FILE && !((b.name === READ_SESSION || b.name === ENCRYPTION || b.name === OPEN_APP || b.name === USE_CHROME) && heldIdOf(f.results.get(b.id)?.text)) : b.type !== 'text' || steps.has(`${e.seq}.${i}`) }))
        break
      case 'permission': {
        const resolved = f.resolved.has(e.requestId)
        // Answered requests show as a mark on their tool line instead.
        if (resolved && f.linked.has(e.requestId)) break
        out.push({ key: `${e.seq}`, e, activity: resolved })
        break
      }
      case 'tool_result': case 'permission_resolved': break
      default: out.push({ key: `${e.seq}`, e, activity: e.t === 'result' && woke.has(e.seq) })
    }
  }
  return out
}

function group(events: Event[], f: Folded, steps: Set<string>): Group[] {
  const out: Group[] = []
  let run: Item[] = []
  // A lone tool call shows as its own line; lone thinking folds into a row, as in a longer run.
  const flush = () => {
    if (run.length === 1 && run[0].block?.type !== 'thinking') out.push({ kind: 'one', item: run[0] })
    else if (run.length) out.push({ kind: 'activity', items: run })
    run = []
  }
  for (const it of items(events, f, steps)) {
    if (it.activity) run.push(it)
    else { flush(); out.push({ kind: 'one', item: it }) }
  }
  flush()
  return out
}

function ItemView({ sid, item, f }: { sid: string; item: Item; f: Folded }) {
  const { e, block } = item
  if (block && e.t === 'assistant') return <BlockView sid={sid} b={block} msg={item.key} f={f} synthetic={e.synthetic} />
  switch (e.t) {
    case 'user': return <UserTurn sid={sid} e={e} />
    case 'permission': return <PermissionCard sid={sid} e={e} resolution={f.resolved.get(e.requestId)} />
    case 'notice': if (e.accountSwitch) return <AccountSwitchNotice sid={sid} e={e} />
      if (e.cut) return <CutNotice sid={sid} e={e} />
      if (e.phoneAsk ?? PHONE_ASK.exec(e.text)?.[1]) return <PhoneAsk sid={sid} e={e} question={e.phoneAsk ?? PHONE_ASK.exec(e.text)![1]} />
      return <div className={`notice ${e.level}`}>{e.text.length > 600 ? <details><summary>{e.text.split('\n')[0].slice(0, 120)}</summary><pre>{e.text}</pre></details> : e.text}</div>
    case 'result': return e.isError ? <div className="notice error">{e.text ?? 'The turn ended with an error.'}</div> : <div className="turn-end" title={`${(e.durationMs / 1000).toFixed(1)}s`} />
    default: return null
  }
}

// A question the agent sent to your phone (ask_user). Your next message in this session answers
// it, so the card says so until that message comes. Older logs have only the notice's text.
const PHONE_ASK = /^Asked you on your phone: "([\s\S]*)"$/
function PhoneAsk({ sid, e, question }: { sid: string; e: Extract<Event, { t: 'notice' }>; question: string }) {
  const st = useStore()
  const later = (st.events[sid] ?? []).some((x) => x.seq > e.seq && x.t === 'user')
  const focus = () => document.querySelector<HTMLElement>('.composer .rich-input [contenteditable]')?.focus()
  return (
    <div className={`phone-ask${later ? ' answered' : ''}`}>
      <div className="phone-ask-head muted">Asked on your phone</div>
      <div className="phone-ask-q">{question}</div>
      {!st.share && (later
        ? <div className="phone-ask-foot muted">Your next message answered it.</div>
        : <div className="phone-ask-foot muted"><button className="primary" onClick={focus}>Answer</button> Your next message in this session is the answer.</div>)}
    </div>
  )
}

// Claude Code would not resume this session: another account started it. Allow goes on with the
// account signed in now (--allow-account-switch from then on) and sends the message that failed again.
function AccountSwitchNotice({ sid, e }: { sid: string; e: Extract<Event, { t: 'notice' }> }) {
  const st = useStore()
  const [busy, setBusy] = useState(false)
  const m = st.sessions.find((x) => x.id === sid)
  const later = (st.events[sid] ?? []).some((x) => x.seq > e.seq && x.t === 'user')
  const open = !!m && !later && !m.allowAccountSwitch && !st.share
  const go = async () => { setBusy(true); try { await api(`/api/sessions/${sid}/allow-account-switch`, 'POST', {}) } finally { setBusy(false) } }
  return (
    <div className="notice error cut-notice">
      <div>This session started on another Claude account. Claude Code stops before it continues a session on a different account.</div>
      {open && <div className="cut-actions">
        <button className="primary" disabled={busy} onClick={() => void go()}>Allow</button>
        <span className="muted">The session continues on the account that is signed in now, and uses its limits.</span>
      </div>}
      {m?.allowAccountSwitch && <div className="muted">Allowed: the session continues on the account that is signed in now.</div>}
    </div>
  )
}

// A turn that stopped before its end (a shutdown, a crash, a Claude process that ended).
// Continue sends Codinger's message to go on, until a later message makes it moot.
function CutNotice({ sid, e }: { sid: string; e: Extract<Event, { t: 'notice' }> }) {
  const st = useStore()
  const [busy, setBusy] = useState(false)
  const m = st.sessions.find((x) => x.id === sid)
  const later = (st.events[sid] ?? []).some((x) => x.seq > e.seq && x.t === 'user')
  const open = !!m && !later && m.status !== 'working'
  const cache = m && open ? cacheOf(m, Date.now()) : null
  const go = async () => { setBusy(true); try { await api(`/api/sessions/${sid}/continue`, 'POST', {}) } finally { setBusy(false) } }
  return (
    <div className="notice warn cut-notice">
      <div>{e.text}</div>
      {open && <div className="cut-actions">
        <button className="primary" disabled={busy} onClick={() => void go()}>Continue</button>
        {cache?.cold && <span className="muted">This writes {kTokens(m!.context.used)} tokens to the cache again: about {moneyLong(cache.dollars.cold)}.</span>}
      </div>}
    </div>
  )
}

// Codinger's own lines about tasks, in Codinger's colour: the start is the agent's start_task
// call among the tool calls. The end shows where the agent hears of it, as it asked: in a
// message of its own ("via codinger"), or in a fold of your next message.
const START_TASK = 'mcp__codinger__start_task'
const NOTIFY: Record<string, string> = {
  next: 'The agent hears of its end with your next message.',
  turn: 'The agent asked for a message of its own when it ends.',
  interrupt: 'The agent asked to be interrupted when it ends.',
}

// Notices from before they carried the task id are known by their text.
const isTaskEnd = (e: Event) => e.t === 'notice' && (!!e.task || /^Task ".*" (ended|was stopped)/.test(e.text))

// The tasks a message tells of: by id, and by title for messages from before they kept the ids.
function taskIdsOf(e: Extract<Event, { t: 'user' }>): Set<string> {
  const out = new Set(e.tasks)
  for (const m of e.parts.map((p) => p.text).join('\n').matchAll(/^\[Coding?er\] Your task `([^`]+)` \("(.*?)"\)/gm)) { out.add(m[1]); out.add(m[2]) }
  return out
}

// A message from Codinger with the last lines of a task's log: the lines fold away, and a line
// that a progress bar redrew with \r shows only as it ended (older messages kept every redraw).
function CodingerText({ text }: { text: string }) {
  return <>{text.split(/\n?~~~\n([\s\S]*?)\n~~~/).map((x, i) => i % 2
    ? <details key={i} className="log-tail"><summary>Last lines of the log</summary><pre>{x.split('\n').map(lastDraw).filter(Boolean).slice(-8).join('\n')}</pre></details>
    : x.trim() && <div key={i} className="md" dangerouslySetInnerHTML={{ __html: renderText(x) }} />)}</>
}

// Why Codinger sent a message of its own: what the agent asked for when it started the task.
function viaCodinger(e: Extract<Event, { t: 'user' }>, tasks: Task[]): string {
  const ids = new Set([...taskIdsOf(e)].map(here))
  const t = tasks.find((x) => ids.has(x.id))
  return t?.notify === 'interrupt' ? 'The agent asked to be interrupted with a message when this task ended.'
    : t?.notify === 'next' ? 'Codinger told the agent with a message when this task ended.'
    : 'The agent asked to be told with a message when this task ended.'
}

// A task that ended: its title, how it ended and how long it ran. Open, it shows the command.
function TaskEnd({ id, text }: { id: string; text: string }) {
  const { tasks } = useStore()
  const [open, setOpen] = useState(false)
  const [log, setLog] = useState(false)
  const t = tasks.find((x) => x.id === here(id))
  return (
    <div className="tool codinger-line">
      <button className="tool-line" onClick={() => setOpen(!open)}>
        <span className="tool-icon"><TimerIcon size={13} /></span>
        <span className="tool-name">Task</span>
        <span className="tool-sum">{t ? `${t.title} · ${stateLabel(t)} · ran ${minutes(t.ended! - t.started)}` : `${id} ${text}`}</span>
        {t && <TaskMark t={t} onOpen={() => setLog(true)} />}
      </button>
      {open && (
        <div className="tool-body">
          {t ? <>
            <Code code={t.command} lang="bash" prompt />
            <TaskFoot onOpen={() => setLog(true)} />
          </> : <div className="muted"><i>Its log is gone.</i></div>}
        </div>
      )}
      {log && t && <TasksDialog first={t.id} onClose={() => setLog(false)} />}
    </div>
  )
}

// The agent's start_task call: the title and how it will hear of the end. Open, it shows the command.
function TaskStart({ b, result }: { b: Extract<Block, { type: 'tool_use' }>; result?: Extract<Event, { t: 'tool_result' }> }) {
  const { tasks } = useStore()
  const [open, setOpen] = useState(false)
  const [log, setLog] = useState(false)
  const id = result?.text.match(/^Started task `([^`]+)`/)?.[1]
  const t = id ? tasks.find((x) => x.id === here(id)) : undefined
  const notify = b.input?.notify ?? 'next'
  return (
    <div className={`tool codinger-line${result?.isError || (result && !id) ? ' err' : ''}${result ? '' : ' running'}`}>
      <button className="tool-line" onClick={() => setOpen(!open)}>
        <span className="tool-icon"><TimerIcon size={13} /></span>
        <span className="tool-name">Task</span>
        <span className="tool-sum">Started: {b.input?.title ?? b.input?.command} · tells the agent {notify === 'next' ? 'with your next message' : notify === 'turn' ? 'with a message' : 'by interrupting it'}</span>
        {t && <TaskMark t={t} onOpen={() => setLog(true)} />}
      </button>
      {open && (
        <div className="tool-body">
          <Code code={b.input?.command ?? ''} lang="bash" prompt />
          {result && !id && <pre className="tool-result">{result.text}</pre>}
          <TaskFoot note={NOTIFY[notify] + (id && !t ? ' Its log is gone.' : '')} onOpen={t ? () => setLog(true) : undefined} />
        </div>
      )}
      {log && t && <TasksDialog first={t.id} onClose={() => setLog(false)} />}
    </div>
  )
}

// The task's state at the end of its line; a click shows the task.
function TaskMark({ t, onOpen }: { t: Task; onOpen(): void }) {
  return <span className="tool-perm task-mark-btn" role="button" onClick={(ev) => { ev.stopPropagation(); onOpen() }}><StateMark t={t} /></span>
}

// Under the command: a note in italics, and on the right a button that shows the task.
function TaskFoot({ note, onOpen }: { note?: string; onOpen?(): void }) {
  return (
    <div className="task-foot">
      <i className="muted">{note}</i>
      {onOpen && <button className="icon-btn" title="Show the task" onClick={onOpen}><OpenIcon size={13} /></button>}
    </div>
  )
}

function BlockView({ sid, b, msg, f, synthetic }: { sid: string; b: Block; msg: string; f: Folded; synthetic?: boolean }) {
  if (b.type === 'text') {
    if (synthetic) return <div className="notice info md" dangerouslySetInnerHTML={{ __html: renderMd(b.text, sid) }} />
    return <AssistantMessage sid={sid} msg={msg} text={b.text} items={f.items} sent={f.sent.get(msg) ?? []} reacts={f.reacts.get(msg)} />
  }
  if (b.type === 'thinking') return <details className="thinking" open><summary>Thinking</summary><div className="md" dangerouslySetInnerHTML={{ __html: renderMd(b.text, sid) }} /></details>
  const perm = f.permOf.get(b.id)
  // Where an artifact was shown: a line of its own, which shows that version again.
  if (b.name === SHOW_ARTIFACT && !perm) return <ArtifactLine sid={sid} b={b} result={f.results.get(b.id)} />
  // What an agent shows you (an image, a video, a file): in view, under its line.
  if (b.name === SHOW_FILE && !perm) return <MediaLine sid={sid} b={b} result={f.results.get(b.id)} />
  // A message that waited for your OK: a block, with Send and Do not send, then what became of it.
  // A new session that is not a child (start_session) that waited for your OK: the same kind of block.
  const start = b.name === START_SESSION && !state.share ? heldIdOf(f.results.get(b.id)?.text) : undefined
  const enc = b.name === ENCRYPTION && !state.share ? heldIdOf(f.results.get(b.id)?.text) : undefined
  const app = b.name === OPEN_APP && !state.share ? heldIdOf(f.results.get(b.id)?.text) : undefined
  const chrome = b.name === USE_CHROME && !state.share ? heldIdOf(f.results.get(b.id)?.text) : undefined
  if (chrome) return <ChromeLine sid={sid} id={chrome} b={b} result={f.results.get(b.id)} />
  if (app) return <AppLine sid={sid} id={app} b={b} result={f.results.get(b.id)} />
  if (enc) return <EncryptionLine sid={sid} id={enc} b={b} result={f.results.get(b.id)} />
  if (start) return <StartLine sid={sid} id={start} b={b} result={f.results.get(b.id)} />
  const held = (b.name === 'mcp__codinger__send_message' || b.name === READ_SESSION) && !state.share ? heldIdOf(f.results.get(b.id)?.text) : undefined
  if (held) return <HeldLine sid={sid} id={held} b={b} result={f.results.get(b.id)} />
  if ((b.name === 'Agent' || b.name === 'Task') && !perm && !state.share) return <AgentTool sid={sid} msg={msg} b={b} result={f.results.get(b.id)} f={f} />
  return <ToolCall b={b} result={f.results.get(b.id)} resolution={perm ? f.resolved.get(perm.requestId) : undefined} />
}

const KINDS: [string, string, string][] = [
  ['edit', 'edit', 'edits'], ['command', 'command', 'commands'], ['read', 'read', 'reads'], ['search', 'search', 'searches'],
  ['web', 'web lookup', 'web lookups'], ['agent', 'agent', 'agents'], ['other', 'tool call', 'tool calls'],
  ['start', 'task started', 'tasks started'],
]
const kindOf = (name: string) =>
  /^(Edit|Write|NotebookEdit|MultiEdit)$/.test(name) ? 'edit'
  : name === 'Bash' ? 'command'
  : name === 'Read' ? 'read'
  : /^(Glob|Grep)$/.test(name) ? 'search'
  : /^Web/.test(name) ? 'web'
  : /^(Task|Agent)$/.test(name) ? 'agent'
  : name === START_TASK ? 'start'
  : 'other'

function tally(items: Item[], f: Folded): string {
  const n: Record<string, number> = {}
  let thinking = false, denied = 0, failed = 0, said = 0
  for (const { e, block } of items) {
    if (block?.type === 'thinking') thinking = true
    else if (block?.type === 'text') said++
    else if (block?.type === 'tool_use') {
      const k = kindOf(block.name)
      n[k] = (n[k] ?? 0) + 1
      const perm = f.permOf.get(block.id)
      if (perm && f.resolved.get(perm.requestId) === 'deny') denied++
      else if (f.results.get(block.id)?.isError) failed++
    } else if (e.t === 'permission' && f.resolved.get(e.requestId) === 'deny') denied++
  }
  const parts = thinking ? ['Thinking'] : []
  if (said) parts.push(`${said} ${said === 1 ? 'update' : 'updates'}`)
  for (const [k, one, many] of KINDS) if (n[k]) parts.push(`${n[k]} ${n[k] === 1 ? one : many}`)
  if (denied) parts.push(`${denied} denied`)
  if (failed) parts.push(`${failed} failed`)
  return parts.join(' · ')
}

function Activity({ sid, items, f, live }: { sid: string; items: Item[]; f: Folded; live: boolean }) {
  const [open, setOpen] = useState(false)
  const last = items[items.length - 1]
  return (
    <div className={`activity${open ? ' open' : ''}`} data-seqs={[...new Set(items.map((it) => it.e.seq))].join(',')}>
      <button className="tool-line activity-line" onClick={() => setOpen(!open)}>
        <span className="tool-icon"><ChevronIcon size={12} className="chevron" /></span>
        <span className="activity-sum">{tally(items, f)}</span>
      </button>
      {open
        ? <div className="activity-items">{items.map((it) => <ItemView key={it.key} sid={sid} item={it} f={f} />)}</div>
        : live && <div className="activity-items"><ItemView sid={sid} item={last} f={f} /></div>}
    </div>
  )
}

function UserTurn({ sid, e }: { sid: string; e: Extract<Event, { t: 'user' }> }) {
  const [editing, setEditing] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  // Comments, reactions and answers live beside what they answer; here they fold into one line.
  const [open, setOpen] = useState(false)
  const [showTasks, setShowTasks] = useState(false)
  const { tasks } = useStore()
  // A long message folds to its first lines until you ask for the rest.
  const [more, setMore] = useState(false)
  const [long, setLong] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = body.current, inner = box?.firstElementChild
    if (!box || !inner) return
    const ro = new ResizeObserver(() => { if (!box.classList.contains('open')) setLong(inner.scrollHeight > box.clientHeight + 1) })
    ro.observe(inner)
    return () => ro.disconnect()
  }, [editing])
  const run = async (f: () => Promise<void>) => {
    setBusy(true)
    try { await f() } finally { setBusy(false) }
  }
  if (editing) return <UserEdit sid={sid} e={e} onDone={() => setEditing(false)} />
  // Messages from other sessions show like your text; the rest fold into one line.
  const plain = (p: Part) => p.kind === 'text' || p.kind === 'mail'
  const replies = e.parts.filter((p) => !plain(p))
  const shown = open ? e.parts : e.parts.filter(plain)
  return (
    <div className="user-wrap" data-seq={e.seq} onMouseLeave={() => setConfirm(false)}>
    <div className={`user-turn${e.from ? ` other${e.from === 'mail' ? ' mail' : ''}` : ''}`}>
      {e.from && e.from !== 'mail' && <div className="from" title={e.from === 'codinger' ? viaCodinger(e, tasks) : undefined}>via {e.from === 'master' ? 'lead' : e.from}</div>}
      {e.via && <div className="from">sent from {e.via}</div>}
      {e.from !== 'codinger' && !!e.tasks?.length && (
        <div className="task-results">
          <button className={`replies-sum${showTasks ? ' open' : ''}`} title="These went to the agent with this message" onClick={() => setShowTasks(!showTasks)}>
            <ChevronIcon size={11} className="chevron" /> {e.tasks.length} {e.tasks.length === 1 ? 'task result' : 'task results'}
          </button>
          {showTasks && e.tasks.map((id) => <TaskEnd key={id} id={id} text="ended." />)}
        </div>
      )}
      {replies.length > 0 && (
        <button className={`replies-sum${open ? ' open' : ''}`} onClick={() => setOpen(!open)}>
          <ChevronIcon size={11} className="chevron" /> {repliesSummary(replies)}
        </button>
      )}
      <div ref={body} className={`user-body${long ? ' long' : ''}${more ? ' open' : ''}`}><div>
      {shown.map((p, i) => (
        <div
          key={i}
          className={`user-part ${p.kind}`}
          {...(p.kind === 'artifact' && sid ? { onClick: () => { showArtifactIn(sid, idFrom(machineOf(sid), p.anchor.artifact), p.anchor.v); revealArtifactNote(sid, `s${e.seq}.${e.parts.indexOf(p)}`) } } : {})}
          {...(p.kind === 'note' ? {
            onMouseEnter: () => focusPassage(sid, p),
            onMouseLeave: () => focusPassage(sid, null),
            onClick: () => {
              const el = rangesOfNote(sid, p)[0]?.startContainer.parentElement
              // A passage inside a closed "more details" section opens it first.
              for (let d = el?.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true
              el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
            },
          } : {})}
        >
          <PartHead p={p} sid={sid} />
          {p.text.trim() && (e.from === 'codinger' ? <CodingerText text={p.text} />
            // A message from another session takes comments, as the agent's text does: its id is "<seq>.<part>", as one block.
            : p.kind === 'mail' && sid ? <MailText sid={sid} msg={`${e.seq}.${e.parts.indexOf(p)}`} text={p.text} />
            : <WithPastes text={p.text} render={renderText} sid={sid} />)}
          <Thumbs images={p.images} sid={sid} />
          {/* The files that came with a message from another session: copies in this session's directory (server/mailfiles.ts). */}
          {p.kind === 'mail' && !!p.files?.length && <div className="mail-files">{p.files.map((f) => <FileChip key={f.path} sid={sid} name={f.name} path={f.path} />)}</div>}
        </div>
      ))}
      </div></div>
      {long && <button className="link user-more" onClick={() => setMore(!more)}>{more ? 'Show less' : 'Show more'}</button>}
    </div>
      {/* Edit and Delete rewind the agent's conversation: Claude Code and Codex can (server/session.ts rewind). */}
      {!state.share && [undefined, 'claude', 'codex'].includes(state.sessions.find((x) => x.id === sid)?.provider) && <div className="user-actions">
        <button className="icon-btn" title="Edit" disabled={busy} onClick={() => setEditing(true)}><PencilIcon size={13} /></button>
        {confirm
          ? <button className="link danger" disabled={busy} onClick={() => run(() => rewind(sid, e.seq))}>Delete from here</button>
          : <button className="icon-btn" title="Delete from here" disabled={busy} onClick={() => setConfirm(true)}><TrashIcon size={13} /></button>}
      </div>}
    </div>
  )
}

export function repliesSummary(parts: Part[]): string {
  const reactions = parts.flatMap((p) => (p.kind === 'note' || p.kind === 'artifact') && isReaction(p.text) && !p.images?.length ? [p.text.trim()] : [])
  const n = (k: Part['kind']) => parts.filter((p) => p.kind === k).length
  const comments = n('note') + n('artifact') - reactions.length
  const done = parts.reduce((s, p) => s + (p.kind === 'done' ? p.items.length : 0), 0)
  const dismissed = parts.reduce((s, p) => s + (p.kind === 'dismiss' ? p.items.length : 0), 0)
  const pending = parts.reduce((s, p) => s + (p.kind === 'pending' ? p.items.length : 0), 0)
  const verdicts = parts.reduce((s, p) => s + (p.kind === 'review' ? p.files.length : 0), 0)
  const lines = parts.reduce((s, p) => s + (p.kind === 'review' ? p.comments.length : 0), 0)
  const out: string[] = []
  const add = (k: number, one: string, many: string) => { if (k) out.push(`${k} ${k === 1 ? one : many}`) }
  const board = parts.reduce((s, p) => s + (p.kind === 'board' ? p.items.length : 0), 0)
  add(board, 'board reply', 'board replies'); add(verdicts, 'verdict', 'verdicts'); add(comments + lines, 'comment', 'comments'); add(reactions.length, 'reaction', 'reactions'); add(n('answer'), 'answer', 'answers'); add(done, 'done', 'done'); add(dismissed, 'dismissed', 'dismissed'); add(pending, 'left open', 'left open')
  return out.join(', ')
}

// An image or a video in a quote (passageQuote) shows as a small picture of it.
const QUOTED = /!\[\]\((\/api\/(?:images|media)\/[^)\s]+)\)/
const withMedia = (text: string, sid?: string) => text.split(QUOTED).map((s, i) => {
  if (i % 2 === 0) return s
  const kind = mediaKind(s)
  return kind === 'image' ? <img key={i} className="quote-media" src={media(s, sid ? machineOf(sid) : undefined)} alt="" />
    : kind === 'video' ? <video key={i} className="quote-media" src={media(s, sid ? machineOf(sid) : undefined)} preload="metadata" muted />
    : <span key={i}>{s.split('/').pop()}</span>
})

// Claude gets only the first words of a long quote; the "…" shows the rest, dimmed.
// words: how many words of it go (formatArtifactNote sends more of a quote from an artifact).
function SentQuote({ quote, words, sid }: { quote: string; words?: number; sid?: string }) {
  const [open, setOpen] = useState(false)
  const { head, rest } = splitQuote(quote, words)
  return (
    <div className={`sent-quote${open ? ' open' : ''}`}>
      {withMedia(head, sid)}
      {rest && (open
        ? <span className="quote-rest" title="Not sent to the agent">{rest}</span>
        : <button className="quote-more" title="Show the rest (not sent to the agent)" onClick={(ev) => { ev.stopPropagation(); setOpen(true) }}>…</button>)}
    </div>
  )
}

// Who sent a message from another session; a click shows that session.
function MailHead({ p }: { p: Extract<Part, { kind: 'mail' }> }) {
  const { sessions } = useStore()
  const title = sessions.find((s) => s.id === here(p.from))?.title ?? p.title
  const who = state.share ? <b>{title}</b> : <ToSession className="link mail-who" title="Show that session" id={here(p.from)}>{title}</ToSession>
  return (
    <div className="mail-head">
      <MailIcon size={12} />
      {p.decided ? <span>Your answer about a message to {who}</span>
        : p.waits ? <span>A message to {who} still waits</span>
        : p.idle ? <span>{who} ended its turn and is idle</span>
        : <span>{p.replyTo ? 'Reply from' : 'From'} {who}{p.relation && <span className="muted"> ({p.relation === 'parent' ? 'its parent' : 'its child'})</span>}{p.endTurn && <span className="muted"> · then ended its turn</span>}{p.interrupt && <span className="muted"> · sent during the turn</span>}</span>}
      {/* Inline markdown only: block elements would break the clamp to three lines. */}
      {p.replyTo && <div className="sent-quote mail-quote" dangerouslySetInnerHTML={{ __html: renderInline(p.replyTo.text) }} />}
    </div>
  )
}

// The text of a message from another session, which takes comments as the agent's text does (one
// block, "<seq>.<part>"): the passages of the comments you sent on it stay highlighted.
function MailText({ sid, msg, text }: { sid: string; msg: string; text: string }) {
  useStore()
  const ref = useRef<HTMLDivElement>(null)
  const sent = sentEventsOf(sid).flatMap((e) => e.t === 'user' ? e.parts.flatMap((p) => p.kind === 'note' && p.anchor.msg === msg ? [p.anchor] : []) : [])
  const key = JSON.stringify(sent)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setHighlights(`s:${sid}:${msg}`, 'sent', sent.flatMap((a) => rangesFor(a, el)))
    return () => setHighlights(`s:${sid}:${msg}`, 'sent', [])
  }, [key, text, sid, msg])
  return <div ref={ref} data-msg={msg} data-sid={sid}><div data-block="0"><WithPastes text={text} render={renderText} sid={sid} /></div></div>
}

export function PartHead({ p, sid }: { p: Part; sid?: string }) {
  return <>
    {p.kind === 'mail' && <MailHead p={p} />}
    {p.kind === 'note' && p.quote.trim() && <SentQuote sid={sid} quote={p.quote} />}
    {p.kind === 'artifact' && <div className="art-where"><ArtifactIcon size={12} /> <b>{p.anchor.artifact}</b>{p.anchor.v != null && ` v${p.anchor.v}`}{(p.anchor.pid || p.anchor.path) && <code>{p.anchor.pid ?? p.anchor.path}</code>}</div>}
    {p.kind === 'artifact' && p.quote.trim() && <SentQuote sid={sid} quote={p.quote} words={ARTIFACT_QUOTE_WORDS} />}
    {p.kind === 'dismiss' && <div className="sent-dismiss"><XIcon size={11} /> {p.items.map((i) => i.label).join(' · ')}</div>}
    {p.kind === 'pending' && <div className="sent-dismiss"><DashIcon size={11} /> Left open: {p.items.map((i) => i.label).join(' · ')}</div>}
    {p.kind === 'review' && <SentReview p={p} sid={sid} />}
    {p.kind === 'done' && p.items.some((i) => !i.text?.trim()) && <div className="sent-dismiss sent-done">{p.items.some((i) => i.code) ? <XIcon size={11} /> : <CheckIcon size={11} />} {p.items.filter((i) => !i.text?.trim()).map((i) => i.code != null ? `${i.label} (exit code ${i.code})` : i.label).join(' · ')}</div>}
    {/* An item with a problem: its label, then the problem as markdown. */}
    {p.kind === 'done' && p.items.filter((i) => i.text?.trim()).map((i, k) => <div key={k}>
      <div className="sent-dismiss sent-done"><CheckIcon size={11} /> {i.label}</div>
      <WithPastes text={i.text!} render={renderText} sid={sid} className="md sent-reply" />
    </div>)}
    {p.kind === 'board' && <SentBoard p={p} sid={sid} />}
    {p.kind === 'answer' && <div className="answer-q" dangerouslySetInnerHTML={{ __html: renderInline(p.question.split('\n')[0]) }} />}
    {p.kind === 'answer' && p.choices?.length ? <div className="answer-choices"><IconText text={p.choices.map(linkText).join('; ')} /></div> : null}
  </>
}

// Replies on the board (Board.tsx): each item's title, then what you did on it. A click opens the board.
function SentBoard({ p, sid }: { p: Extract<Part, { kind: 'board' }>; sid?: string }) {
  const open = () => { if (sid) { setPanel(sid, { tab: 'board' }); changed() } }
  return <>
    {p.items.map((i, k) => i.act === 'ask'
      ? <div key={k} className="sent-dismiss sent-board"><BoardIcon size={11} /> You asked for a board</div>
      : <div key={k} className="sent-board-item">
        <button className="link sent-dismiss sent-board" onClick={open}>{i.act === 'ack' || i.act === 'done' ? <CheckIcon size={11} /> : i.act === 'hide' ? <XIcon size={11} /> : <BoardIcon size={11} />} {i.title}{({ ack: ': got it', done: ': done', delegate: ': you decide', hide: ': hidden' } as Record<string, string>)[i.act] ?? ''}</button>
        {i.choices?.length ? <div className="answer-choices">{i.choices.join('; ')}</div> : null}
        {i.ticks?.map((t) => <div key={t.id} className="answer-choices">{t.done ? 'Ticked' : 'Took the tick off'}: {t.text}</div>)}
        {i.text?.trim() && <WithPastes text={i.text} render={renderText} sid={sid} className="md sent-reply" />}
      </div>)}
  </>
}

// Verdicts on the agent's changes and comments on lines (Review.tsx); a click opens the file.
function SentReview({ p, sid }: { p: Extract<Part, { kind: 'review' }>; sid?: string }) {
  const open = (path: string, line?: number) => sid && openFile(sid, line ? `${path}:${line}` : path, true)
  const files = (v: 'approve' | 'reject') => p.files.filter((f) => f.verdict === v)
  return <>
    {(['approve', 'reject'] as const).map((v) => files(v).length > 0 && (
      <div key={v} className={`sent-dismiss sent-verdict ${v}`}>{v === 'approve' ? <CheckIcon size={11} /> : <XIcon size={11} />} {files(v).map((f) => baseName(f.rel)).join(' · ')}</div>
    ))}
    {p.comments.map((c, i) => c.quote != null ? (
      // A comment or a reaction on a passage of a markdown document (MdDoc.tsx): the passage, then the comment.
      <div key={i} className="sent-line doc">
        {c.path === BOARD_PATH
          ? <button className="link sent-dismiss sent-board" onClick={() => { if (sid) { setPanel(sid, { tab: 'board' }); changed() } }}><BoardIcon size={11} /> Board</button>
          : <button className="link mono" onClick={() => sid && openFile(sid, `${c.path}:${c.line}`)}>{baseName(c.rel)}:{c.line}{c.end > c.line ? `–${c.end}` : ''}</button>}
        {c.reaction ? <span className="sent-react">{c.text.trim()}</span> : null}
        <SentQuote sid={sid} quote={c.quote} />
        {!c.reaction && <WithPastes text={c.text} render={renderText} sid={sid} className="md sent-reply" />}
      </div>
    ) : (
      <div key={i} className={`sent-line ${c.verdict}`}>
        <button className="link mono" onClick={() => open(c.path, c.old ? undefined : c.line)}>{baseName(c.rel)}:{c.line}{c.end > c.line ? `–${c.end}` : ''}</button>
        {c.verdict !== 'unsure' && <span className={`rv-word ${c.verdict}`}>{c.verdict}</span>}
        <WithPastes text={c.text} render={renderText} sid={sid} className="md sent-reply" />
      </div>
    ))}
  </>
}

// Edit a sent message: it and everything after it go, and the edited one is sent in its place.
function UserEdit({ sid, e, onDone }: { sid: string; e: Extract<Event, { t: 'user' }>; onDone(): void }) {
  // Every part keeps its quote or question; its text and images can change.
  // A message without plain text gets an empty box for some.
  const [parts, setParts] = useState<Part[]>(() => e.parts.some((p) => p.kind === 'text') ? e.parts : [...e.parts, { kind: 'text', text: '' }])
  const [busy, setBusy] = useState(false)
  const set = (i: number, patch: { text?: string; images?: ImageRef[] }) => setParts((ps) => ps.map((p, j) => j === i ? { ...p, ...patch } as Part : p))
  const kept = parts.filter((p) => p.kind === 'dismiss' || p.kind === 'pending' || p.kind === 'done' || p.kind === 'review' || p.text.trim() || p.images?.length || (p.kind === 'answer' && p.choices?.length))
  const submit = async () => {
    if (!kept.length || busy) return
    setBusy(true)
    try { await rewind(sid, e.seq, kept); onDone() } catch { setBusy(false) }
  }
  return (
    <div className="user-turn editing">
      {parts.map((p, i) => (
        <div key={i} className={`user-part ${p.kind}`}>
          <PartHead p={p} sid={sid} />
          {p.kind !== 'dismiss' && p.kind !== 'pending' && p.kind !== 'done' && p.kind !== 'review' && (
            <RichInput value={p.text} onChange={(text) => set(i, { text })} images={p.images ?? []} onImages={(images) => set(i, { images })}
              placeholder={p.kind === 'note' ? 'Comment' : p.kind === 'answer' ? 'Answer' : 'Message Claude'}
              autoFocus={i === parts.length - 1} minRows={1} machine={machineOf(sid)} uploadDir={cwdOf(sid)} onSubmit={submit} onEscape={onDone} />
          )}
        </div>
      ))}
      <div className="edit-actions">
        <button disabled={busy} onClick={onDone}>Cancel</button>
        <button className="primary" disabled={busy || !kept.length} onClick={submit}>Send</button>
      </div>
    </div>
  )
}

const TOOL_ICON: Record<string, (p: { size?: number }) => React.ReactElement> = {
  Bash: TerminalIcon, Read: FileIcon, Write: PencilIcon, Edit: PencilIcon, NotebookEdit: PencilIcon,
  Glob: SearchIcon, Grep: SearchIcon, WebFetch: GlobeIcon, WebSearch: GlobeIcon, Task: AgentsIcon, Agent: AgentsIcon, TodoWrite: ListIcon,
}

function summary(name: string, input: any): string {
  if (!input) return ''
  if (name === 'Bash') return input.command ?? ''
  if (input.file_path) return shortPath(input.file_path)
  const v = input.pattern ?? input.url ?? input.query ?? input.description ?? input.prompt
  return typeof v === 'string' ? v : Object.keys(input).length ? JSON.stringify(input) : ''
}

const RESOLUTION: Record<string, { Icon: (p: { size?: number }) => React.ReactElement; title: string }> = {
  allow: { Icon: CheckIcon, title: 'Allowed' },
  always: { Icon: CheckIcon, title: 'Always allowed' },
  deny: { Icon: BlockIcon, title: 'Denied' },
  cancelled: { Icon: DashIcon, title: 'Approval cancelled' },
}

function ToolCall({ b, result, resolution }: { b: Extract<Block, { type: 'tool_use' }>; result?: Extract<Event, { t: 'tool_result' }>; resolution?: string }) {
  if (b.name === START_TASK && !resolution) return <TaskStart b={b} result={result} />
  if (MAIL_TOOL[b.name] && !resolution) return <MailTool b={b} result={result} />
  return <AnyTool b={b} result={result} resolution={resolution} />
}

// The agent's messages to other sessions, and the sessions it started, in Codinger's colour.
const READ_SESSION = 'mcp__codinger__read_session'
const USE_CHROME = 'mcp__codinger__use_chrome'
const OPEN_APP = 'mcp__codinger__open_app'
const ENCRYPTION = 'mcp__codinger__hub_encryption'
const START_SESSION = 'mcp__codinger__start_session'
const MAIL_TOOL: Record<string, string> = {
  mcp__codinger__send_message: 'Message', mcp__codinger__reply: 'Reply', mcp__codinger__spawn_session: 'New session', mcp__codinger__start_session: 'New session', mcp__codinger__stop_session: 'Stop', mcp__codinger__archive_session: 'Archive', mcp__codinger__edit_queue: 'Queue',
}
// What an edit_queue call did, by its action.
const QUEUE_ACTION: Record<string, string> = { list: 'Messages waiting for', remove: 'Took back a message to', flush: 'Took back all messages to', replace: 'Changed a message to', send_now: 'Sent into the turn of' }

function MailTool({ b, result }: { b: Extract<Block, { type: 'tool_use' }>; result?: Extract<Event, { t: 'tool_result' }> }) {
  const { sessions, events } = useStore()
  const [open, setOpen] = useState(false)
  const i = b.input ?? {}
  // A reply goes to whoever sent the message it answers.
  const to = i.to ?? i.id ?? (b.name === 'mcp__codinger__reply' ? replyTarget(events, String(i.message_id ?? '')) : undefined)
  const spawned = result?.text.match(/^(?:Started|The user started your session) `([^`]+)`/)?.[1]
  const target = sessions.find((s) => s.id === here(String(spawned ?? to)))
  const name = target?.title ?? i.title ?? to ?? ''
  const text = String(i.message ?? i.prompt ?? '')
  return (
    <div className={`tool codinger-line${target ? ' has-go' : ''}${result?.isError ? ' err' : ''}${result ? '' : ' running'}`}>
      <button className="tool-line" onClick={() => setOpen(!open)}>
        <span className="tool-icon">{target ? <img className="tool-critter" src={critterUrl(target.look)} alt="" /> : <MailIcon size={13} />}</span>
        <span className="tool-name">{i.interrupt === true ? 'Interrupt' : MAIL_TOOL[b.name]}</span>
        <span className="tool-sum">{b.name === 'mcp__codinger__stop_session' ? `Stopped ${name}` : b.name === 'mcp__codinger__edit_queue' ? `${QUEUE_ACTION[String(i.action)] ?? 'Queue of'} ${name}${text ? `: ${text.split('\n')[0]}` : ''}` : `${b.name === 'mcp__codinger__spawn_session' || b.name === START_SESSION || b.name === 'mcp__codinger__archive_session' ? '' : 'To '}${name}${text ? `: ${text.split('\n')[0]}` : ''}`}</span>
      </button>
      {/* Beside the line, not in it: a link in a button does not work as a link in each browser. */}
      {target && <ToSession className="tool-go" id={target.id} title="Show that session" aria-label="Show that session"><OpenIcon size={12} /></ToSession>}
      {open && (
        <div className="tool-body">
          {text && <div className="md" dangerouslySetInnerHTML={{ __html: renderText(text) }} />}
          {result && <pre className="tool-result">{result.text}</pre>}
        </div>
      )}
    </div>
  )
}

// A send_message call whose message waited for your OK, or a read_session call whose read
// waited: the block while it waits; after your answer, the same block as sent or not sent.
// Without either (an older log), the plain line.
function HeldLine({ sid, id, b, result }: { sid: string; id: string; b: Extract<Block, { type: 'tool_use' }>; result?: Extract<Event, { t: 'tool_result' }> }) {
  const { sessions } = useStore()
  const ask = sendAsksOf(sessions, sid).find((a) => a.mail.id === id)
  if (ask) return <HoldCard to={ask.to} x={ask.mail} />
  const out = sessions.find((s) => s.id === sid)?.outbox?.find((x) => x.id === id)
  if (out) return <RemoteHold sid={sid} x={out} />
  const sent = sessions.find((s) => s.id === sid)?.sendAnswers?.[id]
  if (sent != null && b.name === READ_SESSION) return <ReadDone to={String(b.input?.id ?? '')} turns={Number(b.input?.turns) || 1} maxChars={Math.min(Number(b.input?.max_chars) || 3000, 20000)} allowed={sent} />
  if (sent != null) return <HoldDone to={String(b.input?.to ?? '')} text={String(b.input?.message ?? '')} sent={sent} />
  return <MailTool b={b} result={result} />
}

// A start_session call that waited for your OK: the block, before and after your answer.
// Without the request (an older log), the plain line.
function StartLine({ sid, id, b, result }: { sid: string; id: string; b: Extract<Block, { type: 'tool_use' }>; result?: Extract<Event, { t: 'tool_result' }> }) {
  const { sessions } = useStore()
  const a = sessions.find((s) => s.id === sid)?.starts?.find((x) => x.id === id)
  return a ? <StartCard sid={sid} a={a} /> : <MailTool b={b} result={result} />
}

function AppLine({ sid, id, b, result }: { sid: string; id: string; b: Extract<Block, { type: 'tool_use' }>; result?: Extract<Event, { t: 'tool_result' }> }) {
  const { sessions } = useStore()
  const a = sessions.find((s) => s.id === sid)?.apps?.find((x) => x.id === id)
  return a ? <AppAsk key={a.id} sid={sid} a={a} /> : <ToolCall b={b} result={result} />
}

function ChromeLine({ sid, id, b, result }: { sid: string; id: string; b: Extract<Block, { type: 'tool_use' }>; result?: Extract<Event, { t: 'tool_result' }> }) {
  const { sessions } = useStore()
  const a = sessions.find((s) => s.id === sid)?.chromeAsks?.find((x) => x.id === id)
  return a ? <ChromeCard sid={sid} a={a} /> : <ToolCall b={b} result={result} />
}

function EncryptionLine({ sid, id, b, result }: { sid: string; id: string; b: Extract<Block, { type: 'tool_use' }>; result?: Extract<Event, { t: 'tool_result' }> }) {
  const { sessions } = useStore()
  const a = sessions.find((s) => s.id === sid)?.e2eAsks?.find((x) => x.id === id)
  return a ? <EncryptionAsk sid={sid} a={a} /> : <ToolCall b={b} result={result} />
}

// The sender of a message a session got, by the message's id (ids are unique across sessions).
function replyTarget(events: Record<string, Event[]>, id: string): string | undefined {
  for (const e of Object.values(events).flat()) if (e.t === 'user') for (const p of e.parts) if (p.kind === 'mail' && p.id === id) return p.from
  return undefined
}

function AnyTool({ b, result, resolution }: { b: Extract<Block, { type: 'tool_use' }>; result?: Extract<Event, { t: 'tool_result' }>; resolution?: string }) {
  const [open, setOpen] = useState(false)
  // A published transcript with one line for each call has nothing more to show.
  const line = state.share?.tools === 'line'
  const name = b.name.replace(/^mcp__([^_]+)__/, '$1·')
  const Icon = TOOL_ICON[b.name] ?? ToolIcon
  const r = resolution ? RESOLUTION[resolution] : null
  return (
    <div className={`tool${result?.isError ? ' err' : ''}${result ? '' : ' running'}${resolution ? ` perm-${resolution}` : ''}`}>
      <button className={`tool-line${line ? ' static' : ''}`} onClick={() => { if (!line) setOpen(!open) }}>
        <span className="tool-icon"><Icon size={13} /></span>
        <span className="tool-name">{name}</span>
        <span className="tool-sum">{summary(b.name, b.input).split('\n')[0]}</span>
        {r && <span className="tool-perm" title={r.title}><r.Icon size={12} /></span>}
      </button>
      {open && (
        <div className="tool-body">
          {b.name === 'Edit' && b.input?.old_string != null
            ? <Diff path={b.input.file_path} del={b.input.old_string} add={b.input.new_string} />
            : typeof b.input?.diff === 'string' ? <Code code={b.input.diff} lang="diff" />
            : b.name === 'Write' ? <Code code={b.input?.content ?? ''} lang={langOfPath(b.input?.file_path)} />
            : b.name === 'Bash' ? <Code code={b.input?.command ?? ''} lang="bash" prompt />
            : <pre>{JSON.stringify(b.input, null, 2)}</pre>}
          {result && <pre className="tool-result">{result.text || '(no output)'}</pre>}
        </div>
      )}
    </div>
  )
}

// An Agent call. Open, it shows the prompt and the agent's answer as messages (you can select,
// react and comment, as on the agent's own text), and between them what the subagent did: its
// text and its tool calls (server/subagent.ts), asked for again every few seconds while it runs.
// The id of a comment's message is the call's, with ":p" (the prompt) or ":r" (the answer).
const agentIdOf = (text?: string) => text?.match(/\bagentId: ([\w-]+)/)?.[1] ?? null
function AgentTool({ sid, msg, b, result, f }: { sid: string; msg: string; b: Extract<Block, { type: 'tool_use' }>; result?: Extract<Event, { t: 'tool_result' }>; f: Folded }) {
  const { sessions } = useStore()
  const [open, setOpen] = useState(false)
  const [act, setAct] = useState<AgentActivity | null | undefined>(undefined)
  const agent = agentIdOf(result?.text)
  const bg = !!agent && !!sessions.find((s) => s.id === sid)?.background?.some((t) => t.id === agent)
  const running = !result || bg
  const [steps, setSteps] = useState<boolean | null>(null)   // null: open while it runs
  useEffect(() => {
    if (!open) return
    let stop = false, timer = 0
    const q = new URLSearchParams({ tool: b.id, ...(agent ? { agent } : {}) })
    const load = () => api<AgentActivity | null>(`/api/sessions/${sid}/agent?${q}`, 'GET')
      .then((a) => { if (!stop) setAct(a) }, () => { if (!stop) setAct((x) => x ?? null) })
      .finally(() => { if (!stop && running) timer = window.setTimeout(load, 3000) })
    load()
    return () => { stop = true; clearTimeout(timer) }
  }, [open, sid, b.id, agent, running])
  const i = b.input ?? {}
  const list = act?.steps ?? []
  // Its answer: its last text, once it ended. A call that ended without a transcript: the result.
  const lastText = running ? -1 : list.map((s) => s.type).lastIndexOf('text')
  const answer = lastText >= 0 ? (list[lastText] as { text: string }).text
    : !running && act === null && result && !result.text.startsWith('Async agent launched') ? result.text.replace(/\n?agentId: [\s\S]*$/, '') : ''
  const shown = list.filter((_, k) => k !== lastText)
  const calls = shown.filter((s) => s.type === 'tool').length
  const stepsOpen = steps ?? running
  return (
    <div className={`tool agent-tool${result?.isError ? ' err' : ''}${running ? ' running' : ''}${open ? ' open' : ''}`} data-tool={b.id}>
      <button className="tool-line" onClick={() => setOpen(!open)}>
        <span className="tool-icon"><AgentsIcon size={13} /></span>
        <span className="tool-name">Agent</span>
        <span className="tool-sum">{String(i.description ?? i.prompt ?? '').split('\n')[0]}</span>
        {i.subagent_type && i.subagent_type !== 'general-purpose' && <span className="agent-type">{i.subagent_type}</span>}
      </button>
      {open && (
        <div className="tool-body agent-body">
          <div className="agent-head">Prompt{i.run_in_background ? ' · runs in the background' : ''}{i.model ? ` · ${i.model}` : ''}</div>
          <AssistantMessage sid={sid} msg={`${msg}:p`} text={String(i.prompt ?? '')} items={f.items} sent={f.sent.get(`${msg}:p`) ?? []} reacts={f.reacts.get(`${msg}:p`)} />
          {act === undefined ? <div className="agent-head muted">Loading its activity…</div>
            : act === null ? <div className="agent-head muted">{running ? 'Its activity shows when it starts.' : 'Its activity is gone.'}</div>
            : (
              <div className={`agent-steps${stepsOpen ? ' open' : ''}`}>
                <button className="tool-line agent-steps-line" onClick={() => setSteps(!stepsOpen)}>
                  <span className="tool-icon"><ChevronIcon size={12} className="chevron" /></span>
                  <span className="activity-sum">Activity · {calls} {calls === 1 ? 'tool call' : 'tool calls'}{running ? ' so far' : ''}</span>
                </button>
                {stepsOpen && (
                  <div className="activity-items">
                    {shown.map((s, k) => s.type === 'text'
                      ? <div key={k} className="agent-say md" dangerouslySetInnerHTML={{ __html: renderMd(s.text, sid) }} />
                      : <AnyTool key={s.id} b={{ type: 'tool_use', id: s.id, name: s.name, input: s.input }}
                          result={s.result != null ? { t: 'tool_result', toolUseId: s.id, text: s.result, isError: !!s.isError } as Extract<Event, { t: 'tool_result' }> : undefined} />)}
                    {running && <div className="agent-head muted">Running…</div>}
                  </div>
                )}
              </div>
            )}
          {answer && <>
            <div className="agent-head">Answer</div>
            <AssistantMessage sid={sid} msg={`${msg}:r`} text={answer} items={f.items} sent={f.sent.get(`${msg}:r`) ?? []} reacts={f.reacts.get(`${msg}:r`)} />
          </>}
        </div>
      )}
    </div>
  )
}

export function Code({ code, lang, prompt, className }: { code: string; lang?: string; prompt?: boolean; className?: string }) {
  return <pre className={`hljs${className ? ` ${className}` : ''}`} dangerouslySetInnerHTML={{ __html: (prompt ? '<span class="hljs-meta">$</span> ' : '') + highlight(code, lang) }} />
}

function Diff({ path, del, add }: { path?: string; del: string; add: string }) {
  const lang = langOfPath(path)
  return <div className="diff"><Code className="del" code={del} lang={lang} /><Code className="add" code={add} lang={lang} /></div>
}

function PermissionCard({ sid, e, resolution }: { sid: string; e: PermEvent; resolution?: string }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const provider = useStore().sessions.find((s) => s.id === sid)?.provider
  const agent = provider ? PROVIDER_NAMES[provider].name : 'Claude'
  const decide = async (decision: 'allow' | 'always' | 'deny') => {
    setBusy(true)
    try { await api(`/api/sessions/${sid}/permission`, 'POST', { requestId: e.requestId, decision, message: reason }) } finally { setBusy(false) }
  }
  const detail = e.toolName === 'Bash' ? e.input?.command : e.input?.file_path ?? JSON.stringify(e.input, null, 2)
  if (resolution) {
    const r = RESOLUTION[resolution]
    const Icon = TOOL_ICON[e.toolName] ?? ToolIcon
    return (
      <div className={`tool perm-${resolution}`}>
        <div className="tool-line">
          <span className="tool-icon"><Icon size={13} /></span>
          <span className="tool-name">{e.toolName}</span>
          <span className="tool-sum">{summary(e.toolName, e.input).split('\n')[0]}</span>
          {r && <span className="tool-perm" title={r.title}><r.Icon size={12} /></span>}
        </div>
      </div>
    )
  }
  // A sign-in request (an MCP url elicitation) has a page to open; Allow tells the agent that the user signed in.
  const url = typeof e.input?.url === 'string' && /^https?:\/\//.test(e.input.url) ? e.input.url as string : null
  return (
    <div className="perm">
      <div className="perm-head">{agent} wants to use <b>{e.toolName}</b>{e.description ? <>: {e.description}</> : null}</div>
      {url ? <p className="perm-url"><a href={url} target="_blank" rel="noreferrer">Open the sign-in page</a>, sign in, then press I signed in.</p>
        : e.toolName === 'Bash' ? <Code code={detail ?? ''} lang="bash" /> : <pre>{detail}</pre>}
      {e.toolName === 'Edit' && e.input?.old_string != null && <Diff path={e.input.file_path} del={e.input.old_string} add={e.input.new_string} />}
      <div className="perm-actions">
        <button className="primary" disabled={busy} onClick={() => decide('allow')}>{url ? 'I signed in' : 'Allow'}</button>
        {e.canAlways && <button disabled={busy} onClick={() => decide('always')}>Always allow</button>}
        <input placeholder="Reason" value={reason} onChange={(x) => setReason(x.target.value)} onKeyDown={(x) => { if (x.key === 'Enter') void decide('deny') }} />
        <button className="danger" disabled={busy} onClick={() => decide('deny')}>Deny</button>
      </div>
    </div>
  )
}
