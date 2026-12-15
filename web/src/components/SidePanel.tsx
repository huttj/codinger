// The panel beside a session, one tab at a time: its board (Board, Board.tsx), its questions and items (Issues, AttentionPanel.tsx),
// what its agent showed (Artifacts, Artifacts.tsx), and its files (Files, FileBrowser.tsx).
// wide: it takes the conversation's place too, because you asked or because the two do not fit
// side by side (auto). swap: it takes the large space, and the conversation the column at the side.
// A tab you opened stays mounted, so it keeps its place when you come back.

import { useRef, useState } from 'react'
import { type PanelTab } from '../store.ts'
import { useItems } from '../items.ts'
import { ArtifactIcon, ArtifactPane, NarrowIcon, WideIcon } from './Artifacts.tsx'
import { AttentionPanel, ItemCount } from './AttentionPanel.tsx'
import { FileBrowser } from './FileBrowser.tsx'
import { Board, BoardCount } from './Board.tsx'
import { BoardIcon } from './BoardIcons.tsx'
import { useReview } from './Review.tsx'
import { FolderIcon, PanelIcon, SwapIcon } from './Icons.tsx'
import { dragSwap } from '../panelDrag.ts'
import type { SessionMeta } from '../../../shared/types.ts'

const LABEL: Record<PanelTab, string> = { board: 'Board', preview: 'Artifacts', files: 'Files', items: 'Issues' }
const ICON: Record<PanelTab, React.ReactNode> = { board: <BoardIcon size={13} />, preview: <ArtifactIcon size={13} />, files: <FolderIcon size={13} />, items: <PanelIcon size={13} /> }

// full: the session's width, which the panel takes when wide. swap: the panel is in the large space
// and the conversation in the column at the side (SessionView.tsx).
type Props = { m: SessionMeta; tab: PanelTab; tabs: PanelTab[]; width: number; full: number; wide: boolean; auto: boolean; swap: boolean; onTab(t: PanelTab): void; onWide(): void; onSwap(): void; onAcross(): void; onHide(): void }

export function SidePanel({ m, tab, tabs, width, full, wide, auto, swap, onTab, onWide, onSwap, onAcross, onHide }: Props) {
  const [seen, setSeen] = useState<Set<PanelTab>>(() => new Set([tab]))
  if (!seen.has(tab)) setSeen(new Set([...seen, tab]))
  const waiting = useItems(m.id).filter((i) => i.status === 'open')
  const left = useReview(m).n.left
  // A drag on the tab row swaps the panel and the conversation, as the swap button does, or (a drop
  // at the far end) moves the panel to the other side at its own size (panelDrag.ts).
  // Hide it with a click on the splitter, on the panel button in the session's head, or on the tab that shows.
  const aside = useRef<HTMLElement>(null)
  const grab = (e: React.PointerEvent<HTMLDivElement>) => {
    if (wide) return
    const body = aside.current?.parentElement
    dragSwap(e, { col: aside.current, other: body?.querySelector<HTMLElement>(':scope > .session-main') ?? null, swap: onSwap, across: onAcross })
  }
  return (
    <aside ref={aside} className={`side-panel${wide ? ' wide' : ''}`} style={wide || swap ? undefined : { width }} data-pid="side-panel">
      <div className="panel-tabs" role="tablist" onPointerDown={grab}>
        {tabs.map((t) => (
          <button key={t} role="tab" aria-selected={t === tab} className={`panel-tab${t === tab ? ' on' : ''}`} data-pid={`panel-tab-${t}`} onClick={() => onTab(t)}>
            {ICON[t]}<span>{LABEL[t]}</span>{t === 'items' && waiting.length > 0 && <ItemCount items={waiting} />}{t === 'board' && <BoardCount sid={m.id} />}{t === 'files' && left > 0 && <span className="count rv-count">{left}</span>}
          </button>
        ))}
        <span className="grow" />
        {!auto && !wide && <button className={`icon-btn${swap ? ' on' : ''}`} data-pid="panel-swap" aria-pressed={swap} data-tip={swap ? 'Give the conversation the large space' : 'Give this the large space, and the conversation the side'} onClick={onSwap}><SwapIcon size={14} /></button>}
        {!auto && <button className="icon-btn" data-tip={wide ? 'Show the conversation' : 'Use the full width'} onClick={onWide}>{wide ? <NarrowIcon size={14} /> : <WideIcon size={14} />}</button>}
      </div>
      {tabs.filter((t) => seen.has(t)).map((t) => (
        <div key={t} className="panel-body" hidden={t !== tab}>
          {t === 'board' ? <Board sid={m.id} visible={t === tab} /> : t === 'preview' ? <ArtifactPane sid={m.id} openChat={() => { if (auto) onHide(); else if (wide) onWide() }} /> : t === 'files' ? <FileBrowser m={m} width={wide ? full : swap ? full - width : width} /> : <AttentionPanel sid={m.id} />}
        </div>
      ))}
    </aside>
  )
}
