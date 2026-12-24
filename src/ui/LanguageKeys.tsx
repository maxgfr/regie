import type { Handle } from 'remix/component'
import { css } from 'remix/component'
import type { Store } from '../app/store.ts'
import { type Locale, locale, setLocale, t } from '../i18n/index.ts'
import { Key } from './controls.tsx'

const NAMES: Record<Locale, string> = { en: 'English', fr: 'Français' }

const languageStyle = css({ display: 'flex', gap: '4px' })

/** One key per interface language, the current one lit. */
export function LanguageKeys(handle: Handle<{ store: Store; stacked?: boolean }>) {
  return () => {
    const { store, stacked } = handle.props
    return (
      <fieldset
        class={stacked ? 'stack' : undefined}
        aria-label={t('help.language')}
        mix={stacked ? [] : languageStyle}
      >
        {(Object.keys(NAMES) as Locale[]).map((code) => (
          <Key
            key={code}
            label={code.toUpperCase()}
            title={NAMES[code]}
            pressed={locale === code}
            onPress={() => {
              setLocale(code)
              store.changed(false)
            }}
          />
        ))}
      </fieldset>
    )
  }
}
