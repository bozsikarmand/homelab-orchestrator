/**
 * GeoIP Package for Location Services
 * Provides IP address geolocation functions
 *
 * References:
 * - Integrates with external GeoIP services or databases
 * - Returns location data including country, city, coordinates
 *
 * @author System
 * @created 2025
 */
create or replace package lib_geoip_pkg
as

  /**
   * Gets location information from IP address
   * Returns location details including country, city, coordinates
   *
   * @example
   * declare
   *   l_location lib_geoip_pkg.t_location;
   * begin
   *   l_location := lib_geoip_pkg.get_location(p_ip_address => '8.8.8.8');
   *   dbms_output.put_line('Country: ' || l_location.country);
   * end;
   *
   * @param p_ip_address varchar2 IP address to lookup
   * @return t_location Location information record
   */
  function get_location(
    p_ip_address in varchar2
  ) return varchar2;

  /**
   * Gets country code from IP address
   *
   * @example
   * declare
   *   l_country varchar2(100);
   * begin
   *   l_country := lib_geoip_pkg.get_country(p_ip_address => '8.8.8.8');
   * end;
   *
   * @param p_ip_address varchar2 IP address to lookup
   * @return varchar2 Country name
   */
  function get_country(
    p_ip_address in varchar2
  ) return varchar2;

  /**
   * Gets city from IP address
   *
   * @example
   * declare
   *   l_city varchar2(100);
   * begin
   *   l_city := lib_geoip_pkg.get_city(p_ip_address => '8.8.8.8');
   * end;
   *
   * @param p_ip_address varchar2 IP address to lookup
   * @return varchar2 City name
   */
  function get_city(
    p_ip_address in varchar2
  ) return varchar2;

  /**
   * Gets coordinates from IP address
   *
   * @example
   * declare
   *   l_latitude number;
   *   l_longitude number;
   * begin
   *   lib_geoip_pkg.get_coordinates(
   *     p_ip_address => '8.8.8.8'
   *     , p_latitude => l_latitude
   *     , p_longitude => l_longitude
   *   );
   * end;
   *
   * @param p_ip_address varchar2 IP address to lookup
   * @param p_latitude out number Latitude coordinate
   * @param p_longitude out number Longitude coordinate
   */
  procedure get_coordinates(
    p_ip_address in varchar2
    , p_latitude out number
    , p_longitude out number
  );

end lib_geoip_pkg;
/
