// A Lucide icon in a text that an agent writes: ":lucide-circle-check:". The page draws it
// (web/src/lucide.ts); where only plain text can show (a push, a quote), stripIcons takes it off.
export const ICON_CODE = /:lucide-([a-z0-9]+(?:-[a-z0-9]+)*):/
const ALL = new RegExp(ICON_CODE, 'g')
export const stripIcons = (s: string) => s.includes(':lucide-') ? s.replace(new RegExp(`${ALL.source}[ \\t]?`, 'g'), '').trimEnd() : s
