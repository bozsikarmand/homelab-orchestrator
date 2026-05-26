CREATE OR REPLACE PACKAGE BODY CENTRAL.nxs_scraper_pkg AS

    g_base_url       CONSTANT VARCHAR2(100) := 'https://vigszinhaz.hu';
    g_user_agent     CONSTANT VARCHAR2(200) :=
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' ||
        '(KHTML, like Gecko) Chrome/120.0 Safari/537.36 Nexus-Scraper/1.0';
    g_venue_radius   CONSTANT NUMBER := 3000;  -- chars to look around each URL

    -- locationId → venue name (matches what vigszinhaz.hu emits in JSON)
    TYPE t_loc_map IS TABLE OF VARCHAR2(200) INDEX BY VARCHAR2(8);
    g_loc_map t_loc_map;

    PROCEDURE init_loc_map IS
    BEGIN
        IF g_loc_map.COUNT > 0 THEN RETURN; END IF;
        -- data-venue="..." attribute values from vigszinhaz.hu Venue_venueMarker.
        -- (The legacy locationId JSON markers are double-escaped inside React
        -- prop strings on the live site, hard to regex; data-venue is plain.)
        g_loc_map('vig')   := 'Vígszínház';
        g_loc_map('pesti') := 'Pesti Színház';
        g_loc_map('hazi')  := 'Házi Színpad';
        g_loc_map('szalon'):= 'Víg Szalon';
    END init_loc_map;

    /* ------------------------------------------------------------------
     * fetch_url: GET an HTML page as CLOB. Uses UTL_HTTP, sets User-Agent.
     * ------------------------------------------------------------------ */
    FUNCTION fetch_url(p_url IN VARCHAR2) RETURN CLOB IS
        l_req       UTL_HTTP.req;
        l_resp      UTL_HTTP.resp;
        l_buf       VARCHAR2(32767);
        l_html      CLOB;
    BEGIN
        DBMS_LOB.CREATETEMPORARY(l_html, TRUE);
        UTL_HTTP.set_response_error_check(TRUE);
        UTL_HTTP.set_transfer_timeout(30);

        l_req := UTL_HTTP.begin_request(p_url, 'GET', UTL_HTTP.HTTP_VERSION_1_1);
        UTL_HTTP.set_header(l_req, 'User-Agent', g_user_agent);
        UTL_HTTP.set_header(l_req, 'Accept', 'text/html,*/*');
        UTL_HTTP.set_header(l_req, 'Accept-Charset', 'UTF-8');

        l_resp := UTL_HTTP.get_response(l_req);

        BEGIN
            LOOP
                UTL_HTTP.read_text(l_resp, l_buf, 32767);
                IF LENGTH(l_buf) > 0 THEN
                    DBMS_LOB.WRITEAPPEND(l_html, LENGTH(l_buf), l_buf);
                END IF;
            END LOOP;
        EXCEPTION
            WHEN UTL_HTTP.end_of_body THEN NULL;
        END;

        UTL_HTTP.end_response(l_resp);
        RETURN l_html;
    EXCEPTION
        WHEN OTHERS THEN
            BEGIN UTL_HTTP.end_response(l_resp); EXCEPTION WHEN OTHERS THEN NULL; END;
            DBMS_LOB.FREETEMPORARY(l_html);
            RAISE;
    END fetch_url;

    /* ------------------------------------------------------------------
     * resolve_venue_id: tenant_id + venue_name → venues.id
     * Falls back to the first venue named 'Vígszínház' for the tenant.
     * ------------------------------------------------------------------ */
    FUNCTION resolve_venue_id(
        p_tenant_id IN NUMBER,
        p_venue_name IN VARCHAR2
    ) RETURN NUMBER IS
        l_id NUMBER;
    BEGIN
        BEGIN
            SELECT id INTO l_id FROM nxs_venues
            WHERE tenant_id = p_tenant_id AND name = p_venue_name;
            RETURN l_id;
        EXCEPTION WHEN NO_DATA_FOUND THEN NULL;
        END;
        BEGIN
            SELECT id INTO l_id FROM nxs_venues
            WHERE tenant_id = p_tenant_id AND name = 'Vígszínház';
            RETURN l_id;
        EXCEPTION WHEN NO_DATA_FOUND THEN
            RETURN NULL;
        END;
    END resolve_venue_id;

    /* ------------------------------------------------------------------
     * extract_titles: produkciok URL → title map.
     * Matches <a ... href="/{lang}/{path}/{slug}/{YYYYMMDD-HHMM}">TITLE</a>
     * Returns an associative array keyed by slug.
     * ------------------------------------------------------------------ */
    PROCEDURE extract_titles(
        p_html IN  CLOB,
        p_lang IN  VARCHAR2,        -- 'hu' or 'en'
        p_titles OUT SYS.dbms_debug_vc2coll
    ) IS
        l_pos  NUMBER := 1;
        l_match VARCHAR2(2000);
        l_path VARCHAR2(20);
    BEGIN
        p_titles := SYS.dbms_debug_vc2coll();
        l_path := CASE WHEN p_lang = 'hu' THEN 'produkciok' ELSE 'productions' END;
        -- Title pattern: <a href="/{lang}/{path}/{slug}/YYYYMMDD-HHMM"...>TITLE</a>
        -- We capture everything from href to closing </a>, then post-process.
        LOOP
            l_match := REGEXP_SUBSTR(
                p_html,
                '<a[^>]*href="/' || p_lang || '/' || l_path || '/[^"/]+/[0-9]{8}-[0-9]{4}"[^>]*>[^<]+</a>',
                l_pos, 1, 'in');
            EXIT WHEN l_match IS NULL;
            p_titles.EXTEND;
            p_titles(p_titles.LAST) := l_match;
            l_pos := REGEXP_INSTR(
                p_html,
                '<a[^>]*href="/' || p_lang || '/' || l_path || '/[^"/]+/[0-9]{8}-[0-9]{4}"[^>]*>[^<]+</a>',
                l_pos, 1, 1, 'in');
            IF l_pos = 0 THEN EXIT; END IF;
        END LOOP;
    END extract_titles;

    /* ------------------------------------------------------------------
     * Helpers to pull slug, datetime, title from a captured <a> tag.
     * ------------------------------------------------------------------ */
    FUNCTION slug_from_anchor(p_anchor IN VARCHAR2) RETURN VARCHAR2 IS
    BEGIN
        RETURN REGEXP_SUBSTR(p_anchor, 'produkciok|productions/([^"/]+)/', 1, 1, 'i', 1);
    EXCEPTION WHEN OTHERS THEN
        RETURN NULL;
    END;

    /* ------------------------------------------------------------------
     * scrape_vigszinhaz: main routine.
     * ------------------------------------------------------------------ */
    PROCEDURE scrape_vigszinhaz(
        p_tenant_id IN NUMBER,
        p_year      IN NUMBER,
        p_month     IN NUMBER
    ) IS
        l_url_hu   VARCHAR2(500);
        l_url_en   VARCHAR2(500);
        l_html_hu  CLOB;
        l_html_en  CLOB;

        l_url_pos   NUMBER := 1;
        l_url_match VARCHAR2(500);
        l_url_start NUMBER;

        l_loc_pos   NUMBER := 1;
        l_loc_match VARCHAR2(200);

        l_slug      VARCHAR2(500);
        l_date_str  VARCHAR2(8);
        l_time_str  VARCHAR2(4);
        l_perf_ts   TIMESTAMP;
        l_external_url VARCHAR2(500);

        l_title     VARCHAR2(500);
        l_title_en  VARCHAR2(500);
        l_venue_name VARCHAR2(200);
        l_venue_id  NUMBER;
        l_loc_id    VARCHAR2(8);
        l_distance  NUMBER;
        l_min_dist  NUMBER;

        -- venue markers: position → venue name
        TYPE t_pos_to_venue IS TABLE OF VARCHAR2(200) INDEX BY PLS_INTEGER;
        l_venues_by_pos t_pos_to_venue;

        -- title maps: slug → title
        TYPE t_slug_titles IS TABLE OF VARCHAR2(500) INDEX BY VARCHAR2(500);
        l_titles_hu t_slug_titles;
        l_titles_en t_slug_titles;

        l_anchor   VARCHAR2(2000);
        l_anchor_pos NUMBER := 1;
        l_anchor_loc_id VARCHAR2(8);

        l_count_new NUMBER := 0;
        l_count_upd NUMBER := 0;
        l_seen_keys SYS.odcivarchar2list := SYS.odcivarchar2list();
    BEGIN
        init_loc_map;

        l_url_hu := g_base_url || '/hu/musor?start_date_year=' || p_year ||
                    '&start_date_month=' || p_month;
        l_url_en := g_base_url || '/en/program?start_date_year=' || p_year ||
                    '&start_date_month=' || p_month;

        DBMS_OUTPUT.PUT_LINE('Scraping ' || l_url_hu);
        l_html_hu := fetch_url(l_url_hu);
        DBMS_OUTPUT.PUT_LINE('  HU bytes: ' || DBMS_LOB.GETLENGTH(l_html_hu));
        BEGIN
            l_html_en := fetch_url(l_url_en);
            DBMS_OUTPUT.PUT_LINE('  EN bytes: ' || DBMS_LOB.GETLENGTH(l_html_en));
        EXCEPTION WHEN OTHERS THEN
            DBMS_OUTPUT.PUT_LINE('  EN fetch failed (continuing without EN titles): ' || SQLERRM);
            l_html_en := EMPTY_CLOB();
        END;

        /* -------- Build title maps (slug → title) -------- */
        l_anchor_pos := 1;
        LOOP
            l_anchor := REGEXP_SUBSTR(
                l_html_hu,
                '<a[^>]*href="/hu/produkciok/[^"/]+/[0-9]{8}-[0-9]{4}"[^>]*>[^<]+</a>',
                l_anchor_pos, 1, 'in');
            EXIT WHEN l_anchor IS NULL;
            l_slug  := REGEXP_SUBSTR(l_anchor, 'produkciok/([^"/]+)/', 1, 1, 'i', 1);
            l_title := REGEXP_SUBSTR(l_anchor, '>([^<]+)<', 1, 1, 'i', 1);
            l_title := TRIM(REPLACE(REPLACE(REPLACE(l_title,'&amp;','&'),'&quot;','"'),'&#039;',''''));
            IF l_slug IS NOT NULL AND l_title IS NOT NULL AND NOT l_titles_hu.EXISTS(l_slug) THEN
                l_titles_hu(l_slug) := SUBSTR(l_title, 1, 500);
            END IF;
            l_anchor_pos := REGEXP_INSTR(
                l_html_hu,
                '<a[^>]*href="/hu/produkciok/[^"/]+/[0-9]{8}-[0-9]{4}"[^>]*>[^<]+</a>',
                l_anchor_pos, 1, 1, 'in');
            EXIT WHEN l_anchor_pos = 0;
        END LOOP;
        DBMS_OUTPUT.PUT_LINE('  HU titles found: ' || l_titles_hu.COUNT);

        l_anchor_pos := 1;
        IF DBMS_LOB.GETLENGTH(l_html_en) > 0 THEN
            LOOP
                l_anchor := REGEXP_SUBSTR(
                    l_html_en,
                    '<a[^>]*href="/en/productions/[^"/]+/[0-9]{8}-[0-9]{4}"[^>]*>[^<]+</a>',
                    l_anchor_pos, 1, 'in');
                EXIT WHEN l_anchor IS NULL;
                l_slug  := REGEXP_SUBSTR(l_anchor, 'productions/([^"/]+)/', 1, 1, 'i', 1);
                l_title := REGEXP_SUBSTR(l_anchor, '>([^<]+)<', 1, 1, 'i', 1);
                l_title := TRIM(REPLACE(REPLACE(REPLACE(l_title,'&amp;','&'),'&quot;','"'),'&#039;',''''));
                IF l_slug IS NOT NULL AND l_title IS NOT NULL AND NOT l_titles_en.EXISTS(l_slug) THEN
                    l_titles_en(l_slug) := SUBSTR(l_title, 1, 500);
                END IF;
                l_anchor_pos := REGEXP_INSTR(
                    l_html_en,
                    '<a[^>]*href="/en/productions/[^"/]+/[0-9]{8}-[0-9]{4}"[^>]*>[^<]+</a>',
                    l_anchor_pos, 1, 1, 'in');
                EXIT WHEN l_anchor_pos = 0;
            END LOOP;
            DBMS_OUTPUT.PUT_LINE('  EN titles found: ' || l_titles_en.COUNT);
        END IF;

        /* -------- Build position → venue map from data-venue HTML attrs -------- */
        l_loc_pos := 1;
        LOOP
            l_anchor := REGEXP_SUBSTR(
                l_html_hu,
                'data-venue="(vig|pesti|szalon|hazi)"',
                l_loc_pos, 1, 'in');
            EXIT WHEN l_anchor IS NULL;
            l_anchor_loc_id := REGEXP_SUBSTR(l_anchor, '"([a-z]+)"', 1, 1, 'i', 1);
            l_url_start := REGEXP_INSTR(
                l_html_hu,
                'data-venue="(vig|pesti|szalon|hazi)"',
                l_loc_pos, 1, 0, 'in');
            IF l_anchor_loc_id IS NOT NULL AND g_loc_map.EXISTS(l_anchor_loc_id) THEN
                l_venues_by_pos(l_url_start) := g_loc_map(l_anchor_loc_id);
            END IF;
            l_loc_pos := REGEXP_INSTR(
                l_html_hu,
                'data-venue="(vig|pesti|szalon|hazi)"',
                l_loc_pos, 1, 1, 'in');
            EXIT WHEN l_loc_pos = 0;
        END LOOP;
        DBMS_OUTPUT.PUT_LINE('  Venue markers: ' || l_venues_by_pos.COUNT);

        /* -------- Walk every produkciok URL, attach nearest venue, upsert -------- */
        l_url_pos := 1;
        LOOP
            l_url_match := REGEXP_SUBSTR(
                l_html_hu,
                'produkciok/[^"/]+/[0-9]{8}-[0-9]{4}',
                l_url_pos, 1, 'in');
            EXIT WHEN l_url_match IS NULL;

            l_url_start := REGEXP_INSTR(
                l_html_hu,
                'produkciok/[^"/]+/[0-9]{8}-[0-9]{4}',
                l_url_pos, 1, 0, 'in');

            l_slug     := REGEXP_SUBSTR(l_url_match, 'produkciok/([^/]+)/', 1, 1, 'i', 1);
            l_date_str := SUBSTR(l_url_match, LENGTH(l_url_match) - 12, 8);
            l_time_str := SUBSTR(l_url_match, LENGTH(l_url_match) - 3, 4);

            -- next iteration position
            l_url_pos := REGEXP_INSTR(
                l_html_hu,
                'produkciok/[^"/]+/[0-9]{8}-[0-9]{4}',
                l_url_pos, 1, 1, 'in');

            l_external_url := '/hu/produkciok/' || l_slug || '/' || l_date_str || '-' || l_time_str;

            -- de-dup within this run
            IF l_seen_keys IS NOT NULL THEN
              DECLARE l_dup BOOLEAN := FALSE;
              BEGIN
                FOR i IN 1 .. l_seen_keys.COUNT LOOP
                  IF l_seen_keys(i) = l_external_url THEN l_dup := TRUE; EXIT; END IF;
                END LOOP;
                IF l_dup THEN
                  IF l_url_pos = 0 THEN EXIT; ELSE CONTINUE; END IF;
                END IF;
              END;
            END IF;
            l_seen_keys.EXTEND;
            l_seen_keys(l_seen_keys.LAST) := l_external_url;

            -- find nearest venue marker within radius
            l_venue_name := 'Vígszínház';  -- fallback
            l_min_dist := g_venue_radius + 1;
            DECLARE
              i PLS_INTEGER;
            BEGIN
              i := l_venues_by_pos.FIRST;
              WHILE i IS NOT NULL LOOP
                l_distance := ABS(i - l_url_start);
                IF l_distance < l_min_dist AND l_distance <= g_venue_radius THEN
                  l_min_dist := l_distance;
                  l_venue_name := l_venues_by_pos(i);
                END IF;
                i := l_venues_by_pos.NEXT(i);
              END LOOP;
            END;

            l_venue_id := resolve_venue_id(p_tenant_id, l_venue_name);
            IF l_venue_id IS NULL THEN
              DBMS_OUTPUT.PUT_LINE('  Skipping ' || l_slug || ' (' || l_date_str || ') — no venue');
              IF l_url_pos = 0 THEN EXIT; ELSE CONTINUE; END IF;
            END IF;

            -- title fallback: prettified slug
            l_title := NULL;
            IF l_titles_hu.EXISTS(l_slug) THEN l_title := l_titles_hu(l_slug); END IF;
            IF l_title IS NULL THEN
              l_title := INITCAP(REPLACE(REPLACE(l_slug, '_', ' '), '-', ' '));
            END IF;
            l_title_en := NULL;
            IF l_titles_en.EXISTS(l_slug) THEN l_title_en := l_titles_en(l_slug); END IF;

            -- compose performance timestamp
            l_perf_ts := TO_TIMESTAMP(l_date_str || l_time_str, 'YYYYMMDDHH24MI');

            -- upsert
            MERGE INTO nxs_performances p USING (
              SELECT p_tenant_id AS tenant_id, l_external_url AS external_url FROM dual
            ) s ON (p.tenant_id = s.tenant_id AND p.external_url = s.external_url)
            WHEN MATCHED THEN UPDATE SET
              p.venue_id         = l_venue_id,
              p.title            = l_title,
              p.title_en         = l_title_en,
              p.performance_date = l_perf_ts,
              p.last_scraped_at  = SYSTIMESTAMP,
              p.updated_at       = SYSTIMESTAMP
            WHEN NOT MATCHED THEN INSERT
              (tenant_id, venue_id, title, title_en, slug, performance_date,
               external_url, last_scraped_at, ticket_status)
              VALUES
              (p_tenant_id, l_venue_id, l_title, l_title_en, l_slug, l_perf_ts,
               l_external_url, SYSTIMESTAMP, 'available');

            -- (We don't bother distinguishing insert vs update; the seen_keys
            -- count below reports total processed for this run.)

            EXIT WHEN l_url_pos = 0;
        END LOOP;

        DBMS_LOB.FREETEMPORARY(l_html_hu);
        IF DBMS_LOB.GETLENGTH(l_html_en) > 0 THEN DBMS_LOB.FREETEMPORARY(l_html_en); END IF;

        DBMS_OUTPUT.PUT_LINE('  Done: ' || l_seen_keys.COUNT || ' performances processed for '
            || p_year || '-' || LPAD(p_month, 2, '0'));
        COMMIT;
    END scrape_vigszinhaz;

    /* ------------------------------------------------------------------ */
    PROCEDURE scrape_vigszinhaz_all(p_tenant_id IN NUMBER) IS
        l_dt DATE := TRUNC(SYSDATE, 'MM');
    BEGIN
        FOR i IN 0 .. 3 LOOP
            scrape_vigszinhaz(
                p_tenant_id => p_tenant_id,
                p_year      => EXTRACT(YEAR  FROM l_dt),
                p_month     => EXTRACT(MONTH FROM l_dt)
            );
            l_dt := ADD_MONTHS(l_dt, 1);
            -- be polite to vigszinhaz.hu (DBMS_SESSION.SLEEP needs no grants)
            DBMS_SESSION.SLEEP(2);
        END LOOP;
    END scrape_vigszinhaz_all;

    /* ------------------------------------------------------------------ */
    PROCEDURE scheduled_job IS
        l_tenant NUMBER;
    BEGIN
        SELECT id INTO l_tenant FROM lib.lib_tenants WHERE slug = 'default';
        scrape_vigszinhaz_all(l_tenant);
    END scheduled_job;

END nxs_scraper_pkg;
/
