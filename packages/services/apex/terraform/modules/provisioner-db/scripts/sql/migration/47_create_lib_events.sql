-- LIB.lib_events: central app-event audit table.
--
-- Replaces the scattered apex_debug.info() / .warn() calls that vanish in
-- production (where APEX_DEBUG is normally off). Anything worth knowing
-- about — login attempts, MFA outcomes, scraper runs, tenant changes —
-- writes one row here so a single SELECT answers operational questions.
--
-- Designed for high-write low-write-back: append-only, autonomous tx
-- in lib_event_pkg.log so business rollbacks don't erase the trail.
--
-- Companion views:
--   - lib_events_today_v   — today's counts grouped by category/action
--   - lib_recent_errors_v  — last 100 ERROR-level events
--   - lib_auth_events_v    — AUTH category last 7 days + user join

PROMPT ======================================
PROMPT Creating LIB.lib_events
PROMPT ======================================

DECLARE
  l_cnt NUMBER;
BEGIN
  SELECT COUNT(*) INTO l_cnt FROM dba_tables WHERE owner='LIB' AND table_name='LIB_EVENTS';
  IF l_cnt > 0 THEN
    DBMS_OUTPUT.PUT_LINE('LIB.lib_events already exists, skipping');
    RETURN;
  END IF;

  EXECUTE IMMEDIATE q'[
    CREATE TABLE LIB.lib_events (
      id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      event_at        TIMESTAMP    DEFAULT SYSTIMESTAMP NOT NULL,
      category        VARCHAR2(50) NOT NULL,
      action          VARCHAR2(100) NOT NULL,
      severity        VARCHAR2(10) DEFAULT 'INFO' NOT NULL
                      CHECK (severity IN ('INFO','WARN','ERROR')),
      user_id         NUMBER,
      apex_session_id NUMBER,
      ip_address      VARCHAR2(45),
      user_agent      VARCHAR2(500),
      payload         CLOB CHECK (payload IS JSON),
      created_by      VARCHAR2(100) DEFAULT SYS_CONTEXT('USERENV','SESSION_USER') NOT NULL
    )]';

  -- Hot path: recent-first scans
  EXECUTE IMMEDIATE 'CREATE INDEX LIB.idx_lib_events_at        ON LIB.lib_events(event_at DESC)';
  -- Category dashboards
  EXECUTE IMMEDIATE 'CREATE INDEX LIB.idx_lib_events_cat_at    ON LIB.lib_events(category, action, event_at DESC)';
  -- Per-user history
  EXECUTE IMMEDIATE 'CREATE INDEX LIB.idx_lib_events_user_at   ON LIB.lib_events(user_id, event_at DESC)';
  -- Error monitoring
  EXECUTE IMMEDIATE 'CREATE INDEX LIB.idx_lib_events_sev_at    ON LIB.lib_events(severity, event_at DESC)';
END;
/

-- Grants + synonym for &workspace_schema (CENTRAL).
DECLARE
  l_ws VARCHAR2(30) := UPPER('&workspace_schema');
BEGIN
  -- DELETE needed for lib_event_pkg.purge_old housekeeping job.
  EXECUTE IMMEDIATE 'GRANT SELECT, INSERT, DELETE ON LIB.lib_events TO ' || l_ws;
  BEGIN
    EXECUTE IMMEDIATE 'CREATE OR REPLACE SYNONYM ' || l_ws || '.lib_events FOR LIB.lib_events';
  EXCEPTION WHEN OTHERS THEN NULL; END;
END;
/

-- View 1: today rollup, the "is the platform healthy right now?" answer.
DECLARE
  l_ws VARCHAR2(30) := UPPER('&workspace_schema');
BEGIN
  EXECUTE IMMEDIATE 'CREATE OR REPLACE VIEW ' || l_ws || '.lib_events_today_v AS
    SELECT category, action, severity, COUNT(*) AS cnt,
           MIN(event_at) AS first_seen, MAX(event_at) AS last_seen
    FROM lib_events
    WHERE event_at >= TRUNC(SYSTIMESTAMP)
    GROUP BY category, action, severity
    ORDER BY cnt DESC';
END;
/

-- View 2: recent errors, "what's broken?"
DECLARE
  l_ws VARCHAR2(30) := UPPER('&workspace_schema');
BEGIN
  EXECUTE IMMEDIATE 'CREATE OR REPLACE VIEW ' || l_ws || '.lib_recent_errors_v AS
    SELECT id, event_at, category, action, user_id, apex_session_id,
           ip_address, payload
    FROM (
      SELECT * FROM lib_events
      WHERE severity = ''ERROR''
      ORDER BY event_at DESC
    ) WHERE ROWNUM <= 100';
END;
/

-- View 3: auth-flow events with user email join, for "who has been trying
-- to log in?" investigations.
DECLARE
  l_ws VARCHAR2(30) := UPPER('&workspace_schema');
BEGIN
  EXECUTE IMMEDIATE 'CREATE OR REPLACE VIEW ' || l_ws || '.lib_auth_events_v AS
    SELECT e.event_at, e.action, e.severity, e.user_id, u.email_address,
           e.apex_session_id, e.ip_address, e.user_agent, e.payload
    FROM lib_events e
    LEFT JOIN lib_users u ON u.id = e.user_id
    WHERE e.category IN (''AUTH'',''MFA'')
      AND e.event_at >= SYSTIMESTAMP - INTERVAL ''7'' DAY
    ORDER BY e.event_at DESC';
END;
/

PROMPT  ✓ lib_events created (table + indexes + grants + synonym + 3 views)
COMMIT;
