CREATE OR REPLACE PACKAGE BODY CENTRAL.nxs_venue_pkg AS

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
    ) RETURN NUMBER IS
        v_id NUMBER;
    BEGIN
        INSERT INTO nxs_venues (
            tenant_id, name, name_en, address, city,
            postal_code, phone, email, capacity, badge_color
        ) VALUES (
            p_tenant_id, p_name, p_name_en, p_address, p_city,
            p_postal_code, p_phone, p_email, p_capacity, p_badge_color
        ) RETURNING id INTO v_id;
        RETURN v_id;
    END create_venue;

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
    ) IS
    BEGIN
        UPDATE nxs_venues
        SET name        = p_name,
            name_en     = p_name_en,
            address     = p_address,
            city        = p_city,
            postal_code = p_postal_code,
            phone       = p_phone,
            email       = p_email,
            capacity    = p_capacity,
            badge_color = p_badge_color,
            status      = p_status,
            updated_at  = SYSTIMESTAMP
        WHERE id = p_venue_id;
    END update_venue;

    PROCEDURE assign_user(
        p_user_id  IN NUMBER,
        p_venue_id IN NUMBER
    ) IS
    BEGIN
        INSERT INTO nxs_user_venues (user_id, venue_id)
        VALUES (p_user_id, p_venue_id);
    EXCEPTION WHEN DUP_VAL_ON_INDEX THEN NULL;
    END assign_user;

    PROCEDURE remove_user(
        p_user_id  IN NUMBER,
        p_venue_id IN NUMBER
    ) IS
    BEGIN
        DELETE FROM nxs_user_venues
        WHERE user_id = p_user_id AND venue_id = p_venue_id;
    END remove_user;

END nxs_venue_pkg;
/
