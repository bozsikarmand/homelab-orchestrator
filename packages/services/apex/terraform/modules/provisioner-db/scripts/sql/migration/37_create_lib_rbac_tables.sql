-- Migration script: Create RBAC + auth session tables in LIB schema
-- Description: Reusable RBAC engine tables (roles, permissions, pivots)
--              and the authenticated APEX session tracking table.
-- Created: 2026-04-14
-- Schema: LIB

PROMPT ======================================
PROMPT Creating RBAC tables in LIB schema
PROMPT ======================================

-- Roles (tenant-scoped; tenant_id NULL = global role)
CREATE TABLE LIB.lib_roles (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       NUMBER,
    name            VARCHAR2(100)  NOT NULL,
    display_name    VARCHAR2(200),
    guard_name      VARCHAR2(50)   DEFAULT 'web',
    created_at      TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    updated_at      TIMESTAMP,
    CONSTRAINT uk_lib_roles_tenant_name UNIQUE (tenant_id, name, guard_name)
);

COMMENT ON TABLE LIB.lib_roles IS 'RBAC roles — tenant-scoped, with tenant_id NULL for global roles';

-- Permissions (global)
CREATE TABLE LIB.lib_permissions (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name            VARCHAR2(100)  NOT NULL UNIQUE,
    display_name    VARCHAR2(200),
    module          VARCHAR2(50),
    guard_name      VARCHAR2(50)   DEFAULT 'web',
    created_at      TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL
);

CREATE INDEX LIB.idx_lib_perm_module ON LIB.lib_permissions(module);

COMMENT ON TABLE LIB.lib_permissions IS 'RBAC permissions — global, optionally tagged with a module';

-- Role ↔ Permission pivot
CREATE TABLE LIB.lib_role_permissions (
    role_id         NUMBER NOT NULL,
    permission_id   NUMBER NOT NULL,
    PRIMARY KEY (role_id, permission_id),
    CONSTRAINT fk_lib_rp_role FOREIGN KEY (role_id)
        REFERENCES LIB.lib_roles(id) ON DELETE CASCADE,
    CONSTRAINT fk_lib_rp_perm FOREIGN KEY (permission_id)
        REFERENCES LIB.lib_permissions(id) ON DELETE CASCADE
);

-- User ↔ Role pivot
CREATE TABLE LIB.lib_user_roles (
    user_id         NUMBER NOT NULL,
    role_id         NUMBER NOT NULL,
    PRIMARY KEY (user_id, role_id),
    CONSTRAINT fk_lib_ur_user FOREIGN KEY (user_id)
        REFERENCES LIB.lib_users(id) ON DELETE CASCADE,
    CONSTRAINT fk_lib_ur_role FOREIGN KEY (role_id)
        REFERENCES LIB.lib_roles(id) ON DELETE CASCADE
);

-- Direct User ↔ Permission (per-user overrides)
CREATE TABLE LIB.lib_user_permissions (
    user_id         NUMBER NOT NULL,
    permission_id   NUMBER NOT NULL,
    PRIMARY KEY (user_id, permission_id),
    CONSTRAINT fk_lib_up_user FOREIGN KEY (user_id)
        REFERENCES LIB.lib_users(id) ON DELETE CASCADE,
    CONSTRAINT fk_lib_up_perm FOREIGN KEY (permission_id)
        REFERENCES LIB.lib_permissions(id) ON DELETE CASCADE
);

-- Authenticated APEX session tracking (fully authenticated Stage 2)
CREATE TABLE LIB.lib_auth_sessions (
    apex_session_id  NUMBER         PRIMARY KEY,
    user_id          NUMBER         NOT NULL,
    authenticated_at TIMESTAMP      DEFAULT SYSTIMESTAMP NOT NULL,
    expires_at       TIMESTAMP,
    CONSTRAINT fk_lib_auth_sess_user FOREIGN KEY (user_id)
        REFERENCES LIB.lib_users(id) ON DELETE CASCADE
);

CREATE INDEX LIB.idx_lib_auth_sess_user ON LIB.lib_auth_sessions(user_id);

COMMENT ON TABLE LIB.lib_auth_sessions IS 'Tracks fully-authenticated APEX sessions for cross-app session sharing';

COMMIT;

PROMPT ✓ RBAC tables created successfully in LIB schema
PROMPT ======================================
