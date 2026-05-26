CREATE OR REPLACE PACKAGE CENTRAL.nxs_theatre_pkg AS
    /**
     * Nexus Theatre module — performances, registrations, assignments, hours.
     */

    -- Performance CRUD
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
    ) RETURN NUMBER;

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
    );

    PROCEDURE delete_performance(p_performance_id IN NUMBER);

    -- Registration
    PROCEDURE register_user(
        p_performance_id IN NUMBER,
        p_user_id        IN NUMBER,
        p_note           IN VARCHAR2 DEFAULT NULL
    );

    PROCEDURE cancel_registration(
        p_performance_id IN NUMBER,
        p_user_id        IN NUMBER
    );

    PROCEDURE confirm_registration(
        p_performance_id IN NUMBER,
        p_user_id        IN NUMBER
    );

    -- Assignments
    PROCEDURE assign_user(
        p_performance_id IN NUMBER,
        p_user_id        IN NUMBER,
        p_role_id        IN NUMBER   DEFAULT NULL,
        p_custom_role    IN VARCHAR2 DEFAULT NULL,
        p_assigned_by    IN NUMBER   DEFAULT NULL
    );

    PROCEDURE remove_assignment(
        p_performance_id IN NUMBER,
        p_user_id        IN NUMBER
    );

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
    );

    PROCEDURE delete_hours(p_hour_id IN NUMBER);

    -- Hours report: total hours per user for a date range
    FUNCTION get_hours_summary(
        p_tenant_id  IN NUMBER,
        p_start_date IN DATE,
        p_end_date   IN DATE
    ) RETURN SYS_REFCURSOR;

END nxs_theatre_pkg;
/
