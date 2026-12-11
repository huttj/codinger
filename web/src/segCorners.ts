// A segment bar that wraps (.seg.wrap): the buttons at its four corners get the classes c-tl,
// c-tr, c-bl and c-br, and round only those corners (styles.css). A square button in a rounded
// corner of the bar makes the corner look broken: the bar cuts the button at its own radius, but
// the 1px grey line inside follows the square corner (~/.claude/ui-style-guide.md, section 2).
// The marks follow each render (React sets className again) and each change of the bar's size.

import { useLayoutEffect, useRef } from 'react'

const CORNERS = ['c-tl', 'c-tr', 'c-bl', 'c-br']

export function useSegCorners<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const bar = ref.current
    if (!bar) return
    const mark = () => {
      const buttons = [...bar.children].filter((c): c is HTMLElement => c instanceof HTMLElement)
      for (const b of buttons) b.classList.remove(...CORNERS)
      if (!buttons.length) return
      const tops = buttons.map((b) => b.offsetTop)
      const top = buttons.filter((b) => b.offsetTop === Math.min(...tops))
      const bottom = buttons.filter((b) => b.offsetTop === Math.max(...tops))
      top[0].classList.add('c-tl')
      top.at(-1)!.classList.add('c-tr')
      bottom[0].classList.add('c-bl')
      bottom.at(-1)!.classList.add('c-br')
    }
    mark()
    const ro = new ResizeObserver(mark)
    ro.observe(bar)
    return () => ro.disconnect()
  })
  return ref
}
