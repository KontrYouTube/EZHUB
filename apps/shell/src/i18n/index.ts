/** Russian-only client. Existing device/account language preferences cannot switch UI labels. */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import type { Locale } from '@clubshell/contracts';
import ru from './ru.json';

export const LOCALES: readonly Locale[] = ['ru'];
export const LOCALE_NAMES: Readonly<Record<Locale, string>> = {
  en: 'Русский', ru: 'Русский', uz: 'Русский', unknown: 'Русский',
};
export const LOCALE_TAGS: Readonly<Record<Locale, string>> = {
  en: 'ru-RU', ru: 'ru-RU', uz: 'ru-RU', unknown: 'ru-RU',
};
/** Ignore legacy persisted, account or server locale values. */
export function toLocale(_value: string | null | undefined): Locale { return 'ru'; }
export const resources = { ru: { translation: ru } } as const;
function applyDocumentLocale(): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = 'ru';
    document.documentElement.dataset['locale'] = 'ru';
  }
}
export async function initI18n(_locale: Locale): Promise<void> {
  if (i18n.isInitialized) { await changeLocale('ru'); return; }
  await i18n.use(initReactI18next).init({
    resources, lng: 'ru', fallbackLng: 'ru', supportedLngs: ['ru'],
    ns: ['translation'], defaultNS: 'translation', keySeparator: '.', nsSeparator: false,
    returnNull: false, returnEmptyString: false,
    interpolation: { escapeValue: false }, react: { useSuspense: false },
  });
  applyDocumentLocale();
}
export async function changeLocale(_locale: Locale): Promise<void> {
  if (!i18n.isInitialized) { await initI18n('ru'); return; }
  if (i18n.language !== 'ru') await i18n.changeLanguage('ru');
  applyDocumentLocale();
}
export function currentLocale(): Locale { return 'ru'; }
export default i18n;
