// Markdown as plain text, for a short piece of a message on one line (the results of the palette).

// Takes off the marks of markdown and the tags of the agent's sections (<answer>, <details
// title="...">), and keeps their words. Code keeps its content as it is. urls: keep a link's address after its text.
export function plainMd(md: string, urls = false): string {
  const code: string[] = []
  const keep = (s: string) => `\u0000${code.push(s) - 1}\u0000`
  return md
    .replace(/^[ \t]*(```|~~~)[^\n]*\n([\s\S]*?)(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, (_, _f, body: string) => keep(body))
    .replace(/(`+)([^\n]*?[^`\n])\1(?!`)/g, (_, _t, body: string) => keep(body.trim()))
    .replace(/:lucide-[a-z0-9-]+:[ \t]?/g, '')
    .replace(/<\/?(?:answer|details|consider|ask|draft|review|run|raise|close)\b((?:"[^"]*"|[^">])*)>/g, (_, attrs: string) => {
      const title = /\btitle="([^"]*)"/.exec(attrs)?.[1]
      return title ? ` ${title}: ` : ' '
    })
    .replace(/!?\[((?:[^[\]]|\[[^\]]*\])*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"]*")?\)/g, (_, text: string, url: string) => urls ? `${text} (${keep(url)})` : text)
    .replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/gm, '')
    .replace(/^[ \t]*(?:>[ \t]?)+/gm, '')
    .replace(/^[ \t]*(?:#{1,6}|[-*+])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, '')
    .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_, row: string) => row.replace(/\|/g, ' '))
    .replace(/(\*\*|~~)(?=\S)([^\n]*?\S)\1/g, '$2')
    .replace(/(?<![\w*])([*_]{1,2})(?=[^\s*_])([^\n]*?[^\s*_])\1(?![\w*])/g, '$2')
    .replace(/\u0000(\d+)\u0000/g, (_, i) => code[Number(i)])
}

// The plain text of a message to show around the words of a query. Words that are only in a link's
// address keep the addresses; words that are only in other markup keep the text as it is.
export function plainFor(md: string, words: string[]): string {
  const has = (t: string) => { const low = t.toLowerCase(); return words.every((w) => low.includes(w.toLowerCase())) }
  const plain = plainMd(md)
  if (has(plain)) return plain
  const withUrls = plainMd(md, true)
  return has(withUrls) ? withUrls : md
}
