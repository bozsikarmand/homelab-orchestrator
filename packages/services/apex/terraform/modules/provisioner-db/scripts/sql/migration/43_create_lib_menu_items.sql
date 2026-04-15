-- lib_menu_items: data-driven menu definitions used by Cards regions
-- across the platform. Supports hierarchy, per-item authorization scheme,
-- permission and module gates, badges, dividers and headers.

PROMPT ======================================
PROMPT Creating LIB.lib_menu_items
PROMPT ======================================

CREATE TABLE LIB.lib_menu_items (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- Logical menu this entry belongs to (e.g. 'USER_MENU', 'NAV', 'ADMIN')
    menu_code       VARCHAR2(50)   NOT NULL,
    -- Hierarchy (NULL = top-level)
    parent_id       NUMBER,
    -- Stable code, useful for seeds + scripts
    code            VARCHAR2(100)  NOT NULL,
    -- 'item' (clickable link), 'header' (label-only group), 'divider' (visual rule)
    item_type       VARCHAR2(10)   DEFAULT 'item' NOT NULL
        CHECK (item_type IN ('item','header','divider')),
    -- Translation key resolved via apex_lang.message
    label_msg_key   VARCHAR2(100),
    -- Optional translatable subtitle (for Cards' description)
    subtitle_msg_key VARCHAR2(100),
    -- Font APEX class (without 'fa' prefix in some templates; convention here: full e.g. 'fa-user-circle')
    icon            VARCHAR2(60),
    -- Target URL (supports APEX session-state substitutions like APP_SESSION, APP_ID)
    target_url      VARCHAR2(500),
    -- Open in new browser tab/window
    open_new_window NUMBER(1)      DEFAULT 0 NOT NULL,
    -- Optional badge: SQL expression evaluated per render to produce a count/text
    --   e.g. '(select count(*) from lib_messages where unread = 1 and user_id = lib_rbac_pkg.get_current_user_id)'
    badge_sql       VARCHAR2(1000),
    -- Authorization gate (any one of these may be set; ALL set must pass)
    apex_auth_scheme VARCHAR2(100),  -- APEX Authorization Scheme name
    permission_code  VARCHAR2(100),  -- lib_rbac_pkg.current_has_permission
    role_code        VARCHAR2(100),  -- lib_rbac_pkg.current_has_role
    module_code      VARCHAR2(100),  -- nxs_module_pkg.current_has_module
    -- Ordering + activation
    sort_order      NUMBER         DEFAULT 0 NOT NULL,
    is_active       NUMBER(1)      DEFAULT 1 NOT NULL,
    -- Audit
    created_at      TIMESTAMP      DEFAULT SYSTIMESTAMP NOT NULL,
    updated_at      TIMESTAMP,
    CONSTRAINT uk_lib_menu_items_code UNIQUE (menu_code, code),
    CONSTRAINT fk_lib_menu_items_parent FOREIGN KEY (parent_id)
        REFERENCES LIB.lib_menu_items(id) ON DELETE CASCADE
);

CREATE INDEX LIB.idx_lib_menu_items_lookup
    ON LIB.lib_menu_items(menu_code, parent_id, sort_order);

COMMENT ON TABLE LIB.lib_menu_items IS
    'Data-driven menu definitions for Cards-style menus. Cards regions select * from this table filtered by menu_code with auth/perm/module gates evaluated.';

GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_menu_items TO &workspace_schema;
CREATE OR REPLACE SYNONYM &workspace_schema..lib_menu_items FOR LIB.lib_menu_items;

COMMIT;

PROMPT ✓ lib_menu_items created
