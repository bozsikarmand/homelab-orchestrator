-- lib_languages: static lookup of BCP-47 language codes → native names.
-- Availability per APEX app comes from APEX's own apex_application_trans_map
-- at query time; this table provides the display label only.

PROMPT ======================================
PROMPT Creating LIB.lib_languages + seed
PROMPT ======================================

CREATE TABLE LIB.lib_languages (
    language_code VARCHAR2(10)  NOT NULL PRIMARY KEY,
    native_name   VARCHAR2(100) NOT NULL,
    english_name  VARCHAR2(100) NOT NULL,
    sort_order    NUMBER        DEFAULT 0 NOT NULL
);

COMMENT ON TABLE LIB.lib_languages IS
  'BCP-47 language code → native display name. Seeded with APEX-supported languages.';

-- Seed: languages APEX 24.2 ships translations for
INSERT ALL
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('ar',     'العربية',      'Arabic')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('bg',     'български',    'Bulgarian')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('bs',     'Bosanski',     'Bosnian')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('cs',     'Čeština',      'Czech')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('da',     'Dansk',        'Danish')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('de',     'Deutsch',      'German')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('de-at',  'Deutsch (AT)', 'German (Austria)')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('el',     'Ελληνικά',     'Greek')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('en',     'English',      'English')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('en-gb',  'English (UK)', 'English (United Kingdom)')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('en-us',  'English (US)', 'English (United States)')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('es',     'Español',      'Spanish')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('es-es',  'Español (ES)', 'Spanish (Spain)')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('fi',     'Suomi',        'Finnish')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('fr',     'Français',     'French')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('fr-ca',  'Français (CA)','French (Canada)')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('he',     'עברית',        'Hebrew')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('hr',     'Hrvatski',     'Croatian')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('hu',     'Magyar',       'Hungarian')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('it',     'Italiano',     'Italian')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('iw',     'עברית',        'Hebrew (legacy code)')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('ja',     '日本語',       'Japanese')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('ko',     '한국어',       'Korean')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('lv',     'Latviešu',     'Latvian')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('ms',     'Bahasa Melayu','Malay')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('nl',     'Nederlands',   'Dutch')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('no',     'Norsk',        'Norwegian')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('pl',     'Polski',       'Polish')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('pt',     'Português',    'Portuguese')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('pt-br',  'Português (BR)','Portuguese (Brazil)')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('ro',     'Română',       'Romanian')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('ru',     'Русский',      'Russian')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('sk',     'Slovenčina',   'Slovak')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('sl',     'Slovenščina',  'Slovenian')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('sr',     'Српски',       'Serbian (Cyrillic)')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('sr-latn','Srpski',       'Serbian (Latin)')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('sv',     'Svenska',      'Swedish')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('th',     'ไทย',          'Thai')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('tr',     'Türkçe',       'Turkish')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('uk',     'Українська',   'Ukrainian')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('vi',     'Tiếng Việt',   'Vietnamese')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('zh-cn',  '中文 (简体)',  'Chinese (Simplified)')
  INTO LIB.lib_languages (language_code, native_name, english_name) VALUES ('zh-tw',  '中文 (繁體)',  'Chinese (Traditional)')
SELECT 1 FROM dual;

-- Grant + synonym so CENTRAL can read it transparently
GRANT SELECT ON LIB.lib_languages TO &workspace_schema;
CREATE OR REPLACE SYNONYM &workspace_schema..lib_languages FOR LIB.lib_languages;

-- Consolidated view returning the languages actually configured per APEX
-- app: primary (always) + any added translations. Created with EXECUTE
-- IMMEDIATE inside an AUTHID CURRENT_USER block so name resolution
-- happens in &workspace_schema's context (apex_application_trans_map +
-- lib_languages synonyms must be visible to the schema that owns the view).
DECLARE
  l_sql VARCHAR2(4000);
BEGIN
  l_sql := 'CREATE OR REPLACE VIEW &workspace_schema..lib_available_languages_v AS
    SELECT a.application_id,
           a.application_primary_language AS language_code,
           NVL(l.native_name, a.application_primary_language) AS native_name,
           0 AS sort_order
    FROM apex_applications a
    LEFT JOIN lib_languages l ON l.language_code = a.application_primary_language
    UNION ALL
    SELECT m.primary_application_id AS application_id,
           m.translated_app_language AS language_code,
           NVL(l.native_name, m.translated_app_language) AS native_name,
           1 AS sort_order
    FROM apex_application_trans_map m
    LEFT JOIN lib_languages l ON l.language_code = m.translated_app_language';
  -- Note: previously filtered WHERE requires_synchronization = 'No', but that
  -- flag flips to 'Yes' after any master change and stays that way even after
  -- seed_and_publish, hiding the language from the LOV. Show all registered
  -- translations; stale strings just fall back to source language.
  -- DBMS_UTILITY.EXEC_DDL_STATEMENT runs as the calling schema, but here
  -- we're in SYS context. Execute the DDL as &workspace_schema by changing
  -- current_schema first.
  EXECUTE IMMEDIATE 'ALTER SESSION SET CURRENT_SCHEMA = &workspace_schema';
  EXECUTE IMMEDIATE l_sql;
  EXECUTE IMMEDIATE 'ALTER SESSION SET CURRENT_SCHEMA = SYS';
END;
/

COMMIT;

PROMPT ✓ lib_languages created, seeded (~43 languages), view lib_available_languages_v ready
