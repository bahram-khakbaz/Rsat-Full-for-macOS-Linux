import React, {useEffect, useId, useRef, useState} from 'react'
import {Play, Terminal} from 'lucide-react'
import {drawMatrixRain} from './matrix-rain.mjs'

const defaults = {theme: 'classic', effects: true}

function readPreference(key) {
  if (!key) return defaults
  try {
    const saved = JSON.parse(localStorage.getItem(key))
    return {theme: saved?.theme === 'matrix' ? 'matrix' : 'classic', effects: saved?.effects !== false}
  } catch {
    return defaults
  }
}

export function useAppearance(username) {
  const key = username ? 'rsat-appearance-v1:' + username.toLowerCase() : null
  const [saved, setSaved] = useState(() => ({key, value: readPreference(key)}))
  const value = saved.key === key ? saved.value : readPreference(key)

  function update(patch) {
    const next = {...value, ...patch}
    setSaved({key, value: next})
    if (key) {
      try { localStorage.setItem(key, JSON.stringify(next)) } catch {}
    }
  }

  return {...value, update, ready: Boolean(key)}
}

export function AppearanceSettings({appearance, onPlayIntro}) {
  const group = useId()
  return <section className="window-frame settings-appearance" aria-label="Appearance">
    <div className="window-title">APPEARANCE</div>
    <div className="appearance-controls">
      <fieldset disabled={!appearance.ready}>
        <legend>Theme</legend>
        <div className="appearance-options">
          {['classic', 'matrix'].map(theme => <label key={theme} className={'appearance-choice ' + theme}>
            <input type="radio" name={group} value={theme} checked={appearance.theme === theme}
              onChange={() => appearance.update({theme})}/>
            <span>{theme === 'matrix' ? 'Matrix' : 'Classic'}</span>
          </label>)}
        </div>
      </fieldset>
      <div className="appearance-motion">
        <label><input type="checkbox" checked={appearance.effects} disabled={appearance.theme !== 'matrix'}
          onChange={event => appearance.update({effects: event.target.checked})}/> Cinematic effects</label>
        <button type="button" className="btn" disabled={appearance.theme !== 'matrix'} onClick={onPlayIntro}>
          <Play size={13}/> Play intro
        </button>
      </div>
      <small>Saved for this account on this device.</small>
    </div>
  </section>
}

export function MatrixRain({animate, className}) {
  const canvas = useRef(null)
  useEffect(() => {
    const element = canvas.current
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    let frame, previous

    function tick(now) {
      const elapsed = previous === undefined ? 0 : Math.min(.05, (now - previous)/1000)
      previous = now
      drawMatrixRain(element, elapsed)
      frame = requestAnimationFrame(tick)
    }

    function updateMotion() {
      cancelAnimationFrame(frame)
      previous = undefined
      drawMatrixRain(element)
      if (animate && !reduced.matches && !document.hidden) frame = requestAnimationFrame(tick)
    }

    const observer = new ResizeObserver(() => drawMatrixRain(element))
    observer.observe(element)
    reduced.addEventListener('change', updateMotion)
    document.addEventListener('visibilitychange', updateMotion)
    updateMotion()
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      reduced.removeEventListener('change', updateMotion)
      document.removeEventListener('visibilitychange', updateMotion)
    }
  }, [animate])
  return <canvas ref={canvas} className={className} aria-hidden="true"/>
}

export function MatrixIntro({onClose}) {
  const dialog = useRef(null)
  useEffect(() => {
    const element = dialog.current
    element.showModal()
    return () => element.close()
  }, [])

  return <dialog className="matrix-intro" ref={dialog} aria-label="Matrix introduction"
    onCancel={event => { event.preventDefault(); onClose() }}>
    <MatrixRain className="matrix-intro-rain" animate/>
    <div className="matrix-intro-content">
      <Terminal aria-hidden="true"/>
      <strong>RSAT</strong>
      <span>CONSOLE READY</span>
      <button type="button" className="btn" onClick={onClose}>Enter workspace</button>
    </div>
  </dialog>
}
