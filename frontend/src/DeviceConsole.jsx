import React, {useCallback, useEffect, useRef, useState} from 'react'
import {Terminal} from '@xterm/xterm'
import {FitAddon} from '@xterm/addon-fit'
import {Download, Plug, RefreshCw, Terminal as TerminalIcon, Upload} from 'lucide-react'
import {decorateTerminal} from './console-colors.mjs'
import {maxSerialPaste, sendPacedPaste, serialPromptNeedsReply} from './serial-paste.mjs'

const lineDefaults = {baud: 9600, bits: 8, parity: 'none', stops: 1, flow: 'none'}
const lineOptions = [
  ['baud', 'Baud rate', [9600, 19200, 38400, 57600, 115200]],
  ['bits', 'Data bits', [7, 8]], ['parity', 'Parity', ['none', 'even', 'odd']],
  ['stops', 'Stop bits', [1, 2]], ['flow', 'Flow control', ['none', 'hardware', 'software']],
]
const protocols = [
  ['xmodem', 'XMODEM'], ['xmodem-1k', 'XMODEM-1K'],
  ['ymodem', 'YMODEM'], ['zmodem', 'ZMODEM'],
]
const theme = {
  background: '#0b1418', foreground: '#e3eff4', cursor: '#e9fbff', selectionBackground: '#34566c',
  black: '#62767f', red: '#ff7986', green: '#8be0a6', yellow: '#f2d288',
  blue: '#8ab9ff', magenta: '#dbabf3', cyan: '#7bdce9', white: '#e3eff4',
  brightBlack: '#94a7af', brightRed: '#ffa2ad', brightGreen: '#b4f5c9', brightYellow: '#ffe6a4',
  brightBlue: '#b1d0ff', brightMagenta: '#efcafb', brightCyan: '#a5eff8', brightWhite: '#ffffff',
}

function bridge() {
  return window.webkit?.messageHandlers?.rsatSerial
}

function request(action, fields = {}) {
  if (!bridge()) return Promise.reject(new Error('Open the updated RSAT.app to use the USB console.'))
  const message = {action, ...fields}
  if (['ports', 'connect', 'transfer', 'check'].includes(action)) {
    message.token = localStorage.getItem('rsat_token') || ''
  }
  return bridge().postMessage(message).catch(reason => {
    throw new Error(reason?.message || String(reason))
  })
}

