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

i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    'hu-informal': { translation: huInformal },
    'hu-formal': { translation: huFormal },
  },
  lng: (storedLang === 'hu' ? 'hu-informal' : storedLang) || 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});

export const LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'hu-informal', label: 'Magyar (tegező)' },
  { code: 'hu-formal', label: 'Magyar (önöző)' },
];

export default i18n;
