export const maxSerialPaste = 128 * 1024
const frameMs = 15
const linePauseMs = 90

export function waitForSerial(ms, signal) {
  return new Promise(resolve => {
    if (signal.aborted) { resolve(); return }
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, {once: true})
  })
}

export async function sendPacedPaste(bytes, settings, {signal, write, progress, wait = waitForSerial}) {
  const frameBits = 1 + settings.bits + settings.stops + Number(settings.parity !== 'none')
  const frameBytes = Math.max(1, Math.floor(settings.baud * frameMs / (1000 * frameBits)))
  let offset = 0
  while (!signal.aborted && offset < bytes.length) {
    let end = Math.min(bytes.length, offset + frameBytes)
    let lineEnd = false
    for (let index = offset; index < end; index++) {
      if (bytes[index] === 13 || bytes[index] === 10) {
        end = index + 1
        lineEnd = true
        break
      }
    }
    if (!await write(bytes.subarray(offset, end))) throw new Error('The serial helper did not accept pasted input.')
    offset = end
    if (signal.aborted) return
    progress(offset)
    if (offset < bytes.length) await wait(lineEnd ? linePauseMs : frameMs, signal)
  }
}

export function serialPromptNeedsReply(text) {
  return /(?:\[(?:confirm|yes\/no|y\/n)\]\s*[:?]?|(?:password|how many bits in the modulus|destination filename|are you sure)[^\r\n]*[:?])\s*$/i.test(text)
}
