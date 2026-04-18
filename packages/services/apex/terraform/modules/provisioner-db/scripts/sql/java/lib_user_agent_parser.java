import java.io.InputStream;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicReference;

import com.blueconic.browscap.BrowsCapField;
import com.blueconic.browscap.Capabilities;
import com.blueconic.browscap.ParseException;
import com.blueconic.browscap.UserAgentParser;
import com.blueconic.browscap.UserAgentService;

/**
 * Parser implementation backed by browscap-java (https://github.com/blueconic/browscap-java)
 * Output format kept identical to prior YAUAA version for compatibility:
 *   AgentName|AgentVersion|OperatingSystemName|OperatingSystemVersion|DeviceClass
 * Mappings (Browscap -> Output field names):
 *   browser -> AgentName
 *   browserVersion (full if available, else major version) -> AgentVersion
 *   platform -> OperatingSystemName
 *   platformVersion -> OperatingSystemVersion
 *   deviceType -> DeviceClass
 * Unknown/empty values normalized to "UNKNOWN".
 *
 * The library bundles a browscap dataset. If a newer browscap-latest.zip was downloaded
 * (placed alongside the JARs and loaded as a resource) it can be picked up by placing
 * that zip on the classpath before this class. For now we fall back to the bundled data.
 */
public class lib_user_agent_parser {

    // Lazy holder for the singleton parser to avoid heavy initialization at class load.
    private static final AtomicReference<UserAgentParser> PARSER_REF = new AtomicReference<>();

    private static UserAgentParser getParser() {
        UserAgentParser existing = PARSER_REF.get();
        if (existing != null) {
            return existing;
        }
        synchronized (PARSER_REF) {
            existing = PARSER_REF.get();
            if (existing != null) return existing;
            try {
                UserAgentParser parser;
                java.io.File browscapZip = new java.io.File("resources/browscap-latest.zip");
                if (browscapZip.exists() && browscapZip.isFile()) {
                    parser = new UserAgentService(browscapZip.getAbsolutePath()).loadParser(
                            Arrays.asList(
                                    BrowsCapField.BROWSER,
                                    BrowsCapField.BROWSER_VERSION,
                                    BrowsCapField.BROWSER_MAJOR_VERSION,
                                    BrowsCapField.PLATFORM,
                                    BrowsCapField.PLATFORM_VERSION,
                                    BrowsCapField.DEVICE_TYPE
                            )
                    );
                } else {
                    parser = new UserAgentService().loadParser(
                            Arrays.asList(
                                    BrowsCapField.BROWSER,
                                    BrowsCapField.BROWSER_VERSION,
                                    BrowsCapField.BROWSER_MAJOR_VERSION,
                                    BrowsCapField.PLATFORM,
                                    BrowsCapField.PLATFORM_VERSION,
                                    BrowsCapField.DEVICE_TYPE
                            )
                    );
                }
                PARSER_REF.set(parser);
                return parser;
            } catch (Exception e) {
                // Parser failed to initialize; leave null so parse() returns UNKNOWN.
                return null;
            }
        }
    }

    /**
     * Returns pipe separated string: AgentName|AgentVersion|OperatingSystemName|OperatingSystemVersion|DeviceClass
     */
    public static String parse(String userAgent) {
        if (userAgent == null || userAgent.isEmpty()) {
            return "USER_AGENT_IS_UNKNOWN";
        }
        UserAgentParser parser = getParser();
        if (parser == null) {
            return "USER_AGENT_IS_UNKNOWN";
        }
        try {
            Capabilities cap = parser.parse(userAgent);
            // Browscap provides full browserVersion; if absent we fallback to major version.
            String browser = norm(cap.getBrowser());
            String version = cap.getValue(BrowsCapField.BROWSER_VERSION);
            if (version == null || version.isEmpty() || "Unknown".equalsIgnoreCase(version)) {
                version = cap.getBrowserMajorVersion();
            }
            String browserVersion = norm(version);
            String platform = norm(cap.getPlatform());
            String platformVersion = norm(cap.getPlatformVersion());
            String deviceType = norm(cap.getDeviceType());
            return browser + '|' + browserVersion + '|' + platform + '|' + platformVersion + '|' + deviceType;
        } catch (RuntimeException e) { // includes ParseException wrapped
            return "USER_AGENT_IS_UNKNOWN";
        }
    }

    private static String norm(String v) {
        return (v == null || v.isEmpty() || "Unknown".equalsIgnoreCase(v)) ? "UNKNOWN" : v;
    }
}