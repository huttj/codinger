// Images pasted into a reply sit in its text where they were pasted, as
// markdown image links to the uploaded file. Claude gets the text and the
// images in that order; sent messages render them in place. The link's text has the size of
// the image ("image 1200x800"), so its place has the right width before it loads.

const TOKEN = /!\[([^\]\n]*)\]\((\/api\/images\/\w+\.(?:png|jpg|gif|webp))\)/g

export type ImageSize = { w: number; h: number }
export const imageToken = (url: string, size?: ImageSize | null) => `![image${size ? ` ${size.w}x${size.h}` : ''}](${url})`
// The size in the text of an image link; null in one from before sizes.
export function imageSize(alt: string): ImageSize | null {
  const m = /^image ([1-9]\d{0,4})x([1-9]\d{0,4})$/.exec(alt)
  return m && { w: +m[1], h: +m[2] }
}

// The text cut into runs of text and images, in order.
export function splitImages(text: string): ({ text: string } | { url: string; size: ImageSize | null })[] {
  const out: ReturnType<typeof splitImages> = []
  let last = 0
  for (const m of text.matchAll(TOKEN)) {
    if (m.index! > last) out.push({ text: text.slice(last, m.index) })
    out.push({ url: m[2], size: imageSize(m[1]) })
    last = m.index! + m[0].length
  }
  if (last < text.length) out.push({ text: text.slice(last) })
  return out
}

// For places that show text only.
export const withoutImages = (text: string) => text.replace(TOKEN, '[image]')

export const mediaTypeOf = (url: string) => `image/${url.split('.').pop()!.replace('jpg', 'jpeg')}`
