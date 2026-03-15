-- Migration script: Create session and theme views
-- Description: Creates views for session reporting and theme management
-- Created: 2025-10-23
-- Schema: &workspace_schema (views referencing LIB tables)

PROMPT ======================================
PROMPT Creating session and theme views in &workspace_schema schema
PROMPT ======================================

-- Base session view with all session data joined with user information
CREATE OR REPLACE VIEW &workspace_schema..LIB_USER_SESSION_SESSION_ALL_V AS
SELECT
    s.id AS session_id,
    us.user_id,
    u.email_address,
    u.first_name,
    u.last_name,
    s.ip_address,
    s.user_agent,
    s.browser_name,
    s.browser_version,
    s.engine_name,
    s.os_name,
    s.os_version,
    s.os_version_name,
    s.platform_type,
    s.start_time,
    s.end_time,
    s.last_activity_time,
    s.country,
    s.city,
    s.latitude,
    s.longitude,
    s.accuracy,
    s.is_active,
    CASE
        WHEN s.end_time IS NULL THEN 'ACTIVE'
        ELSE 'ENDED'
    END AS session_status,
    CASE
        WHEN s.end_time IS NOT NULL THEN
            EXTRACT(DAY FROM (s.end_time - s.start_time)) * 24 * 60 +
            EXTRACT(HOUR FROM (s.end_time - s.start_time)) * 60 +
            EXTRACT(MINUTE FROM (s.end_time - s.start_time))
        ELSE
            EXTRACT(DAY FROM (SYSTIMESTAMP - s.start_time)) * 24 * 60 +
            EXTRACT(HOUR FROM (SYSTIMESTAMP - s.start_time)) * 60 +
            EXTRACT(MINUTE FROM (SYSTIMESTAMP - s.start_time))
    END AS duration_minutes
FROM LIB.lib_session s
JOIN LIB.lib_user_sessions us ON s.id = us.session_id
JOIN LIB.lib_users u ON us.user_id = u.id;

COMMENT ON TABLE &workspace_schema..LIB_USER_SESSION_SESSION_ALL_V IS 'Complete session view with user details for all sessions';

-- User-specific view (filters by current APEX user)
CREATE OR REPLACE VIEW &workspace_schema..LIB_USER_SESSION_SESSION_V AS
SELECT *
FROM &workspace_schema..LIB_USER_SESSION_SESSION_ALL_V
WHERE email_address = LOWER(COALESCE(SYS_CONTEXT('APEX$SESSION','APP_USER'), USER));

COMMENT ON TABLE &workspace_schema..LIB_USER_SESSION_SESSION_V IS 'Current user session view (filtered by APEX user)';

-- Admin view (all sessions)
CREATE OR REPLACE VIEW &workspace_schema..LIB_USER_SESSION_SESSION_ALL_ADM_V AS
SELECT * FROM &workspace_schema..LIB_USER_SESSION_SESSION_ALL_V;

COMMENT ON TABLE &workspace_schema..LIB_USER_SESSION_SESSION_ALL_ADM_V IS 'Admin view of all user sessions';

-- Session reporting view with aggregated event data
CREATE OR REPLACE VIEW &workspace_schema..LIB_USER_SESSION_RPT_ADM_V AS
SELECT
    s.session_id,
    s.user_id,
    s.email_address,
    s.first_name || ' ' || s.last_name AS full_name,
    s.ip_address,
    s.browser_name,
    s.os_name,
    s.country,
    s.city,
    s.start_time,
    s.end_time,
    s.last_activity_time,
    s.session_status,
    s.duration_minutes,
    COUNT(e.id) AS event_count,
    MIN(e.creation_time) AS first_event_time,
    MAX(e.creation_time) AS last_event_time
FROM &workspace_schema..LIB_USER_SESSION_SESSION_ALL_V s
LEFT JOIN LIB.lib_session_events e ON s.session_id = e.session_id
GROUP BY
    s.session_id, s.user_id, s.email_address, s.first_name, s.last_name,
    s.ip_address, s.browser_name, s.os_name, s.country, s.city,
    s.start_time, s.end_time, s.last_activity_time, s.session_status, s.duration_minutes;

COMMENT ON TABLE &workspace_schema..LIB_USER_SESSION_RPT_ADM_V IS 'Admin session reporting view with event statistics';

-- Current sessions report (admin)
CREATE OR REPLACE VIEW &workspace_schema..LIB_USER_SESSION_RPT_ADM_CURR_V AS
SELECT * FROM &workspace_schema..LIB_USER_SESSION_RPT_ADM_V
WHERE session_status = 'ACTIVE';

COMMENT ON TABLE &workspace_schema..LIB_USER_SESSION_RPT_ADM_CURR_V IS 'Admin view of currently active sessions';

-- Previous/ended sessions report (admin)
CREATE OR REPLACE VIEW &workspace_schema..LIB_USER_SESSION_RPT_ADM_PREV_V AS
SELECT * FROM &workspace_schema..LIB_USER_SESSION_RPT_ADM_V
WHERE session_status = 'ENDED';

COMMENT ON TABLE &workspace_schema..LIB_USER_SESSION_RPT_ADM_PREV_V IS 'Admin view of ended sessions';

-- User-specific session report
CREATE OR REPLACE VIEW &workspace_schema..LIB_USER_SESSION_RPT_USER_V AS
SELECT * FROM &workspace_schema..LIB_USER_SESSION_RPT_ADM_V
WHERE email_address = LOWER(COALESCE(SYS_CONTEXT('APEX$SESSION','APP_USER'), USER));

COMMENT ON TABLE &workspace_schema..LIB_USER_SESSION_RPT_USER_V IS 'Current user session report (filtered by APEX user)';

-- User current sessions
CREATE OR REPLACE VIEW &workspace_schema..LIB_USER_SESSION_RPT_USER_CURR_V AS
SELECT * FROM &workspace_schema..LIB_USER_SESSION_RPT_USER_V
WHERE session_status = 'ACTIVE';

COMMENT ON TABLE &workspace_schema..LIB_USER_SESSION_RPT_USER_CURR_V IS 'Current user active sessions';

-- User previous sessions
CREATE OR REPLACE VIEW &workspace_schema..LIB_USER_SESSION_RPT_USER_PREV_V AS
SELECT * FROM &workspace_schema..LIB_USER_SESSION_RPT_USER_V
WHERE session_status = 'ENDED';

COMMENT ON TABLE &workspace_schema..LIB_USER_SESSION_RPT_USER_PREV_V IS 'Current user ended sessions';

-- Theme list view
CREATE OR REPLACE VIEW &workspace_schema..LIB_THEME_LIST_V AS
SELECT
    t.id AS theme_rec_id,
    t.theme_id,
    t.user_id,
    t.style,
    t.app_id,
    u.email_address,
    u.first_name,
    u.last_name,
    u.first_name || ' ' || u.last_name AS full_name,
    a.name AS app_name,
    a.code AS app_code,
    t.created_at,
    t.updated_at
FROM LIB.lib_themes t
JOIN LIB.lib_users u ON t.user_id = u.id
LEFT JOIN LIB.lib_applications a ON t.app_id = a.id;

COMMENT ON TABLE &workspace_schema..LIB_THEME_LIST_V IS 'User theme preferences with user and application details';

PROMPT All session and theme views created successfully
PROMPT ======================================
