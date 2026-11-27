import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sendPacedPaste, serialPromptNeedsReply} from './serial-paste.mjs'

const settings = {baud: 9600, bits: 8, stops: 1, parity: 'none'}

test('paces a config larger than the old 16 KB limit without losing bytes or joining lines', async () => {
  const input = Buffer.from('description synthetic-مرحله-01\r'.repeat(800))
  const sent = [], pauses = []
  await sendPacedPaste(input, settings, {
    signal: new AbortController().signal,
    write: async packet => { sent.push(packet); return true },
    progress() {},
    wait: async delay => { pauses.push(delay) },
  })
  assert.deepEqual(Buffer.concat(sent), input)
  assert.ok(sent.every(packet => packet.length <= 14 && !packet.subarray(0, -1).includes(13)))
  assert.equal(pauses.filter(delay => delay === 90).length, 799)
})

test('cancellation and failed writes cancel the remaining bytes', async () => {
  const sent = []
  const controller = new AbortController()
  await sendPacedPaste(Buffer.from('show version\rshow clock\r'), settings, {
    signal: controller.signal,
    write: async packet => { sent.push(packet); return true },
    progress() {},
    wait: async () => controller.abort(),
  })
  assert.equal(Buffer.concat(sent).toString(), 'show version\r')
  await assert.rejects(sendPacedPaste(Buffer.from('hello'), settings, {
    signal: new AbortController().signal,
    write: async () => false,
    progress() {},
  }), /did not accept/)
})

test('distinguishes Cisco interactive prompts from ordinary configuration prompts', () => {
  for (const value of ['Proceed? [confirm]', 'Continue? [yes/no]:', 'Password:', 'How many bits in the modulus [512]:']) {
    assert.equal(serialPromptNeedsReply(value), true, value)
  }
  assert.equal(serialPromptNeedsReply('Switch(config)#'), false)
  assert.equal(serialPromptNeedsReply('Switch(config)#crypto key generate rsa'), false)
})
