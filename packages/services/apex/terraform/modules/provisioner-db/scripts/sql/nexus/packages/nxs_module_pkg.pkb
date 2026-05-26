CREATE OR REPLACE PACKAGE BODY CENTRAL.nxs_module_pkg AS

    FUNCTION has_module(
        p_user_id IN NUMBER,
        p_module  IN VARCHAR2
    ) RETURN BOOLEAN IS
        v_count NUMBER;
    BEGIN
        SELECT COUNT(*) INTO v_count
        FROM lib_user_modules um
        JOIN lib_modules m ON m.id = um.module_id
        WHERE um.user_id = p_user_id
          AND m.name = p_module
          AND m.is_active = 1;
        RETURN v_count > 0;
    END has_module;

    FUNCTION current_has_module(
        p_module IN VARCHAR2
    ) RETURN BOOLEAN IS
    BEGIN
        RETURN has_module(
            p_user_id => lib_rbac_pkg.get_current_user_id,
            p_module  => p_module
        );
    END current_has_module;

END nxs_module_pkg;
/
