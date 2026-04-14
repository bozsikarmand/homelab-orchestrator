-- Create reusable library tables in LIB schema.
-- These are generic infrastructure (email templates/schedules/logs,
-- key/value settings, multi-tenancy, feature modules) that any app
-- sharing this platform can use. Nexus-specific seed data will
-- populate these tables, but the shape is generic.

PROMPT ======================================
PROMPT Creating reusable LIB infrastructure tables
PROMPT ======================================

-- Tenants (generic multi-tenancy root)
CREATE TABLE LIB.lib_tenants (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name            VARCHAR2(200) NOT NULL,
    slug            VARCHAR2(100) NOT NULL UNIQUE,
    domain          VARCHAR2(200),
    settings        CLOB CHECK (settings IS JSON),
    is_active       NUMBER(1) DEFAULT 1 NOT NULL,
    created_at      TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    updated_at      TIMESTAMP
);
COMMENT ON TABLE LIB.lib_tenants IS 'Generic multi-tenant root — each row represents a logical tenant';

-- Modules (generic feature catalog — rows populated by app seeds)
CREATE TABLE LIB.lib_modules (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name            VARCHAR2(50)  NOT NULL UNIQUE,
    display_name    VARCHAR2(100) NOT NULL,
    description     VARCHAR2(4000),
    icon            VARCHAR2(50),
    primary_color   VARCHAR2(20),
    is_active       NUMBER(1) DEFAULT 1 NOT NULL
);
COMMENT ON TABLE LIB.lib_modules IS 'Named feature modules — app seeds populate the rows';

-- Tenant ↔ Module pivot with per-tenant module settings
CREATE TABLE LIB.lib_tenant_modules (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       NUMBER NOT NULL,
    module_id       NUMBER NOT NULL,
    settings        CLOB CHECK (settings IS JSON),
    expires_at      TIMESTAMP,
    CONSTRAINT uk_lib_tenant_modules UNIQUE (tenant_id, module_id),
    CONSTRAINT fk_lib_tm_tenant FOREIGN KEY (tenant_id)
        REFERENCES LIB.lib_tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_lib_tm_module FOREIGN KEY (module_id)
        REFERENCES LIB.lib_modules(id)
);

-- User ↔ Module (per-user module access overrides)
CREATE TABLE LIB.lib_user_modules (
    user_id         NUMBER NOT NULL,
    module_id       NUMBER NOT NULL,
    CONSTRAINT uk_lib_user_modules UNIQUE (user_id, module_id),
    CONSTRAINT fk_lib_um_user FOREIGN KEY (user_id)
        REFERENCES LIB.lib_users(id) ON DELETE CASCADE,
    CONSTRAINT fk_lib_um_module FOREIGN KEY (module_id)
        REFERENCES LIB.lib_modules(id)
);

-- Settings (generic key/value, optionally tenant-scoped)
CREATE TABLE LIB.lib_settings (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       NUMBER,
    setting_key     VARCHAR2(200) NOT NULL,
    setting_value   CLOB,
    updated_at      TIMESTAMP,
    CONSTRAINT uk_lib_settings UNIQUE (tenant_id, setting_key),
    CONSTRAINT fk_lib_settings_tenant FOREIGN KEY (tenant_id)
        REFERENCES LIB.lib_tenants(id) ON DELETE CASCADE
);

-- Email templates
CREATE TABLE LIB.lib_email_templates (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       NUMBER,
    module          VARCHAR2(50),
    name            VARCHAR2(200) NOT NULL,
    subject         VARCHAR2(500) NOT NULL,
    body            CLOB NOT NULL,
    variables       CLOB CHECK (variables IS JSON),
    status          VARCHAR2(20) DEFAULT 'active',
    is_system       NUMBER(1) DEFAULT 0,
    system_key      VARCHAR2(100),
    locale          VARCHAR2(10) DEFAULT 'hu',
    CONSTRAINT fk_lib_email_tpl_tenant FOREIGN KEY (tenant_id)
        REFERENCES LIB.lib_tenants(id) ON DELETE CASCADE
);

-- Email schedules
CREATE TABLE LIB.lib_email_schedules (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       NUMBER NOT NULL,
    module          VARCHAR2(50),
    template_id     NUMBER NOT NULL,
    name            VARCHAR2(200),
    frequency       VARCHAR2(20)
        CHECK (frequency IN ('hourly','daily','weekly','monthly','yearly')),
    send_time       VARCHAR2(8),
    weekdays        CLOB CHECK (weekdays IS JSON),
    day_of_month    NUMBER,
    recipients      CLOB NOT NULL CHECK (recipients IS JSON),
    status          VARCHAR2(20) DEFAULT 'active',
    last_sent_at    TIMESTAMP,
    CONSTRAINT fk_lib_email_sch_tenant FOREIGN KEY (tenant_id)
        REFERENCES LIB.lib_tenants(id),
    CONSTRAINT fk_lib_email_sch_tpl FOREIGN KEY (template_id)
        REFERENCES LIB.lib_email_templates(id)
);

-- Email logs (sent / failed / pending)
CREATE TABLE LIB.lib_email_logs (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       NUMBER,
    module          VARCHAR2(50),
    template_id     NUMBER,
    schedule_id     NUMBER,
    recipient       VARCHAR2(500) NOT NULL,
    subject         VARCHAR2(500),
    status          VARCHAR2(20) DEFAULT 'pending'
        CHECK (status IN ('sent','failed','pending')),
    error_message   VARCHAR2(4000),
    sent_at         TIMESTAMP,
    created_at      TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT fk_lib_email_log_tenant FOREIGN KEY (tenant_id)
        REFERENCES LIB.lib_tenants(id),
    CONSTRAINT fk_lib_email_log_tpl FOREIGN KEY (template_id)
        REFERENCES LIB.lib_email_templates(id),
    CONSTRAINT fk_lib_email_log_sch FOREIGN KEY (schedule_id)
        REFERENCES LIB.lib_email_schedules(id)
);

COMMIT;

PROMPT ✓ LIB reusable tables created
