CREATE OR REPLACE PACKAGE BODY CENTRAL.nxs_theatre_pkg AS

    FUNCTION create_performance(
        p_tenant_id        IN NUMBER,
        p_venue_id         IN NUMBER,
        p_title            IN VARCHAR2,
        p_title_en         IN VARCHAR2 DEFAULT NULL,
        p_performance_date IN TIMESTAMP,
        p_description      IN CLOB     DEFAULT NULL,
        p_director         IN VARCHAR2 DEFAULT NULL,
        p_genre            IN VARCHAR2 DEFAULT NULL,
        p_age_limit        IN NUMBER   DEFAULT NULL,
        p_ticket_status    IN VARCHAR2 DEFAULT 'available'
    ) RETURN NUMBER IS
        v_id NUMBER;
    BEGIN
        INSERT INTO nxs_performances (
            tenant_id, venue_id, title, title_en, slug,
            performance_date, description, director, genre,
            age_limit, ticket_status
        ) VALUES (
            p_tenant_id, p_venue_id, p_title, p_title_en,
            LOWER(REGEXP_REPLACE(TRANSLATE(p_title, ' áéíóöőúüű', '-aeiooouuu'), '[^a-z0-9-]', '')),
            p_performance_date, p_description, p_director, p_genre,
            p_age_limit, p_ticket_status
        ) RETURNING id INTO v_id;
        RETURN v_id;
    END create_performance;

    PROCEDURE update_performance(
        p_performance_id   IN NUMBER,
        p_venue_id         IN NUMBER,
        p_title            IN VARCHAR2,
        p_title_en         IN VARCHAR2 DEFAULT NULL,
        p_performance_date IN TIMESTAMP,
        p_description      IN CLOB     DEFAULT NULL,
        p_director         IN VARCHAR2 DEFAULT NULL,
        p_genre            IN VARCHAR2 DEFAULT NULL,
        p_age_limit        IN NUMBER   DEFAULT NULL,
        p_ticket_status    IN VARCHAR2 DEFAULT 'available'
    ) IS
    BEGIN
        UPDATE nxs_performances
        SET venue_id         = p_venue_id,
            title            = p_title,
            title_en         = p_title_en,
            performance_date = p_performance_date,
            description      = p_description,
            director         = p_director,
            genre            = p_genre,
            age_limit        = p_age_limit,
            ticket_status    = p_ticket_status,
            updated_at       = SYSTIMESTAMP
        WHERE id = p_performance_id;
    END update_performance;

    PROCEDURE delete_performance(p_performance_id IN NUMBER) IS
    BEGIN
        DELETE FROM nxs_performances WHERE id = p_performance_id;
    END delete_performance;

    -- Registration
    PROCEDURE register_user(
        p_performance_id IN NUMBER,
        p_user_id        IN NUMBER,
        p_note           IN VARCHAR2 DEFAULT NULL
    ) IS
    BEGIN
        MERGE INTO nxs_performance_users pu
        USING DUAL ON (pu.performance_id = p_performance_id AND pu.user_id = p_user_id)
        WHEN MATCHED THEN
            UPDATE SET status = 'registered', note = NVL(p_note, pu.note)
        WHEN NOT MATCHED THEN
            INSERT (performance_id, user_id, status, note)
            VALUES (p_performance_id, p_user_id, 'registered', p_note);
    END register_user;

    PROCEDURE cancel_registration(
        p_performance_id IN NUMBER,
        p_user_id        IN NUMBER
    ) IS
    BEGIN
        UPDATE nxs_performance_users
        SET status = 'cancelled'
        WHERE performance_id = p_performance_id AND user_id = p_user_id;
    END cancel_registration;

    PROCEDURE confirm_registration(
        p_performance_id IN NUMBER,
        p_user_id        IN NUMBER
    ) IS
    BEGIN
        UPDATE nxs_performance_users
        SET status = 'confirmed'
        WHERE performance_id = p_performance_id AND user_id = p_user_id;
    END confirm_registration;

    -- Assignments
    PROCEDURE assign_user(
        p_performance_id IN NUMBER,
        p_user_id        IN NUMBER,
        p_role_id        IN NUMBER   DEFAULT NULL,
        p_custom_role    IN VARCHAR2 DEFAULT NULL,
        p_assigned_by    IN NUMBER   DEFAULT NULL
    ) IS
        v_tenant_id NUMBER;
    BEGIN
        SELECT tenant_id INTO v_tenant_id
        FROM nxs_performances WHERE id = p_performance_id;

        MERGE INTO nxs_perf_assignments pa
        USING DUAL ON (pa.performance_id = p_performance_id AND pa.user_id = p_user_id)
        WHEN MATCHED THEN
            UPDATE SET role_id     = p_role_id,
                       custom_role = p_custom_role,
                       assigned_by = p_assigned_by
        WHEN NOT MATCHED THEN
            INSERT (tenant_id, performance_id, user_id, role_id, custom_role, assigned_by)
            VALUES (v_tenant_id, p_performance_id, p_user_id, p_role_id, p_custom_role, p_assigned_by);
    END assign_user;

    PROCEDURE remove_assignment(
        p_performance_id IN NUMBER,
        p_user_id        IN NUMBER
    ) IS
    BEGIN
        DELETE FROM nxs_perf_assignments
        WHERE performance_id = p_performance_id AND user_id = p_user_id;
    END remove_assignment;

    -- Hours
    PROCEDURE log_hours(
        p_tenant_id IN NUMBER,
        p_user_id   IN NUMBER,
        p_venue_id  IN NUMBER   DEFAULT NULL,
        p_work_date IN DATE,
        p_hours     IN NUMBER   DEFAULT NULL,
        p_type      IN VARCHAR2 DEFAULT 'hours',
        p_shortcode IN VARCHAR2 DEFAULT NULL,
        p_note      IN VARCHAR2 DEFAULT NULL
    ) IS
    BEGIN
        MERGE INTO nxs_user_hours uh
        USING DUAL ON (uh.tenant_id = p_tenant_id AND uh.user_id = p_user_id AND uh.work_date = p_work_date)
        WHEN MATCHED THEN
            UPDATE SET venue_id   = p_venue_id,
                       type       = p_type,
                       hours      = p_hours,
                       shortcode  = p_shortcode,
                       note       = p_note,
                       updated_at = SYSTIMESTAMP
        WHEN NOT MATCHED THEN
            INSERT (tenant_id, user_id, venue_id, work_date, type, hours, shortcode, note)
            VALUES (p_tenant_id, p_user_id, p_venue_id, p_work_date, p_type, p_hours, p_shortcode, p_note);
    END log_hours;

    PROCEDURE delete_hours(p_hour_id IN NUMBER) IS
    BEGIN
        DELETE FROM nxs_user_hours WHERE id = p_hour_id;
    END delete_hours;

    FUNCTION get_hours_summary(
        p_tenant_id  IN NUMBER,
        p_start_date IN DATE,
        p_end_date   IN DATE
    ) RETURN SYS_REFCURSOR IS
        v_cur SYS_REFCURSOR;
    BEGIN
        OPEN v_cur FOR
            SELECT u.id AS user_id,
                   u.first_name || ' ' || u.last_name AS user_name,
                   v.name AS venue_name,
                   COUNT(*) AS days_worked,
                   SUM(CASE WHEN h.type = 'hours' THEN h.hours ELSE 0 END) AS total_hours,
                   SUM(CASE WHEN h.type = 'shortcode' THEN 1 ELSE 0 END) AS shortcode_days
            FROM nxs_user_hours h
            JOIN lib_users u ON u.id = h.user_id
            LEFT JOIN nxs_venues v ON v.id = h.venue_id
            WHERE h.tenant_id = p_tenant_id
              AND h.work_date BETWEEN p_start_date AND p_end_date
            GROUP BY u.id, u.first_name, u.last_name, v.name
            ORDER BY u.last_name, u.first_name;
        RETURN v_cur;
    END get_hours_summary;

END nxs_theatre_pkg;
/

