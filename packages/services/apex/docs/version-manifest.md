# APEX stack — version manifest

Verified 2026-10-05 against the vendor artifacts.

## Download URLs

- APEX: https://download.oracle.com/otn_software/apex/apex_26.2.zip
- ORDS: https://download.oracle.com/otn_software/java/ords/ords-26.3.0.272.1811.zip
- Tomcat: https://dlcdn.apache.org/tomcat/tomcat-9/v9.0.122/bin/apache-tomcat-9.0.122.tar.gz

## Component versions

| Component                  | Version                                                  |
| -------------------------- | -------------------------------------------------------- |
| Oracle APEX                | 26.2                                                     |
| ORDS                       | 26.3.0.272.1811 (ords.war; dbtools core 26.3.0.240.1153) |
| Apache Tomcat              | 9.0.122                                                  |
| JDK (ORDS host)            | OpenJDK 21                                               |
| JDK (DB AI-skills tooling) | OpenJDK 17 (Oracle DB bundled)                           |

## Tomcat 36 lib jars

- annotations-api.jar
- bootstrap.jar
- catalina-ant.jar
- catalina-ha.jar
- catalina-ssi.jar
- catalina-storeconfig.jar
- catalina-tribes.jar
- catalina.jar
- commons-daemon.jar
- ecj-4.20.jar
- el-api.jar
- jasper-el.jar
- jasper.jar
- jaspic-api.jar
- jsp-api.jar
- servlet-api.jar
- tomcat-api.jar
- tomcat-coyote-ffm.jar
- tomcat-coyote.jar
- tomcat-dbcp.jar
- tomcat-i18n-cs.jar
- tomcat-i18n-de.jar
- tomcat-i18n-es.jar
- tomcat-i18n-fr.jar
- tomcat-i18n-ja.jar
- tomcat-i18n-ko.jar
- tomcat-i18n-pt-BR.jar
- tomcat-i18n-ru.jar
- tomcat-i18n-zh-CN.jar
- tomcat-jdbc.jar
- tomcat-jni.jar
- tomcat-juli.jar
- tomcat-util-scan.jar
- tomcat-util.jar
- tomcat-websocket.jar
- websocket-api.jar

## ORDS ords.war 221 WEB-INF/lib jars

