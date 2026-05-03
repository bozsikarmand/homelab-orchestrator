SET DEFINE OFF
WHENEVER SQLERROR EXIT SQL.SQLCODE

-- Update APEX instance SMTP parameters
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
