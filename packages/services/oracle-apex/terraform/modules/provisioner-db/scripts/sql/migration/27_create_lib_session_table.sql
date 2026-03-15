-- Migration script: Create lib_session table
-- Description: Stores detailed session information with geolocation and device data
-- Created: 2025-10-23
-- Schema: LIB

PROMPT ======================================
PROMPT Creating lib_session table in LIB schema
PROMPT ======================================

-- Create the lib_session table in LIB schema
CREATE TABLE LIB.lib_session (
    id NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ip_address VARCHAR2(45),
    user_agent VARCHAR2(4000),
    browser_name VARCHAR2(100),
    browser_version VARCHAR2(50),
    engine_name VARCHAR2(100),
    os_name VARCHAR2(100),
    os_version VARCHAR2(50),
    os_version_name VARCHAR2(100),
    platform_type VARCHAR2(50),
    start_time TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    end_time TIMESTAMP,
    last_activity_time TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    country VARCHAR2(100),
    city VARCHAR2(200),
    latitude NUMBER,
    longitude NUMBER,
    accuracy NUMBER,
    is_active BOOLEAN DEFAULT TRUE NOT NULL,
    CONSTRAINT ck_lib_session_coordinates CHECK (
        (latitude IS NULL AND longitude IS NULL) OR
        (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
    )
);

-- Add comments
COMMENT ON TABLE LIB.lib_session IS 'Stores detailed session information with device and location data';
COMMENT ON COLUMN LIB.lib_session.id IS 'Primary key / Session ID';
COMMENT ON COLUMN LIB.lib_session.ip_address IS 'Client IP address (IPv4 or IPv6)';
COMMENT ON COLUMN LIB.lib_session.user_agent IS 'Full user agent string';
COMMENT ON COLUMN LIB.lib_session.browser_name IS 'Parsed browser name';
COMMENT ON COLUMN LIB.lib_session.browser_version IS 'Parsed browser version';
COMMENT ON COLUMN LIB.lib_session.engine_name IS 'Browser engine name';
COMMENT ON COLUMN LIB.lib_session.os_name IS 'Operating system name';
COMMENT ON COLUMN LIB.lib_session.os_version IS 'Operating system version';
COMMENT ON COLUMN LIB.lib_session.os_version_name IS 'Operating system version name';
COMMENT ON COLUMN LIB.lib_session.platform_type IS 'Device platform type (desktop, mobile, tablet)';
COMMENT ON COLUMN LIB.lib_session.start_time IS 'Session start timestamp';
COMMENT ON COLUMN LIB.lib_session.end_time IS 'Session end timestamp (NULL if active)';
COMMENT ON COLUMN LIB.lib_session.last_activity_time IS 'Last activity timestamp';
COMMENT ON COLUMN LIB.lib_session.country IS 'GeoIP country';
COMMENT ON COLUMN LIB.lib_session.city IS 'GeoIP city';
COMMENT ON COLUMN LIB.lib_session.latitude IS 'GeoIP latitude';
COMMENT ON COLUMN LIB.lib_session.longitude IS 'GeoIP longitude';
COMMENT ON COLUMN LIB.lib_session.accuracy IS 'GeoIP accuracy radius in km';
COMMENT ON COLUMN LIB.lib_session.is_active IS 'Whether session is currently active';

-- Create indexes for performance
CREATE INDEX LIB.idx_lib_session_active ON LIB.lib_session(is_active, last_activity_time);
CREATE INDEX LIB.idx_lib_session_start_time ON LIB.lib_session(start_time);
CREATE INDEX LIB.idx_lib_session_ip ON LIB.lib_session(ip_address);

PROMPT ✓ lib_session table created successfully
PROMPT ======================================