- analysisCore-20.3.1.187.jar
- analysisJdbc-20.3.1.187.jar
- angus-activation-2.0.3.jar
- antlr4-runtime-4.13.2.jar
- aopalliance-repackaged-2.6.1.jar
- apexlang-compiler-26.2.0.239.0036.jar
- asm-commons-9.7.jar
- autoupgrade-plugin-25.1.0.099.1519.jar
- bson-5.9.0.jar
- caffeine-3.2.0.jar
- commons-codec-1.11.jar
- commons-compress-1.27.1.jar
- commons-fileupload-1.6.0.jar
- commons-io-2.19.0.jar
- commons-lang3-3.18.0.jar
- commons-logging-1.2.jar
- dbtools-apex-26.3.0.240.1153.jar
- dbtools-arbori-26.3.0.240.1153.jar
- dbtools-common-26.3.0.240.1153.jar
- dbtools-core-26.3.0.240.1153.jar
- dbtools-mcp-26.3.0.240.1153.jar
- dbtools-modeler-common-26.3.0.240.1153.jar
- dbtools-oci-26.3.0.240.1153.jar
- dbtools-rag-26.3.0.240.1153.jar
- dbtools-ucp-26.3.0.240.1153.jar
- dbtools-win32-26.3.0.240.1153.jar
- failureaccess-1.0.3.jar
- fontbox-2.0.36.jar
- georasterapi-repackaged-25.2.jar
- guava-33.4.8-jre.jar
- hk2-api-2.6.1.jar
- hk2-locator-2.6.1.jar
- hk2-utils-2.6.1.jar
- httpclient-4.5.13.jar
- httpclient5-5.6.4.jar
- httpcore-4.4.13.jar
- httpcore5-5.4.3.jar
- httpcore5-h2-5.4.3.jar
- istack-commons-runtime-4.1.2.jar
- jackson-annotations-2.21.jar
- jackson-core-2.21.5.jar
- jackson-databind-2.22.2.jar
- jackson-dataformat-yaml-2.21.5.jar
- jackson-datatype-jsr310-2.17.1.jar
- jackson-module-jaxb-annotations-2.18.0.jar
- jakarta.activation-api-2.1.3.jar
- jakarta.annotation-api-1.3.5.jar
- jakarta.inject-2.6.1.jar
- jakarta.inject-api-2.0.1.jar
- jakarta.json-api-2.1.1.jar
- jakarta.servlet-api-4.0.4.jar
- jakarta.transaction-api-1.3.3.jar
- jakarta.validation-api-2.0.2.jar
- jakarta.ws.rs-api-2.1.6.jar
- jakarta.xml.bind-api-4.0.2.jar
- javassist-3.30.2-GA.jar
- javax.activation-api-1.2.0.jar
- javax.annotation-api-1.3.2.jar
- javax.websocket-api-1.0.jar
- jaxb-core-4.0.8.jar
- jaxb-runtime-4.0.8.jar
- jersey-apache-connector-2.47.jar
- jersey-client-2.47.jar
- jersey-common-2.47.jar
- jersey-entity-filtering-2.47.jar
- jersey-hk2-2.47.jar
- jersey-media-json-jackson-2.47.jar
- jetty-alpn-client-12.0.37.jar
- jetty-alpn-server-12.0.37.jar
- jetty-client-12.0.37.jar
- jetty-ee-12.0.37.jar
- jetty-ee8-annotations-12.0.37.jar
- jetty-ee8-nested-12.0.37.jar
- jetty-ee8-plus-12.0.37.jar
- jetty-ee8-security-12.0.37.jar
- jetty-ee8-servlet-12.0.37.jar
- jetty-ee8-webapp-12.0.37.jar
- jetty-ee8-websocket-javax-client-12.0.37.jar
- jetty-ee8-websocket-javax-common-12.0.37.jar
- jetty-ee8-websocket-javax-server-12.0.37.jar
- jetty-ee8-websocket-servlet-12.0.37.jar
- jetty-http-12.0.37.jar
- jetty-http2-client-12.0.37.jar
- jetty-http2-common-12.0.37.jar
- jetty-http2-hpack-12.0.37.jar
- jetty-http2-server-12.0.37.jar
- jetty-io-12.0.37.jar
- jetty-javax-websocket-api-1.1.2.jar
- jetty-jndi-12.0.37.jar
- jetty-plus-12.0.37.jar
- jetty-rewrite-12.0.37.jar
- jetty-security-12.0.37.jar
- jetty-server-12.0.37.jar
- jetty-servlet-api-4.0.9.jar
- jetty-session-12.0.37.jar
- jetty-util-12.0.37.jar
- jetty-websocket-core-client-12.0.37.jar
- jetty-websocket-core-common-12.0.37.jar
- jetty-websocket-core-server-12.0.37.jar
- jetty-xml-12.0.37.jar
- jsr305-3.0.2.jar
- langchain4j-1.15.0.jar
- langchain4j-community-oci-genai-1.15.0-beta25.jar
- langchain4j-core-1.15.0.jar
- langchain4j-document-parser-apache-pdfbox-1.12.2-beta22.jar
- langchain4j-http-client-jdk-1.15.0.jar
- langchain4j-oracle-1.12.2-beta22.jar
- oci-java-sdk-bastion-3.86.2.jar
- oci-java-sdk-circuitbreaker-3.86.2.jar
- oci-java-sdk-common-3.86.2.jar
- oci-java-sdk-common-httpclient-3.86.2.jar
- oci-java-sdk-common-httpclient-jersey-3.86.2.jar
- oci-java-sdk-database-3.86.2.jar
- oci-java-sdk-databasetools-3.86.2.jar
- oci-java-sdk-generativeaiinference-3.74.2.jar
- oci-java-sdk-identity-3.86.2.jar
- oci-java-sdk-monitoring-3.86.2.jar
- oci-java-sdk-objectstorage-3.86.2.jar
- oci-java-sdk-objectstorage-extensions-3.86.2.jar
- oci-java-sdk-objectstorage-generated-3.86.2.jar
- oci-java-sdk-resourcesearch-3.86.2.jar
- oci-java-sdk-secrets-3.86.2.jar
- oci-java-sdk-workrequests-3.86.2.jar
- ojdbc11-23.26.2.0.0.jar
- ons-23.26.2.0.0.jar
- opennlp-tools-2.5.9.jar
- opentelemetry-api-1.63.0.jar
- opentelemetry-common-1.63.0.jar
- opentelemetry-context-1.63.0.jar
- oraclepki-23.26.2.0.0.jar
- orai18n-23.26.2.0.0.jar
- orai18n-mapping-23.3.0.0.0.jar
- orai18n-utility-23.3.0.0.0.jar
- orajsoda-260829.1.jar
- oraml-core-260829.1.jar
- oraml-jetty-260829.1.jar
- orarestsoda-260829.1.jar
- ords-adp-analytics-client-26.3.0.272.1811.jar
- ords-adp-analytics-server-26.3.0.272.1811.jar
- ords-adp-avd-client-26.3.0.272.1811.jar
- ords-adp-avd-server-26.3.0.272.1811.jar
- ords-adp-di-client-26.3.0.272.1811.jar
- ords-adp-di-server-26.3.0.272.1811.jar
- ords-adp-ins-client-26.3.0.272.1811.jar
- ords-adp-ins-server-26.3.0.272.1811.jar
- ords-adp-lineage-client-26.3.0.272.1811.jar
- ords-adp-lineage-server-26.3.0.272.1811.jar
- ords-adp-odimp-client-26.3.0.272.1811.jar
- ords-adp-odimp-server-26.3.0.272.1811.jar
- ords-apex-support-26.3.0.272.1811.jar
- ords-apexlang-server-26.3.0.272.1811.jar
- ords-auth-26.3.0.272.1811.jar
- ords-baas-console-26.3.0.272.1811.jar
- ords-baas-server-26.3.0.272.1811.jar
- ords-cache-26.3.0.272.1811.jar
- ords-cmdline-26.3.0.272.1811.jar
- ords-common-26.3.0.272.1811.jar
- ords-common-ui-26.3.0.272.1811.jar
- ords-conf-26.3.0.272.1811.jar
- ords-db-api-26.3.0.272.1811.jar
- ords-db-common-26.3.0.272.1811.jar
- ords-embed-api-26.3.0.272.1811.jar
- ords-entry-point-26.3.0.272.1811.jar
- ords-filtering-26.3.0.272.1811.jar
- ords-graphql-26.3.0.272.1811.jar
- ords-http-26.3.0.272.1811.jar
- ords-icap-26.3.0.272.1811.jar
- ords-injector-26.3.0.272.1811.jar
- ords-installer-26.3.0.272.1811.jar
- ords-instance-api-26.3.0.272.1811.jar
- ords-jdbc-pool-26.3.0.272.1811.jar
- ords-jet-resources-26.3.0.272.1811.jar
- ords-json-26.3.0.272.1811.jar
- ords-landing-page-26.3.0.272.1811.jar
- ords-mcp-26.3.0.272.1811.jar
- ords-metrics-26.3.0.272.1811.jar
- ords-oauth-26.3.0.272.1811.jar
- ords-ocs-26.3.0.272.1811.jar
- ords-plsql-gateway-26.3.0.272.1811.jar
- ords-plugin-api-26.3.0.272.1811.jar
- ords-plugin-apt-26.3.0.272.1811.jar
- ords-rag-26.3.0.272.1811.jar
- ords-rest-enabled-sql-26.3.0.272.1811.jar
- ords-rest-services-26.3.0.272.1811.jar
- ords-sdw-client-26.3.0.272.1811.jar
- ords-sdw-server-26.3.0.272.1811.jar
- ords-service-console-26.3.0.272.1811.jar
- ords-sign-in-26.3.0.272.1811.jar
- ords-soda-26.3.0.272.1811.jar
- ords-standalone-26.3.0.272.1811.jar
- ords-static-26.3.0.272.1811.jar
- ords-static-shared-libs-26.3.0.272.1811.jar
- ords-url-mapping-26.3.0.272.1811.jar
- ords-web-client-26.3.0.272.1811.jar
- ords-websocket-26.3.0.272.1811.jar
- osgi-resource-locator-1.0.3.jar
- parsson-1.1.9.jar
- pdfbox-2.0.36.jar
- resilience4j-circuitbreaker-1.7.1.jar
- resilience4j-core-1.7.1.jar
- sdoapi-25.2.jar
- sdodep3prt-25.2.jar
- sdordf-26.2.jar
- sdordf-client-26.2.jar
- sdordf-ords-26.2.jar
- sdoutl-25.2.jar
- slf4j-api-2.0.17.jar
- snakeyaml-2.3.jar
- sshd-osgi-2.15.0.jar
- swagger-annotations-2.2.26.jar
- swagger-core-2.2.26.jar
- swagger-models-2.2.26.jar
- swagger-parser-2.1.24.jar
- swagger-parser-core-2.1.24.jar
- swagger-parser-safe-url-resolver-2.1.24.jar
- swagger-parser-v3-2.1.24.jar
- ucp11-23.26.2.0.0.jar
- vavr-0.10.2.jar
- vavr-match-0.10.2.jar
- xdb-23.26.2.0.0.jar
- xmlparserv2_sans_jaxp_services-23.26.2.0.0.jar

