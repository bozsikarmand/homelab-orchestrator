import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;

import nl.basjes.parse.useragent.UserAgent;
import nl.basjes.parse.useragent.UserAgentAnalyzer;

/**
 * User-Agent + Sec-CH-UA-* Client Hints parser, backed by YAUAA 8.x.
 *
 * Output format (pipe-separated, kept stable for PL/SQL callers):
 *   AgentName|AgentVersion|OperatingSystemName|OperatingSystemVersion|DeviceClass|AgentClass
 *
 * The trailing AgentClass is new vs. the previous browscap-backed parser —
 * lets callers tell a Browser/Robot/Mobile App/etc. apart for audit logging.
 * Existing callers that split on "|" and only read the first 5 fields keep
 * working unchanged.
 *
 * Two entry points:
 *  - parse(String userAgent)                      — UA-string only (legacy path)
 *  - parseWithHints(String userAgent,             — UA + Sec-CH-UA-* headers
 *      String secChUa, String secChUaPlatform,
 *      String secChUaPlatformVersion, String secChUaMobile,
 *      String secChUaFullVersionList, String secChUaModel)
 *
 * Empty / null Client Hint params are simply omitted (passing them in still
 * yields an answer for legacy browsers that don't send CH).
 *
 * Why YAUAA over browscap-java:
 *  - Native Sec-CH-UA-* support (Chrome's reduced UA needs CH for accuracy)
 *  - Bot/crawler detection via AgentClass
 *  - Actively maintained vs. browscap dataset rot
 */
public class lib_user_agent_parser {

    private static final AtomicReference<UserAgentAnalyzer> ANALYZER = new AtomicReference<>();
    private static final String UNKNOWN = "UNKNOWN";

    private static UserAgentAnalyzer analyzer() {
        UserAgentAnalyzer existing = ANALYZER.get();
        if (existing != null) return existing;
        synchronized (ANALYZER) {
            existing = ANALYZER.get();
            if (existing != null) return existing;
            try {
                UserAgentAnalyzer a = UserAgentAnalyzer.newBuilder()
                    .withCache(2000)              // memoize parsed UA strings
                    .hideMatcherLoadStats()       // quiet startup output
                    .withFields(
                        UserAgent.AGENT_NAME,
                        UserAgent.AGENT_VERSION,
                        UserAgent.OPERATING_SYSTEM_NAME,
                        UserAgent.OPERATING_SYSTEM_VERSION,
                        UserAgent.DEVICE_CLASS,
                        UserAgent.AGENT_CLASS)
                    .build();
                ANALYZER.set(a);
                return a;
            } catch (Throwable t) {
                // Rule engine failed to load — leave analyzer null so parse()
                // returns UNKNOWN sentinel rather than throwing into PL/SQL.
                return null;
            }
        }
    }

    /** Pure UA-string parse — backward-compat with the previous browscap version. */
    public static String parse(String userAgent) {
        return parseWithHints(userAgent, null, null, null, null, null, null);
    }

    /**
     * Parse UA + Client Hints. Pass null for any CH header you don't have.
     * @param userAgent              raw User-Agent header
     * @param secChUa                Sec-CH-UA       (e.g. '"Chromium";v="124", "Google Chrome";v="124"')
     * @param secChUaPlatform        Sec-CH-UA-Platform        (e.g. '"Windows"')
     * @param secChUaPlatformVersion Sec-CH-UA-Platform-Version (e.g. '"10.0.0"')
     * @param secChUaMobile          Sec-CH-UA-Mobile          (e.g. '?0' or '?1')
     * @param secChUaFullVersionList Sec-CH-UA-Full-Version-List
     * @param secChUaModel           Sec-CH-UA-Model
     */
    public static String parseWithHints(
            String userAgent,
            String secChUa,
            String secChUaPlatform,
            String secChUaPlatformVersion,
            String secChUaMobile,
            String secChUaFullVersionList,
            String secChUaModel) {

        if ((userAgent == null || userAgent.isEmpty())
                && (secChUa == null || secChUa.isEmpty())) {
            return "USER_AGENT_IS_UNKNOWN";
        }

        UserAgentAnalyzer aa = analyzer();
        if (aa == null) {
            return "USER_AGENT_IS_UNKNOWN";
        }

        Map<String, String> headers = new HashMap<>();
        if (userAgent != null && !userAgent.isEmpty()) {
            headers.put("User-Agent", userAgent);
        }
        addIfPresent(headers, "Sec-CH-UA",                  secChUa);
        addIfPresent(headers, "Sec-CH-UA-Platform",         secChUaPlatform);
        addIfPresent(headers, "Sec-CH-UA-Platform-Version", secChUaPlatformVersion);
        addIfPresent(headers, "Sec-CH-UA-Mobile",           secChUaMobile);
        addIfPresent(headers, "Sec-CH-UA-Full-Version-List",secChUaFullVersionList);
        addIfPresent(headers, "Sec-CH-UA-Model",            secChUaModel);

        try {
            UserAgent ua = aa.parse(headers);
            return norm(ua.getValue(UserAgent.AGENT_NAME))
                + '|' + norm(ua.getValue(UserAgent.AGENT_VERSION))
                + '|' + norm(ua.getValue(UserAgent.OPERATING_SYSTEM_NAME))
                + '|' + norm(ua.getValue(UserAgent.OPERATING_SYSTEM_VERSION))
                + '|' + norm(ua.getValue(UserAgent.DEVICE_CLASS))
                + '|' + norm(ua.getValue(UserAgent.AGENT_CLASS));
        } catch (RuntimeException e) {
            return "USER_AGENT_IS_UNKNOWN";
        }
    }

    private static void addIfPresent(Map<String, String> m, String key, String value) {
        if (value != null && !value.isEmpty()) m.put(key, value);
    }

    private static String norm(String v) {
        return (v == null || v.isEmpty()
                || "Unknown".equalsIgnoreCase(v)
                || "??".equals(v)) ? UNKNOWN : v;
    }
}
