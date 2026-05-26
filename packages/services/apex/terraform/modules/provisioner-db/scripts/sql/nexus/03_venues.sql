-- Nexus: Venues (Theatre domain) — in NXS schema
-- Run as SYSDBA in PDB (FREEPDB1)

ALTER SESSION SET CONTAINER = FREEPDB1;

CREATE TABLE NXS.nxs_venues (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       NUMBER         NOT NULL REFERENCES LIB.lib_tenants(id),
    name            VARCHAR2(200)  NOT NULL,
    name_en         VARCHAR2(200),
    address         VARCHAR2(500),
    city            VARCHAR2(100),
    postal_code     VARCHAR2(20),
    phone           VARCHAR2(50),
    email           VARCHAR2(200),
    website         VARCHAR2(500),
    badge_color     VARCHAR2(20),
    name_color      VARCHAR2(20),
    capacity        NUMBER         DEFAULT 0,
    description     CLOB,
    notes           CLOB,
    status          VARCHAR2(20)   DEFAULT 'active'
        CHECK (status IN ('active', 'inactive')),
    created_at      TIMESTAMP      DEFAULT SYSTIMESTAMP NOT NULL,
    updated_at      TIMESTAMP
);

CREATE INDEX NXS.idx_nxs_venues_tenant ON NXS.nxs_venues(tenant_id);
CREATE INDEX NXS.idx_nxs_venues_status ON NXS.nxs_venues(tenant_id, status);
CREATE INDEX NXS.idx_nxs_venues_city   ON NXS.nxs_venues(city);

-- User ↔ Venue pivot
CREATE TABLE NXS.nxs_user_venues (
    user_id         NUMBER NOT NULL REFERENCES LIB.lib_users(id) ON DELETE CASCADE,
    venue_id        NUMBER NOT NULL REFERENCES NXS.nxs_venues(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, venue_id)
);

-- Grants + synonyms so CENTRAL packages access NXS.nxs_venues as nxs_venues
GRANT SELECT, INSERT, UPDATE, DELETE ON NXS.nxs_venues      TO CENTRAL;
GRANT SELECT, INSERT, UPDATE, DELETE ON NXS.nxs_user_venues TO CENTRAL;
GRANT REFERENCES ON NXS.nxs_venues TO NXS;  -- self-grant for nxs_user_venues FK

CREATE OR REPLACE SYNONYM CENTRAL.nxs_venues      FOR NXS.nxs_venues;
CREATE OR REPLACE SYNONYM CENTRAL.nxs_user_venues FOR NXS.nxs_user_venues;

COMMIT;

PROMPT Nexus: venues tables created in NXS
EXIT;
