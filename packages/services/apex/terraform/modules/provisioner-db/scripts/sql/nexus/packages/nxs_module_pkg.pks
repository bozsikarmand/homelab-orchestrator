CREATE OR REPLACE PACKAGE CENTRAL.nxs_module_pkg AS
    /**
     * Nexus module access checks.
     *
     * Generic RBAC (roles, permissions) lives in lib_rbac_pkg (LIB-ben).
     * This package handles only the Nexus-specific notion of "modules"
     * (theatre / invoicing / ambulance) — which users have access to
     * which modules, and whether modules are globally active.
     */

    -- Check if a user has access to a given module (by module name).
    FUNCTION has_module(
        p_user_id IN NUMBER,
        p_module  IN VARCHAR2
    ) RETURN BOOLEAN;

    -- Convenience wrapper for the current APEX session user.
    FUNCTION current_has_module(
        p_module IN VARCHAR2
    ) RETURN BOOLEAN;

END nxs_module_pkg;
/
