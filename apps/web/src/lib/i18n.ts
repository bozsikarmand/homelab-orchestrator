import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../locales/en.json';
import huInformal from '../locales/hu-informal.json';
import huFormal from '../locales/hu-formal.json';

// Map legacy 'hu' language code to 'hu-informal'
const storedLang = localStorage.getItem('language');
if (storedLang === 'hu') {
  localStorage.setItem('language', 'hu-informal');
}

// Detect browser language if no stored preference
function detectLanguage(): string {
  if (storedLang && storedLang !== 'hu') return storedLang;
  if (storedLang === 'hu') return 'hu-informal';
  const browserLang = navigator.language?.toLowerCase() || '';
  if (browserLang.startsWith('hu')) return 'hu-formal';
  return 'en';
}

const detectedLang = detectLanguage();

i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    'hu-informal': { translation: huInformal },
    'hu-formal': { translation: huFormal },
  },
  lng: detectedLang,
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});

// Keep the html lang attribute in sync with the active i18n language for
// screen readers and accessibility tooling.
if (typeof document !== 'undefined') {
  document.documentElement.lang = detectedLang;
  i18n.on('languageChanged', (lng) => {
    document.documentElement.lang = lng;
  });
}

export const LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'hu-informal', label: 'Magyar (tegező)' },
  { code: 'hu-formal', label: 'Magyar (önöző)' },
];

export default i18n;
