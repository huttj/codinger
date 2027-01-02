// Pictures of the parts that a published version changed, for the family graph on Prolifica. The
// Publish menu asks for them; an agent takes them (scripts/part-picture.mjs), looks at each one, and
// sends them with the send_feature_pictures tool. Codinger uploads them: agents never get its token.
import fs from 'node:fs'
import path from 'node:path'
import { partKey, type PicturesWanted, type PictureIn } from './artifacts.ts'

const SCRIPT = path.resolve(import.meta.dirname, '../scripts/part-picture.mjs')

// What the agent is asked after the publish. host: where artifacts run on this machine.
export function picturesPrompt(w: PicturesWanted, host: string): string {
  const url = `${host}/${encodeURIComponent(w.name)}@${w.local}/`
  return `[Codinger] The user published the artifact "${w.title}" to Prolifica (${w.url}, v${w.version}) and asked for pictures of what changed. The family graph there shows them.

${w.parts.length ? `The parts this version changed:\n${w.parts.map((p) => `- \`${p.part}\`: ${p.what}`).join('\n')}`
    : `This version does not name the parts it changed.${w.note ? ` Its note says: "${w.note}".` : ''} ${w.canName ? 'Find them in the page (their `data-pid` names, at most 6, the most important ones), and give `what` with each picture.' : 'Prolifica takes pictures only of named parts, so tell the user that there is nothing to take.'}`}

1. Take a light and a dark picture of each part, from the version that went up:
   \`node ${JSON.stringify(SCRIPT)} --url ${JSON.stringify(url)} --part <part> --out <a new temp folder>\`
   When the change shows only in a state (an open menu, a filter that is on), add \`--js "<code that brings the page to it>"\`. When the part has no data-pid, or what opens is outside of it, add \`--selector "<css>"\`.
2. Look at each picture with your Read tool. It must show the change, and not be blank, cut off or still loading. Take it again when it does not. Leave out a part that you cannot show.
3. Check that no picture shows private data that the page itself does not show to its readers.
4. Send them in one call: send_feature_pictures with name "${w.name}", v ${w.local}, and the pictures.

If you are in the middle of other work, go on with it: give this whole message to a subagent in the background, when you have subagents. Do that too when your context is large, so that the pictures do not go into it.

Do not change the artifact, and do not publish anything else. At the end, tell the user in one or two sentences which parts have pictures, and which do not and why.`
}

const MAX = 1024 * 1024
const isImage = (b: Buffer) => b.subarray(0, 4).toString('latin1') === '\x89PNG' || (b[0] === 0xff && b[1] === 0xd8) || (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP')

// The pictures as the tool gets them (paths), read and checked. Throws with what is wrong.
export function readPictures(list: unknown, cwd: string): PictureIn[] {
  if (!Array.isArray(list) || !list.length) throw new Error('Give pictures: [{part, light, dark}].')
  const read = (p: unknown) => {
    if (typeof p !== 'string' || !p.trim()) return undefined
    const file = path.resolve(cwd, p)
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`There is no file ${file}.`)
    if (fs.statSync(file).size > MAX) throw new Error(`${file} is over 1 MB. Take a smaller one.`)
    const b = fs.readFileSync(file)
    if (!isImage(b)) throw new Error(`${file} is not a PNG, JPEG or WebP picture.`)
    return b
  }
  return list.slice(0, 40).map((x) => {
    const part = String(x?.part ?? '').trim(), light = read(x?.light), dark = read(x?.dark)
    if (!part || !partKey(part)) throw new Error('Each picture needs a part.')
    if (!light && !dark) throw new Error(`Give light, dark or both for "${part}".`)
    return { part, what: String(x?.what ?? '').replace(/\s+/g, ' ').trim().slice(0, 600) || undefined, light, dark }
  })
}
