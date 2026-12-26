// In a list, a cloud after the name of what is on another machine. id: an artifact's name or a session's
// id, as this page knows it. On the web no machine is this page's own, so there it shows nothing.

import { labelOf, machineOf, state } from '../store.ts'
import { CloudIcon } from './Icons.tsx'

export function FarMark({ id }: { id: string }) {
  const m = machineOf(id)
  if (!m || state.web) return null
  return <span className="far-mark" aria-label={`On ${labelOf(m)}`} data-tip={`On ${labelOf(m)}`} data-tip-at="right"><CloudIcon size={13} /></span>
}
