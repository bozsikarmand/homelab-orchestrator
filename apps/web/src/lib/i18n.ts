import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../locales/en.json';
import hu from '../locales/hu.json';
import huInformal from '../locales/hu-informal.json';
import huFormal from '../locales/hu-formal.json';

i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    hu: { translation: hu },
    'hu-informal': { translation: huInformal },
    'hu-formal': { translation: huFormal },
  },
  lng: localStorage.getItem('language') || 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});

export const LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'hu-informal', label: 'Magyar (tegező)' },
  { code: 'hu-formal', label: 'Magyar (önöző)' },
];

export default i18n;
