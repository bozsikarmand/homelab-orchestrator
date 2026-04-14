/**
 * RBAC (Role-Based Access Control) engine.
 * Generic, reusable: role + permission checks, role assignment, and
 * lookup of the current authenticated user via lib_auth_sessions.
 *
 * Domain-specific concepts (modules, tenants) live in separate packages.
 *
 * @author Armand Bozsik
 * @created 2026
 */
create or replace package lib_rbac_pkg
as

  -- Check if a user has a specific permission (via roles or direct grant).
  function has_permission(
    p_user_id    in number
    , p_permission in varchar2
  ) return boolean;

  -- Check if a user has a specific role.
  function has_role(
    p_user_id in number
    , p_role    in varchar2
  ) return boolean;

  -- Convenience wrappers resolving user from the current APEX session.
  function current_has_permission(
    p_permission in varchar2
  ) return boolean;

  function current_has_role(
    p_role in varchar2
  ) return boolean;

  -- Assign / remove a role.
  procedure assign_role(
    p_user_id in number
    , p_role_id in number
  );

  procedure remove_role(
    p_user_id in number
    , p_role_id in number
  );

  -- Colon-delimited permission names for a user (for APEX
  -- authorization IS IN LIST style schemes).
  function get_user_permissions(
    p_user_id in number
  ) return varchar2;

  -- Numeric user id for the current APEX session. Looks up the
  -- row in lib_auth_sessions keyed by V('APP_SESSION'). Returns
  -- -1 if no active authenticated row is found.
  function get_current_user_id return number;

end lib_rbac_pkg;
/
