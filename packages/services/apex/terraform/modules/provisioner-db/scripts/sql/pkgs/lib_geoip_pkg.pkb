create or replace package body lib_geoip_pkg
as
  /**
   * GeoIP Package Body — IPv4 lookup against LIB.lib_geoip_blocks_v4 +
   * LIB.lib_geoip_locations (via CENTRAL synonyms). Populated by
   * nexus/scripts/refresh-geoip-data.sh from MaxMind GeoLite2-City-CSV.
   */

  function ip_to_number(
    p_ip_address in varchar2
  ) return number
  is
  begin
    if p_ip_address is null then return null; end if;
    return to_number(regexp_substr(p_ip_address, '\d+', 1, 1)) * 16777216
         + to_number(regexp_substr(p_ip_address, '\d+', 1, 2)) *    65536
         + to_number(regexp_substr(p_ip_address, '\d+', 1, 3)) *      256
         + to_number(regexp_substr(p_ip_address, '\d+', 1, 4));
  exception
    when others then
      return null;
  end ip_to_number;

  function get_location(
    p_ip_address in varchar2
  ) return varchar2
  is
    l_ip number := ip_to_number(p_ip_address);
    l_json varchar2(4000);
  begin
    if l_ip is null then
      return null;
    end if;

    select json_object(
             'ip_address'         value p_ip_address,
             'country'            value l.country_name,
             'country_iso'        value l.country_iso_code,
             'continent'          value l.continent_name,
             'continent_code'     value l.continent_code,
             'subdivision'        value l.subdivision_1_name,
             'subdivision_iso'    value l.subdivision_1_iso_code,
             'city'               value l.city_name,
             'postal_code'        value b.postal_code,
             'latitude'           value b.latitude,
             'longitude'          value b.longitude,
             'accuracy'           value b.accuracy_radius,
             'time_zone'          value l.time_zone,
             'is_eu'              value l.is_in_european_union,
             'is_anonymous_proxy' value b.is_anonymous_proxy
             absent on null
           )
      into l_json
      from lib_geoip_blocks_v4 b
      left join lib_geoip_locations l on l.geoname_id = b.geoname_id
     where l_ip between b.start_ip and b.end_ip
     fetch first 1 rows only;

    return l_json;
  exception
    when no_data_found then
      return null;
    when others then
      apex_debug.error('==> lib_geoip_pkg.get_location: %s', sqlerrm);
      return null;
  end get_location;

  function get_country(
    p_ip_address in varchar2
  ) return varchar2
  is
    l_ip number := ip_to_number(p_ip_address);
    l_country lib_geoip_locations.country_name%type;
  begin
    if l_ip is null then return null; end if;

    select l.country_name
      into l_country
      from lib_geoip_blocks_v4 b
      left join lib_geoip_locations l on l.geoname_id = b.geoname_id
     where l_ip between b.start_ip and b.end_ip
     fetch first 1 rows only;

    return l_country;
  exception
    when no_data_found then return null;
  end get_country;

  function get_city(
    p_ip_address in varchar2
  ) return varchar2
  is
    l_ip number := ip_to_number(p_ip_address);
    l_city lib_geoip_locations.city_name%type;
  begin
    if l_ip is null then return null; end if;

    select l.city_name
      into l_city
      from lib_geoip_blocks_v4 b
      left join lib_geoip_locations l on l.geoname_id = b.geoname_id
     where l_ip between b.start_ip and b.end_ip
     fetch first 1 rows only;

    return l_city;
  exception
    when no_data_found then return null;
  end get_city;

  procedure get_coordinates(
    p_ip_address in varchar2
    , p_latitude out number
    , p_longitude out number
  )
  is
    l_ip number := ip_to_number(p_ip_address);
  begin
    p_latitude := null;
    p_longitude := null;
    if l_ip is null then return; end if;

    select b.latitude, b.longitude
      into p_latitude, p_longitude
      from lib_geoip_blocks_v4 b
     where l_ip between b.start_ip and b.end_ip
     fetch first 1 rows only;
  exception
    when no_data_found then null;
  end get_coordinates;

end lib_geoip_pkg;
/
