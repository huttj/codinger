// A workspace's icon (shared/wsicons.ts). A name that is not there shows layers.

import { WS_ICONS } from '../../../shared/wsicons.ts'
export { WS_ICON_NAMES } from '../../../shared/wsicons.ts'

export function WsIcon({ name, size = 15 }: { name?: string; size?: number }) {
  const body = WS_ICONS[name ?? ''] ?? WS_ICONS.layers
  return <svg className="icon ws-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden dangerouslySetInnerHTML={{ __html: body }} />
}
