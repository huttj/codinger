// A page that turns: the sound when you go to another session. cuelume has no paper, so this makes it
// with Web Audio: a short brush of air, with small crackles at random moments in it, and a soft pat when
// the page lands. Each play is made again, so no two are the same.

let ctx: AudioContext | undefined
let idle = 0

const rand = (a: number, b: number) => a + Math.random() * (b - a)

function samples(rate: number): Float32Array<ArrayBuffer> {
  const long = rand(0.13, 0.18), lands = long * rand(0.8, 0.9)
  const out = new Float32Array(Math.ceil((long + 0.06) * rate))
  // The crackles: when, how strong, how fast they end.
  const crackles = Array.from({ length: Math.round(rand(6, 11)) }, () => ({ at: long * Math.random() ** 0.8, peak: rand(0.25, 1), fall: rand(0.002, 0.007) }))
  let soft = 0
  for (let i = 0; i < out.length; i++) {
    const t = i / rate, noise = Math.random() * 2 - 1
    let v = t < long ? 0.3 * Math.sin(Math.PI * (t / long) ** 0.7) ** 2 : 0
    for (const c of crackles) if (t >= c.at) v += c.peak * 0.5 * Math.min(1, (t - c.at) / 0.0008) * Math.exp(-(t - c.at) / c.fall)
    soft += 0.09 * (noise - soft)   // the pat is the same noise without its highs
    const pat = t >= lands ? 2.2 * Math.min(1, (t - lands) / 0.002) * Math.exp(-(t - lands) / 0.011) : 0
    out[i] = noise * v + soft * pat
  }
  return out
}

// Audio that starts first has to open the speakers, which takes time: open them before the sound is
// needed. An open context holds the audio device, so this lets go of it after a short silence.
let next: Float32Array<ArrayBuffer> | undefined   // the next page, made ahead
export function wakePaper(): AudioContext {
  const c = ctx ??= new AudioContext()
  if (c.state !== 'running') void c.resume()
  next ??= samples(c.sampleRate)
  clearTimeout(idle)
  idle = window.setTimeout(() => void c.suspend(), 1500)
  return c
}

export function playPaper(volume: number) {
  const c = wakePaper()
  const data = next!
  next = undefined
  const buffer = c.createBuffer(1, data.length, c.sampleRate)
  buffer.copyToChannel(data, 0)
  const src = new AudioBufferSourceNode(c, { buffer })
  const low = new BiquadFilterNode(c, { type: 'highpass', frequency: rand(450, 650), Q: 0.5 })
  const high = new BiquadFilterNode(c, { type: 'lowpass', frequency: rand(4200, 5600), Q: 0.4 })
  const body = new BiquadFilterNode(c, { type: 'peaking', frequency: rand(1500, 2400), Q: 0.9, gain: 5 })
  src.connect(low).connect(body).connect(high).connect(new GainNode(c, { gain: volume })).connect(c.destination)
  src.start()
}
