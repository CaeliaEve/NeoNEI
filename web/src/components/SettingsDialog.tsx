import { useLayoutEffect, useRef, useState, type ChangeEvent } from 'react'
import { defaultAnimationsPreference, parseImportedBookmarks, useCatalog, useLocaleControl, useText } from '../state'

export function GearIcon() {
  return (
    <svg className="settings-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path fill="currentColor" fillRule="evenodd"
        d="M6 1h4v2h2v2h2v2h1v2h-1v2h-2v2h-2v2H6v-2H4v-2H2V9H1V7h1V5h2V3h2zm0 5v4h4V6z" />
    </svg>
  )
}

export function SettingsDialog({ dark, setDark, catalogId, offline, ready, metaError, retryMeta }: {
  dark: boolean
  setDark: (dark: boolean) => void
  catalogId: string
  offline: boolean
  ready: boolean
  metaError?: string
  retryMeta?: () => void
}) {
  const {
    lang, meta, bookmarks, recent, clearRecent, importBookmarks,
    animations, setAnimations, leftCollapsed, setLeftCollapsed,
    recipeCols, setRecipeCols, invertWheel, setInvertWheel,
    showStatusBar, setShowStatusBar, settingsOpen, setSettingsOpen,
  } = useCatalog()
  const { locales, setLang } = useLocaleControl()
  const t = useText()
  const dialog = useRef<HTMLDialogElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [feedback, setFeedback] = useState('')
  const close = () => { setFeedback(''); setSettingsOpen(false) }

  useLayoutEffect(() => {
    const modal = dialog.current
    if (!modal) return
    if (settingsOpen && !modal.open) modal.showModal()
    else if (!settingsOpen && modal.open) modal.close()
  }, [settingsOpen])

  const exportBookmarks = () => {
    const payload = JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), bookmarks }, null, 2)
    const blob = new Blob([payload], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'neonei-bookmarks.json'
    link.click()
    URL.revokeObjectURL(url)
    setFeedback(t('exportedBookmarks', { count: bookmarks.length }))
  }

  const onImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const parsed = parseImportedBookmarks(JSON.parse(await file.text()))
      if (!parsed) { setFeedback(t('importInvalid')); return }
      const added = importBookmarks(parsed)
      setFeedback(added > 0
        ? t('importedBookmarks', { added, total: parsed.length })
        : t('importNoNew', { total: parsed.length }))
    } catch {
      setFeedback(t('importInvalid'))
    }
  }

  const resetPreferences = () => {
    setDark(false)
    setAnimations(defaultAnimationsPreference())
    setRecipeCols(2)
    setInvertWheel(false)
    setShowStatusBar(false)
    setLeftCollapsed(false)
    setFeedback(t('preferencesReset'))
  }

  const error = offline ? t('retrying') : metaError
  const statusText = offline ? t(catalogId ? 'connectionLost' : 'unavailable')
    : !ready ? t('connecting') : t('online')
  const shortCatalog = catalogId ? (catalogId.length > 14 ? `${catalogId.slice(0, 12)}…` : catalogId) : '—'

  return (
    <dialog ref={dialog} id="nei-settings" className="nei-panel settings-dialog" aria-labelledby="settings-title"
      onCancel={event => { event.preventDefault(); close() }}
      onClick={event => {
        if (event.target !== event.currentTarget) return
        const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect()
        if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) close()
      }}>
      <header className="settings-heading">
        <div className="settings-title-wrap">
          <span className="settings-gear-accent" aria-hidden="true"><GearIcon /></span>
          <h2 id="settings-title">{t('neiSettings')}</h2>
          <kbd>,</kbd>
        </div>
        <button type="button" className="nei-button mini" aria-label={t('close')} onClick={close}>Esc</button>
      </header>
      <div className="settings-body">
        <section className="settings-section">
          <h3>{t('settingsSectionDisplay')}</h3>
          <div className="settings-card">
            <div className="setting-row">
              <div className="setting-label">
                <strong>{t('language')}</strong>
                <small>{t('settingLanguageDesc')}</small>
              </div>
              <div className="seg-group" role="group" aria-label={t('language')}>
                {([['zh_CN', '中文', 'zh-CN'], ['en_US', 'EN', 'en']] as const).map(([locale, label, htmlLang]) => (
                  <button key={locale} type="button" lang={htmlLang}
                    className={`nei-button mini${lang === locale ? ' selected' : ''}`}
                    aria-label={locale} aria-pressed={lang === locale}
                    disabled={!locales.includes(locale)} onClick={() => setLang(locale)}>{label}</button>
                ))}
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-label">
                <strong>{t('theme')}</strong>
                <small>{t('settingThemeDesc')}</small>
              </div>
              <div className="seg-group" role="group" aria-label={t('theme')}>
                {([['classic', false], ['dark', true]] as const).map(([mode, isDark]) => (
                  <button key={mode} type="button"
                    className={`nei-button mini${dark === isDark ? ' selected' : ''}`}
                    aria-pressed={dark === isDark} onClick={() => setDark(isDark)}>
                    <span className="theme-swatch" data-preview={mode} aria-hidden="true" />
                    {t(mode)}
                  </button>
                ))}
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-label">
                <strong>{t('textureAnimations')}</strong>
                <small>{t('settingFxDesc')}</small>
              </div>
              <div className="seg-group" role="group" aria-label={t('textureAnimations')}>
                <button type="button" className={`nei-button mini${animations ? ' selected' : ''}`}
                  aria-pressed={animations} title={t('toggleAnimations')} onClick={() => setAnimations(true)}>
                  {t('animationsOn')}
                </button>
                <button type="button" className={`nei-button mini${!animations ? ' selected' : ''}`}
                  aria-pressed={!animations} title={t('toggleAnimations')} onClick={() => setAnimations(false)}>
                  {t('animationsOff')}
                </button>
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-label">
                <strong>{t('recipeColumns')}</strong>
                <small>{t('settingColsDesc')}</small>
              </div>
              <div className="seg-group" role="group" aria-label={t('recipeColumns')}>
                <button type="button" className={`nei-button mini${recipeCols === 2 ? ' selected' : ''}`}
                  aria-pressed={recipeCols === 2} onClick={() => setRecipeCols(2)}>{t('twoColumns')}</button>
                <button type="button" className={`nei-button mini${recipeCols === 1 ? ' selected' : ''}`}
                  aria-pressed={recipeCols === 1} onClick={() => setRecipeCols(1)}>{t('oneColumn')}</button>
              </div>
            </div>
          </div>
        </section>

        <section className="settings-section">
          <h3>{t('settingsSectionControls')}</h3>
          <div className="settings-card">
            <div className="setting-row">
              <div className="setting-label">
                <strong>{t('wheelDirection')}</strong>
                <small>{t('settingWheelDesc')}</small>
              </div>
              <div className="seg-group" role="group" aria-label={t('wheelDirection')}>
                <button type="button" className={`nei-button mini${!invertWheel ? ' selected' : ''}`}
                  aria-pressed={!invertWheel} onClick={() => setInvertWheel(false)}>{t('wheelNormal')}</button>
                <button type="button" className={`nei-button mini${invertWheel ? ' selected' : ''}`}
                  aria-pressed={invertWheel} onClick={() => setInvertWheel(true)}>{t('wheelInverted')}</button>
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-label">
                <strong>{t('statusBarSetting')}</strong>
                <small>{t('settingStatusDesc')}</small>
              </div>
              <div className="seg-group" role="group" aria-label={t('statusBarSetting')}>
                <button type="button" className={`nei-button mini${!showStatusBar ? ' selected' : ''}`}
                  aria-pressed={!showStatusBar} onClick={() => setShowStatusBar(false)}>{t('statusBarAuto')}</button>
                <button type="button" className={`nei-button mini${showStatusBar ? ' selected' : ''}`}
                  aria-pressed={showStatusBar} onClick={() => setShowStatusBar(true)}>{t('statusBarAlways')}</button>
              </div>
            </div>
          </div>
        </section>

        <section className="settings-section">
          <h3>{t('settingsSectionData')}</h3>
          <div className="settings-card settings-data-card">
            <div className="settings-data-actions">
              <div className="seg-group">
                <button type="button" className="nei-button mini" onClick={exportBookmarks}>⬇ {t('exportBookmarks')}</button>
                <button type="button" className="nei-button mini" onClick={() => fileInput.current?.click()}>⬆ {t('importBookmarks')}</button>
                <button type="button" className="nei-button mini" disabled={!recent.length} onClick={clearRecent}>
                  {t('clearRecentAll', { count: recent.length })}
                </button>
              </div>
              <button type="button" className="nei-button mini muted-btn" onClick={resetPreferences}
                aria-label={t('resetPreferences')} title={leftCollapsed ? t('resetPreferences') : undefined}>
                {t('resetPreferences')}
              </button>
              <input ref={fileInput} type="file" accept="application/json,.json" hidden onChange={onImportFile} />
            </div>
            {feedback && <p className="settings-feedback" role="status">{feedback}</p>}
            <div className="settings-well">
              <span className="settings-well-status">
                <span className={`status-lamp${error ? ' offline' : ''}`} aria-hidden="true" />
                {statusText}{meta?.environment.worldName ? ` · ${meta.environment.worldName}` : ''}
                {error ? ` · ${error}` : ''}
              </span>
              <span title={catalogId}>{t('snapshot')} <code>{shortCatalog}</code></span>
              {meta && <span>
                {meta.counts.items.toLocaleString()} {t('items')} · {meta.counts.fluids.toLocaleString()} {t('fluids')} · {meta.counts.recipes.toLocaleString()} {t('recipes')}
              </span>}
              {retryMeta && <button type="button" className="nei-button mini" onClick={retryMeta}>{t('retryMeta')}</button>}
            </div>
            <div className="settings-shortcuts">
              <span><kbd>/</kbd> {t('filterItems')}</span>
              <span><kbd>Ctrl+K</kbd> {t('catalogSearch')}</span>
              <span><kbd>R</kbd> {t('recipes')}</span>
              <span><kbd>U</kbd> {t('uses')}</span>
              <span><kbd>A</kbd> {t('bookmark')}</span>
              <span><kbd>P</kbd> {t('planner')}</span>
              <span><kbd>,</kbd> {t('settings')}</span>
              <span><kbd>Backspace</kbd> {t('back')}</span>
            </div>
          </div>
        </section>
      </div>
    </dialog>
  )
}
