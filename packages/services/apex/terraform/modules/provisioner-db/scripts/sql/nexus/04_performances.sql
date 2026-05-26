-- Nexus: Performances, Registrations, Assignments (Theatre domain) — in NXS
-- Run as SYSDBA in PDB (FREEPDB1)

ALTER SESSION SET CONTAINER = FREEPDB1;

-- Performances
CREATE TABLE NXS.nxs_performances (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       NUMBER         NOT NULL REFERENCES LIB.lib_tenants(id),
    venue_id        NUMBER         NOT NULL REFERENCES NXS.nxs_venues(id),
    title           VARCHAR2(500)  NOT NULL,
    title_en        VARCHAR2(500),
    slug            VARCHAR2(500),
    performance_date TIMESTAMP     NOT NULL,
    description     CLOB,
    director        VARCHAR2(200),
    genre           VARCHAR2(100),
    age_limit       NUMBER,
    image_url       VARCHAR2(1000),
    ticket_status   VARCHAR2(20)   DEFAULT 'available'
        CHECK (ticket_status IN ('available', 'sold_out', 'private')),
    special_notes   CLOB           CHECK (special_notes IS JSON),
    created_at      TIMESTAMP      DEFAULT SYSTIMESTAMP NOT NULL,
    updated_at      TIMESTAMP
);

CREATE INDEX NXS.idx_nxs_perf_tenant   ON NXS.nxs_performances(tenant_id);
CREATE INDEX NXS.idx_nxs_perf_date     ON NXS.nxs_performances(performance_date);
CREATE INDEX NXS.idx_nxs_perf_venue    ON NXS.nxs_performances(venue_id, performance_date);

-- Performance registrations
CREATE TABLE NXS.nxs_performance_users (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    performance_id  NUMBER         NOT NULL REFERENCES NXS.nxs_performances(id) ON DELETE CASCADE,
    user_id         NUMBER         NOT NULL REFERENCES LIB.lib_users(id),
    status          VARCHAR2(20)   DEFAULT 'registered'
        CHECK (status IN ('registered', 'confirmed', 'cancelled')),
    note            VARCHAR2(4000),
    created_at      TIMESTAMP      DEFAULT SYSTIMESTAMP NOT NULL,
    UNIQUE (performance_id, user_id)
);

CREATE INDEX NXS.idx_nxs_perfuser_user ON NXS.nxs_performance_users(user_id, status);

-- Assignment role catalog
CREATE TABLE NXS.nxs_assignment_roles (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       NUMBER         REFERENCES LIB.lib_tenants(id) ON DELETE CASCADE,
    name            VARCHAR2(100)  NOT NULL,
    color           VARCHAR2(20),
    sort_order      NUMBER         DEFAULT 0,
    is_active       NUMBER(1)      DEFAULT 1 NOT NULL,
    UNIQUE (tenant_id, name)
);

-- Performance ↔ User assignments
CREATE TABLE NXS.nxs_perf_assignments (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       NUMBER         REFERENCES LIB.lib_tenants(id),
    performance_id  NUMBER         NOT NULL REFERENCES NXS.nxs_performances(id) ON DELETE CASCADE,
    user_id         NUMBER         NOT NULL REFERENCES LIB.lib_users(id),
    role_id         NUMBER         REFERENCES NXS.nxs_assignment_roles(id),
    custom_role     VARCHAR2(200),
    assigned_by     NUMBER         REFERENCES LIB.lib_users(id),
    notes           VARCHAR2(4000),
    created_at      TIMESTAMP      DEFAULT SYSTIMESTAMP NOT NULL,
    UNIQUE (performance_id, user_id)
);

-- Grants + synonyms
GRANT SELECT, INSERT, UPDATE, DELETE ON NXS.nxs_performances       TO CENTRAL;
GRANT SELECT, INSERT, UPDATE, DELETE ON NXS.nxs_performance_users  TO CENTRAL;
GRANT SELECT, INSERT, UPDATE, DELETE ON NXS.nxs_assignment_roles   TO CENTRAL;
GRANT SELECT, INSERT, UPDATE, DELETE ON NXS.nxs_perf_assignments   TO CENTRAL;

CREATE OR REPLACE SYNONYM CENTRAL.nxs_performances      FOR NXS.nxs_performances;
CREATE OR REPLACE SYNONYM CENTRAL.nxs_performance_users FOR NXS.nxs_performance_users;
CREATE OR REPLACE SYNONYM CENTRAL.nxs_assignment_roles  FOR NXS.nxs_assignment_roles;
CREATE OR REPLACE SYNONYM CENTRAL.nxs_perf_assignments  FOR NXS.nxs_perf_assignments;

COMMIT;

PROMPT Nexus: performances tables created in NXS
EXIT;
