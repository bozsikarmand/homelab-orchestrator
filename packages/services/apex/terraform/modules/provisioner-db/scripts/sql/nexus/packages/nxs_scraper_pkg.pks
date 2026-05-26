CREATE OR REPLACE PACKAGE CENTRAL.nxs_scraper_pkg AS
    /**
     * Vígszínház performance scraper.
     *
     * Pulls the monthly schedule from vigszinhaz.hu (HU + EN) and upserts
     * nxs_performances records for the given tenant. Idempotent — running
     * twice for the same month replaces what changed and skips what didn't.
     *
     * Originally a Laravel scraper (PerformanceScraperService.php); ported
     * to PL/SQL so DBMS_SCHEDULER can run it monthly without external infra.
     */

    -- One-shot: fetch + parse + upsert one (year, month) for one tenant.
    PROCEDURE scrape_vigszinhaz(
        p_tenant_id IN NUMBER,
        p_year      IN NUMBER,
        p_month     IN NUMBER
    );

    -- Convenience: current month + next 3.
    PROCEDURE scrape_vigszinhaz_all(
        p_tenant_id IN NUMBER
    );

    -- DBMS_SCHEDULER target — calls scrape_vigszinhaz_all for the Default
    -- tenant (slug='default'). Wrap your own job for other tenants.
    PROCEDURE scheduled_job;

END nxs_scraper_pkg;
/
