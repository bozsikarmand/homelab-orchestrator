-- Nexus: Hours tracking & Temp assignments (Theatre domain) — in NXS
-- Run as SYSDBA in PDB (FREEPDB1)

ALTER SESSION SET CONTAINER = FREEPDB1;

CREATE TABLE NXS.nxs_user_hours (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       NUMBER         NOT NULL REFERENCES LIB.lib_tenants(id),
    user_id         NUMBER         NOT NULL REFERENCES LIB.lib_users(id),
    venue_id        NUMBER         REFERENCES NXS.nxs_venues(id),
    work_date       DATE           NOT NULL,
    type            VARCHAR2(20)   DEFAULT 'hours'
        CHECK (type IN ('hours', 'shortcode')),
    shortcode       VARCHAR2(10),
    hours           NUMBER(5,2),
    note            VARCHAR2(4000),
    created_at      TIMESTAMP      DEFAULT SYSTIMESTAMP NOT NULL,
    updated_at      TIMESTAMP,
    UNIQUE (tenant_id, user_id, work_date)
);

CREATE INDEX NXS.idx_nxs_hours_user  ON NXS.nxs_user_hours(user_id, work_date);
CREATE INDEX NXS.idx_nxs_hours_venue ON NXS.nxs_user_hours(venue_id, work_date);

CREATE TABLE NXS.nxs_temp_assignments (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       NUMBER         NOT NULL REFERENCES LIB.lib_tenants(id),
    user_id         NUMBER         NOT NULL REFERENCES LIB.lib_users(id),
    from_venue_id   NUMBER         NOT NULL REFERENCES NXS.nxs_venues(id),
    to_venue_id     NUMBER         NOT NULL REFERENCES NXS.nxs_venues(id),
    start_date      DATE           NOT NULL,
    end_date        DATE           NOT NULL,
    reason          VARCHAR2(4000),
    status          VARCHAR2(20)   DEFAULT 'active'
        CHECK (status IN ('active', 'completed', 'cancelled')),
    created_at      TIMESTAMP      DEFAULT SYSTIMESTAMP NOT NULL,
    updated_at      TIMESTAMP
);

CREATE INDEX NXS.idx_nxs_tempasgn_user   ON NXS.nxs_temp_assignments(user_id);
CREATE INDEX NXS.idx_nxs_tempasgn_status ON NXS.nxs_temp_assignments(status);
CREATE INDEX NXS.idx_nxs_tempasgn_dates  ON NXS.nxs_temp_assignments(start_date, end_date);

CREATE TABLE NXS.nxs_user_attributes (
    id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       NUMBER         NOT NULL REFERENCES LIB.lib_tenants(id),
    user_id         NUMBER         NOT NULL REFERENCES LIB.lib_users(id),
    attr_key        VARCHAR2(100)  NOT NULL,
    attr_value      VARCHAR2(4000),
    UNIQUE (user_id, attr_key)
);

-- Grants + synonyms
GRANT SELECT, INSERT, UPDATE, DELETE ON NXS.nxs_user_hours       TO CENTRAL;
GRANT SELECT, INSERT, UPDATE, DELETE ON NXS.nxs_temp_assignments TO CENTRAL;
GRANT SELECT, INSERT, UPDATE, DELETE ON NXS.nxs_user_attributes  TO CENTRAL;

CREATE OR REPLACE SYNONYM CENTRAL.nxs_user_hours       FOR NXS.nxs_user_hours;
CREATE OR REPLACE SYNONYM CENTRAL.nxs_temp_assignments FOR NXS.nxs_temp_assignments;
CREATE OR REPLACE SYNONYM CENTRAL.nxs_user_attributes  FOR NXS.nxs_user_attributes;

COMMIT;

PROMPT Nexus: hours & temp assignments & user attributes created in NXS
EXIT;
