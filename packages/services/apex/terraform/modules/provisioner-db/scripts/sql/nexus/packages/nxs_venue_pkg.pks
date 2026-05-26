CREATE OR REPLACE PACKAGE CENTRAL.nxs_venue_pkg AS
    /**
     * Nexus Venue management package.
     */

    FUNCTION create_venue(
        p_tenant_id   IN NUMBER,
        p_name        IN VARCHAR2,
        p_name_en     IN VARCHAR2 DEFAULT NULL,
        p_address     IN VARCHAR2 DEFAULT NULL,
        p_city        IN VARCHAR2 DEFAULT NULL,
        p_postal_code IN VARCHAR2 DEFAULT NULL,
        p_phone       IN VARCHAR2 DEFAULT NULL,
        p_email       IN VARCHAR2 DEFAULT NULL,
        p_capacity    IN NUMBER   DEFAULT 0,
        p_badge_color IN VARCHAR2 DEFAULT NULL
    ) RETURN NUMBER;

    PROCEDURE update_venue(
        p_venue_id    IN NUMBER,
        p_name        IN VARCHAR2,
        p_name_en     IN VARCHAR2 DEFAULT NULL,
        p_address     IN VARCHAR2 DEFAULT NULL,
        p_city        IN VARCHAR2 DEFAULT NULL,
        p_postal_code IN VARCHAR2 DEFAULT NULL,
        p_phone       IN VARCHAR2 DEFAULT NULL,
        p_email       IN VARCHAR2 DEFAULT NULL,
        p_capacity    IN NUMBER   DEFAULT 0,
        p_badge_color IN VARCHAR2 DEFAULT NULL,
        p_status      IN VARCHAR2 DEFAULT 'active'
    );

    PROCEDURE assign_user(
        p_user_id  IN NUMBER,
        p_venue_id IN NUMBER
    );

    PROCEDURE remove_user(
        p_user_id  IN NUMBER,
        p_venue_id IN NUMBER
    );

END nxs_venue_pkg;
/
