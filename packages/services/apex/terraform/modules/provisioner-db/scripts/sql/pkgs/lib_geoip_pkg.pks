/**
 * GeoIP Package for Location Services
 * Provides IP address geolocation functions
 *
 * Backed by LIB.lib_geoip_blocks_v4 + LIB.lib_geoip_blocks_v6 +
 * LIB.lib_geoip_locations (CENTRAL synonyms), reloaded by
 * nexus/scripts/refresh-geoip-data.sh from MaxMind GeoLite2-City-CSV.
 * Pure local lookup — no external HTTP.
 *
 * Dispatch: an address containing ':' is treated as IPv6, otherwise
 * as IPv4. IPv6 addresses are compared as lowercase 32-char zero-padded
 * hex strings (lexicographic = numeric order for same-length hex).
 *
 * @author System
 * @created 2025, geo-table lookup 2026-04-24, IPv6 2026-04-24
 */
create or replace package lib_geoip_pkg
as

  /**
   * Converts a dotted-quad IPv4 string (e.g. "192.168.1.10") to the
   * numeric form stored in LIB.lib_geoip_blocks_v4.start_ip / end_ip.
   * Returns NULL on malformed input or for IPv6 addresses.
   */
  function ip_to_number(
    p_ip_address in varchar2
  ) return number;

  /**
   * Converts an IPv6 string (including "::"-compressed forms) into the
   * zero-padded lowercase 32-char hex representation stored in
   * LIB.lib_geoip_blocks_v6.start_ip / end_ip. Returns NULL for IPv4 or
   * malformed input.
   */
  function ipv6_to_hex(
    p_ip_address in varchar2
  ) return varchar2;

  /**
   * Looks up the full location for an IPv4 or IPv6 address and returns
   * a JSON object with every GeoLite2-City field we track:
   *   ip_address, country, country_iso, continent, continent_code,
   *   subdivision, subdivision_iso, city, postal_code, latitude,
   *   longitude, accuracy, time_zone, is_eu, is_anonymous_proxy.
   * Returns NULL for unknown / malformed IPs.
   */
  function get_location(
    p_ip_address in varchar2
  ) return varchar2;

  /**
   * Country name for the given IP (v4 or v6). NULL if not found.
   */
  function get_country(
    p_ip_address in varchar2
  ) return varchar2;

  /**
   * City name for the given IP (v4 or v6). NULL if not found.
   */
  function get_city(
    p_ip_address in varchar2
  ) return varchar2;

  /**
   * Latitude / longitude for the given IP (v4 or v6). Both OUT params
   * are NULL when the IP cannot be resolved.
   */
  procedure get_coordinates(
    p_ip_address in varchar2
    , p_latitude out number
    , p_longitude out number
  );

end lib_geoip_pkg;
/
