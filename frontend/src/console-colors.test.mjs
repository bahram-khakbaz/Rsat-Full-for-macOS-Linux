import {test} from 'node:test'
import assert from 'node:assert/strict'
import {terminalColorRanges} from './console-colors.mjs'

const theme = {cyan: 'cyan', blue: 'blue', red: 'red', yellow: 'yellow'}
const range = (start, end, color) => ({start, end, color})
const classify = text => terminalColorRanges(text, 80, theme)

test('IOS exec and configuration prompts separate the echoed command', () => {
  assert.deepEqual(classify('Switch#show version'), [range(0, 7, 'cyan'), range(7, 80, 'blue')])
  assert.deepEqual(classify('LAB-1(config-if)# shutdown'), [range(0, 17, 'cyan'), range(17, 80, 'blue')])
  assert.deepEqual(classify('Switch>'), [range(0, 7, 'cyan'), range(7, 80, 'blue')])
})

test('recognizes CLI errors and IOS severity levels without matching ordinary output', () => {
  assert.deepEqual(classify('% Invalid input detected at marker.'), [range(0, 80, 'red')])
  assert.deepEqual(classify('  Warning: check console settings'), [range(2, 80, 'yellow')])
  assert.deepEqual(classify('Jul 3 23:24:52: %LINK-3-UPDOWN: changed state'), [range(0, 80, 'red')])
  assert.deepEqual(classify('%SYS-4-WARN: condition'), [range(0, 80, 'yellow')])
  for (const text of ['Gi1/0/1  up  up', 'Error counters', '%SYS-5-CONFIG_I: event', 'VLAN  Name  Status', 'Value >= 100']) {
    assert.deepEqual(classify(text), [], text)
  }
})
