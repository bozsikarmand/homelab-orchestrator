SET DEFINE OFF
WHENEVER SQLERROR EXIT SQL.SQLCODE

-- Switch to the PDB where APEX is installed
ALTER SESSION SET CONTAINER = ${ORACLE_PDB};

-- Update APEX instance SMTP parameters.
-- Note: apex_instance_admin.set_parameter encrypts sensitive values
-- (e.g. SMTP_PASSWORD) before storing them in wwv_flow_platform_prefs.
-- Direct UPDATE of the table bypasses this encryption and causes
-- ORA-06502 (hex to raw conversion error) when APEX tries to read
-- the value back. Always use the API.
BEGIN
    apex_instance_admin.set_parameter('SMTP_HOST_ADDRESS', '${SMTP_HOST}');
    apex_instance_admin.set_parameter('SMTP_HOST_PORT', '${SMTP_PORT}');
    apex_instance_admin.set_parameter('SMTP_USERNAME', '${SMTP_USER}');
    apex_instance_admin.set_parameter('SMTP_PASSWORD', '${SMTP_PASS}');
    apex_instance_admin.set_parameter('SMTP_TLS_MODE', 'STARTTLS');
    apex_instance_admin.set_parameter('SMTP_FROM', '${SMTP_FROM}');
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('APEX SMTP configured successfully');
END;
/
EXIT;