## Custom-schema Java jars (install-custom-schema.sh, DB JVM)

Loaded via `loadjava` into the Oracle DB JVM for the LIB packages
(crypto, password policy, geoip). Bytecode must match the DB JVM:
19c = Java 8, 21c/23ai = Java 11, 26ai = Java 17+.

| Artifact                                                          | Pinned | Latest (Maven Central, 2026-10-05)                                              |
| ----------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------- |
| org.bouncycastle:bcprov/bcutil/bcpkix/bcmail/bcpg/bctls-jdk15to18 | 1.86   | 1.86                                                                            |
| org.cryptacular:cryptacular                                       | 1.3.0  | 1.3.0 (Java 8 bytecode)                                                         |
| org.passay:passay                                                 | 2.0.0  | 2.0.0                                                                           |
| com.maxmind.db:maxmind-db (26ai JVM)                              | 4.2.0  | 4.2.0 (Java 17)                                                                 |
| com.maxmind.db:maxmind-db (19c/21c/23ai JVM)                      | 2.1.0  | 2.1.0 (Java 8 — 4.x is Java 17 bytecode, would fail at invocation on JVM <= 11) |
| com.sonofab1rd:univocity-parsers                                  | 2.10.2 | 2.10.2                                                                          |
| com.blueconic:browscap-java                                       | 1.5.1  | 1.5.1                                                                           |
| org.slf4j:slf4j-api / slf4j-nop                                   | 2.0.20 | 2.0.20 (2.1.x is alpha)                                                         |
| com.password4j:password4j                                         | 1.8.4  | 1.8.4                                                                           |