export default function DeviceConsole({navigate, appearance}) {
  const target = useRef(null)
  const terminal = useRef(null)
  const state = useRef('disconnected')
  const paste = useRef(null)
  const line = useRef(lineDefaults)
  const [supported, setSupported] = useState(Boolean(bridge()))
  const [status, setStatus] = useState('disconnected')
  const [settings, setSettings] = useState(lineDefaults)
  const [ports, setPorts] = useState([])
  const [port, setPort] = useState('')
  const [fontSize, setFontSize] = useState(14)
  const [protocol, setProtocol] = useState('xmodem')
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  const [bytes, setBytes] = useState(null)
  const [pasteProgress, setPasteProgress] = useState(null)

  function stopPaste(message) {
    if (!paste.current) return
    paste.current.abort()
    paste.current = null
    setPasteProgress(null)
    if (message) setNotice(message)
  }

  function changeStatus(value) {
    if (value === 'disconnected') stopPaste()
    state.current = value
    setStatus(value)
  }

  const refreshPorts = useCallback(async () => {
    try {
      const found = await request('ports')
      setPorts(found)
      setPort(current => found.includes(current) ? current : found[0] || '')
      setFailure('')
    } catch (error) { setFailure(error.message) }
  }, [])

  useEffect(() => {
    if (!supported) return
    let live = true
    request('version').then(version => {
      if (!live) return
      if (version === 1) refreshPorts()
      else setSupported(false)
    }).catch(() => { if (live) setSupported(false) })
    return () => { live = false }
  }, [supported, refreshPorts])

  useEffect(() => {
    const term = new Terminal({theme, fontFamily: 'Menlo, monospace', fontSize: 14, scrollback: 5000, cursorBlink: true, minimumContrastRatio: 4.5, allowProposedApi: true, allowTransparency: true})
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(target.current)
    const colors = decorateTerminal(term, theme)
    const fitTerminal = () => {
      if (target.current?.clientWidth && target.current?.clientHeight) fit.fit()
    }
    const observer = new ResizeObserver(fitTerminal)
    observer.observe(target.current)
    terminal.current = {term, fitTerminal}
    fitTerminal()
    const encoder = new TextEncoder()
    const sendInput = data => request('input', {data: btoa(String.fromCharCode(...data))})
    const input = term.onData(text => {
      if (state.current !== 'connected') return
      if (paste.current) {
        if (text !== '\x03') return
        stopPaste('Paste stopped.')
      }
      const multiline = /[\r\n]/.test(text.slice(0, -1))
      const clean = multiline ? text.replace(/\r\n|\n/g, '\r') : text
      const data = encoder.encode(clean)
      if (!multiline && data.length <= 32) {
        sendInput(data)
          .then(ok => { if (!ok) setFailure('Serial input could not be sent.') })
          .catch(error => setFailure(error.message))
        return
      }
      if (data.length > maxSerialPaste) {
        setFailure('Paste up to 128 KiB, or send the configuration as a file.')
        return
      }
      setFailure('')
      setNotice('')
      const controller = new AbortController()
      paste.current = controller
      setPasteProgress({sent: 0, total: data.length})
      sendPacedPaste(data, line.current, {
        signal: controller.signal,
        write: sendInput,
        progress: sent => setPasteProgress({sent, total: data.length}),
      }).then(() => {
        if (paste.current !== controller) return
        stopPaste('Paste sent. Check the switch output before saving the configuration.')
      }).catch(error => {
        if (paste.current !== controller) return
        stopPaste()
        setFailure(error.message)
      })
    })
    let decoder = new TextDecoder()
    function onMessage({detail: event}) {
      if (event.type === 'output') {
        const bytes = Uint8Array.from(atob(event.data), character => character.charCodeAt(0))
        term.write(decoder.decode(bytes, {stream: true}), () => {
          if (!paste.current) return
          const buffer = term.buffer.active
          const current = buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true) ?? ''
          if (serialPromptNeedsReply(current)) {
            stopPaste('Paste stopped at a switch prompt. Reply in the terminal before sending more commands.')
          }
        })
      } else if (event.type === 'connected') {
        decoder = new TextDecoder()
        changeStatus('connected')
        setNotice('Serial connected. Press Enter to see the switch prompt.')
        target.current?.scrollIntoView({block: 'nearest'})
        term.focus()
      } else if (event.type === 'transferring') {
        changeStatus('transferring')
        setNotice('Transfer in progress. Waiting for the other side when required.')
      } else if (event.type === 'progress') {
        setBytes(event.bytes)
      } else if (event.type === 'complete' || event.type === 'cancelled') {
        changeStatus('connected')
        setNotice(event.type === 'complete' ? 'Transfer complete.' : 'Transfer cancelled.')
        term.focus()
      } else if (event.type === 'error') {
        stopPaste()
        changeStatus('connected')
        setNotice('')
        setFailure(event.message)
      } else if (event.type === 'disconnected') {
        changeStatus('disconnected')
        setNotice('Serial disconnected.')
        if (event.message) setFailure(event.message)
      }
    }
    function expired() {
      if (state.current === 'disconnected') return
      request('close').catch(() => {})
      changeStatus('disconnected')
      setFailure('Panel authorization expired. Sign in to reconnect.')
    }
    window.addEventListener('rsat-serial', onMessage)
    window.addEventListener('panel-session-expired', expired)
    const lease = setInterval(() => {
      if (['connected', 'selecting', 'transferring'].includes(state.current)) request('check').catch(expired)
    }, 15000)
    return () => {
      paste.current?.abort()
      paste.current = null
      clearInterval(lease)
      observer.disconnect()
      input.dispose()
      window.removeEventListener('rsat-serial', onMessage)
      window.removeEventListener('panel-session-expired', expired)
      terminal.current = null
      colors.dispose()
      term.dispose()
      if (bridge()) request('close').catch(() => {})
    }
  }, [])

  useEffect(() => {
    if (!terminal.current) return
    terminal.current.term.options.fontSize = fontSize
    terminal.current.fitTerminal()
  }, [fontSize])

  const matrix = appearance?.theme === 'matrix'
  useEffect(() => {
    if (!terminal.current) return
    terminal.current.term.options.theme = matrix ? {...theme, background: '#060e09c7'} : theme
  }, [matrix])

  async function connect(event) {
    event.preventDefault()
    setFailure('')
    setNotice('')
    setBytes(null)
    line.current = settings
    changeStatus('connecting')
    try {
      if (!await request('connect', {port, ...settings})) changeStatus('disconnected')
    } catch (error) {
      changeStatus('disconnected')
      setFailure(error.message)
    }
  }

  async function disconnect() {
    stopPaste()
    try {
      await request('close')
      changeStatus('disconnected')
      setNotice('Serial disconnected.')
    } catch (error) { setFailure(error.message) }
  }

  async function transfer(direction) {
    if (paste.current) return
    setFailure('')
    setNotice('')
    setBytes(null)
    changeStatus('selecting')
    try {
      if (!await request('transfer', {protocol, direction})) changeStatus('connected')
    } catch (error) {
      if (state.current === 'selecting') changeStatus('connected')
      setFailure(error.message)
    }
  }

  const connected = status === 'connected'
  const idle = status === 'disconnected'

  return <section className="panel device-console" aria-label="Console and file transfer">
    <header className="device-console-heading">
      <div><h2><TerminalIcon size={17}/> Console &amp; Transfer</h2><p>Connect to switch consoles and move files within the selected session.</p></div>
      <div className="device-console-links">
        <button onClick={() => navigate('ssh')}>SSH Switches</button>
        <button onClick={() => navigate('linux')}>SSH Servers</button>
        <button onClick={() => navigate('files')}>SFTP Files</button>
      </div>
    </header>
    <form className="device-console-settings" onSubmit={connect}>
      <label className="device-console-port">USB Serial
        <select value={port} onChange={event => setPort(event.target.value)} disabled={!supported || !idle}>
          {!ports.length && <option value="">No serial ports</option>}
          {ports.map(item => <option key={item} value={item}>{item.replace('/dev/', '')}</option>)}
        </select>
      </label>
      <button type="button" aria-label="Refresh serial ports" title="Refresh serial ports" onClick={refreshPorts} disabled={!supported || !idle}><RefreshCw size={15}/></button>
      {lineOptions.map(([key, title, values]) => <label key={key}>{title}
        <select value={settings[key]} onChange={event => setSettings(previous => ({...previous, [key]: typeof values[0] === 'number' ? Number(event.target.value) : event.target.value}))} disabled={!supported || !idle}>
          {values.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>)}
      {idle ? <button type="submit" className="device-console-connect" disabled={!supported || !port}><Plug size={15}/> Connect</button> :
        <button type="button" onClick={disconnect} disabled={status === 'connecting'}>Disconnect</button>}
    </form>
    <div className="device-console-terminal-bar">
      <b>{port || 'USB Serial'}</b><span role="status">{status}</span>
      <label>Text size <select value={fontSize} onChange={event => setFontSize(Number(event.target.value))}>
        {[12, 14, 16, 18, 20].map(size => <option key={size} value={size}>{size} px</option>)}
      </select></label>
      <button type="button" onClick={() => terminal.current?.term.clear()}>Clear</button>
    </div>
    <div ref={target} className="device-console-screen" dir="ltr"/>
    <div className="device-console-transfer">
      <label>Protocol <select value={protocol} onChange={event => setProtocol(event.target.value)} disabled={!connected}>
        {protocols.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <button onClick={() => transfer('send')} disabled={!connected || Boolean(pasteProgress)}><Upload size={15}/> Send file</button>
      <button onClick={() => transfer('receive')} disabled={!connected || Boolean(pasteProgress)}><Download size={15}/> Receive file</button>
      {status === 'transferring' && <button onClick={() => request('cancel').catch(error => setFailure(error.message))}>Cancel transfer</button>}
      {status === 'transferring' && bytes !== null && <output>{bytes.toLocaleString()} bytes</output>}
      <span>Start the matching transfer on the switch before choosing a file.</span>
    </div>
    {pasteProgress && <div className="device-console-transfer" aria-live="off">
      <output>Sending paste: {pasteProgress.sent.toLocaleString()} / {pasteProgress.total.toLocaleString()} bytes</output>
      <button type="button" onClick={() => {stopPaste('Paste stopped.'); terminal.current?.term.focus()}}>Stop paste</button>
    </div>}
    {!supported && <p className="device-console-message">Open the updated RSAT.app to use USB Serial. SSH and SFTP are available here in a browser.</p>}
    {failure ? <p className="device-console-message error-box" role="alert">{failure}</p> :
      notice && <p className="device-console-message" aria-live="polite">{notice}</p>}
  </section>
}
