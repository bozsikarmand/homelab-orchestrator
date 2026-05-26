-- DBMS_SCHEDULER job: scrape vigszinhaz.hu daily.
-- Runs nxs_scraper_pkg.scheduled_job (current + next 3 months) every
-- day at 03:00 — vigszinhaz.hu publishes new performances throughout
-- the month so daily polling stays fresh without much load.
--
-- Idempotent: drops existing job first.
ALTER SESSION SET CONTAINER = FREEPDB1;
SET DEFINE OFF
SET SERVEROUTPUT ON

DECLARE
  l_cnt NUMBER;
BEGIN
  SELECT COUNT(*) INTO l_cnt FROM dba_scheduler_jobs
   WHERE owner='CENTRAL' AND job_name='NXS_VIG_SCRAPER_DAILY';
  IF l_cnt > 0 THEN
    DBMS_SCHEDULER.drop_job('CENTRAL.NXS_VIG_SCRAPER_DAILY', TRUE);
  END IF;
END;
/

BEGIN
  DBMS_SCHEDULER.create_job(
    job_name        => 'CENTRAL.NXS_VIG_SCRAPER_DAILY',
    job_type        => 'PLSQL_BLOCK',
    job_action      => q'[BEGIN UTL_HTTP.set_wallet('system:'); CENTRAL.nxs_scraper_pkg.scheduled_job; END;]',
    start_date      => SYSTIMESTAMP,
    repeat_interval => 'FREQ=DAILY;BYHOUR=3;BYMINUTE=0;BYSECOND=0',
    enabled         => TRUE,
    auto_drop       => FALSE,
    comments        => 'Scrape Vigszinhaz monthly schedule (current + next 3 months) for the Default tenant.'
  );
  DBMS_OUTPUT.PUT_LINE('Created NXS_VIG_SCRAPER_DAILY (FREQ=DAILY @ 03:00)');
END;
/
EXIT;
