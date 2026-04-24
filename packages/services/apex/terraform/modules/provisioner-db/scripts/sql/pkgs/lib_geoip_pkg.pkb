create or replace package body lib_geoip_pkg
as
  /**
   * GeoIP Package Body — dispatches IPv4 or IPv6 lookups against the
   * LIB.lib_geoip_blocks_v4 / lib_geoip_blocks_v6 tables joined to
   * lib_geoip_locations. Populated out-of-band by
   * nexus/scripts/refresh-geoip-data.sh.
   */

  function is_ipv6(p_ip in varchar2) return boolean is
  begin
    return p_ip is not null and instr(p_ip, ':') > 0;
  end;

  function ip_to_number(
    p_ip_address in varchar2
  ) return number
  is
  begin
    if p_ip_address is null or is_ipv6(p_ip_address) then return null; end if;
    return to_number(regexp_substr(p_ip_address, '\d+', 1, 1)) * 16777216
         + to_number(regexp_substr(p_ip_address, '\d+', 1, 2)) *    65536
         + to_number(regexp_substr(p_ip_address, '\d+', 1, 3)) *      256
         + to_number(regexp_substr(p_ip_address, '\d+', 1, 4));
  exception
    when others then
      return null;
  end ip_to_number;

  function ipv6_to_hex(
    p_ip_address in varchar2
  ) return varchar2
  is
    l_ip         varchar2(50);
    l_dc         number;
    l_before     varchar2(50);
    l_after      varchar2(50);
    l_before_n   number := 0;
    l_after_n    number := 0;
    l_missing    number;
    l_expanded   varchar2(60);
    l_hex        varchar2(32) := '';
    i            number;
  begin
    if p_ip_address is null or not is_ipv6(p_ip_address) then
      return null;
    end if;

    l_ip := lower(p_ip_address);
    l_dc := instr(l_ip, '::');

    if l_dc > 0 then
      -- Compressed form: split on '::' and rebuild with explicit zeros
      if l_dc > 1 then
        l_before   := substr(l_ip, 1, l_dc - 1);
        l_before_n := regexp_count(l_before, ':') + 1;
      end if;
      if l_dc + 2 <= length(l_ip) then
        l_after   := substr(l_ip, l_dc + 2);
        l_after_n := regexp_count(l_after, ':') + 1;
      end if;
      l_missing := 8 - l_before_n - l_after_n;
      l_expanded := l_before;
      for i in 1 .. l_missing loop
        l_expanded := case when l_expanded is null then '0'
                           else l_expanded || ':0' end;
      end loop;
      if l_after is not null then
        l_expanded := l_expanded || ':' || l_after;
      end if;
    else
      l_expanded := l_ip;
    end if;

    -- Build 32-char hex by padding each of the 8 groups to 4 nibbles
    for i in 1 .. 8 loop
      l_hex := l_hex
             || lpad(nvl(regexp_substr(l_expanded, '[^:]+', 1, i), '0'), 4, '0');
    end loop;

    -- Sanity: must be exactly 32 hex chars [0-9a-f]
    if length(l_hex) != 32 or not regexp_like(l_hex, '^[0-9a-f]{32}$') then
      return null;
    end if;

    return l_hex;
  exception
    when others then
      return null;
  end ipv6_to_hex;

  function get_location(
    p_ip_address in varchar2
  ) return varchar2
  is
    l_ip_num number;
    l_ip_hex varchar2(32);
    l_json   varchar2(4000);
  begin
    if is_ipv6(p_ip_address) then
      l_ip_hex := ipv6_to_hex(p_ip_address);
      if l_ip_hex is null then return null; end if;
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
        from lib_geoip_blocks_v6 b
        left join lib_geoip_locations l on l.geoname_id = b.geoname_id
       where l_ip_hex between b.start_ip and b.end_ip
       fetch first 1 rows only;
    else
      l_ip_num := ip_to_number(p_ip_address);
      if l_ip_num is null then return null; end if;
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
       where l_ip_num between b.start_ip and b.end_ip
       fetch first 1 rows only;
    end if;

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
    l_country lib_geoip_locations.country_name%type;
    l_ip_hex  varchar2(32);
    l_ip_num  number;
  begin
    if is_ipv6(p_ip_address) then
      l_ip_hex := ipv6_to_hex(p_ip_address);
      if l_ip_hex is null then return null; end if;
      select l.country_name into l_country
        from lib_geoip_blocks_v6 b
        left join lib_geoip_locations l on l.geoname_id = b.geoname_id
       where l_ip_hex between b.start_ip and b.end_ip
       fetch first 1 rows only;
    else
      l_ip_num := ip_to_number(p_ip_address);
      if l_ip_num is null then return null; end if;
      select l.country_name into l_country
        from lib_geoip_blocks_v4 b
        left join lib_geoip_locations l on l.geoname_id = b.geoname_id
       where l_ip_num between b.start_ip and b.end_ip
       fetch first 1 rows only;
    end if;
    return l_country;
  exception
    when no_data_found then return null;
  end get_country;

  function get_city(
    p_ip_address in varchar2
  ) return varchar2
  is
    l_city    lib_geoip_locations.city_name%type;
    l_ip_hex  varchar2(32);
    l_ip_num  number;
  begin
    if is_ipv6(p_ip_address) then
      l_ip_hex := ipv6_to_hex(p_ip_address);
      if l_ip_hex is null then return null; end if;
      select l.city_name into l_city
        from lib_geoip_blocks_v6 b
        left join lib_geoip_locations l on l.geoname_id = b.geoname_id
       where l_ip_hex between b.start_ip and b.end_ip
       fetch first 1 rows only;
    else
      l_ip_num := ip_to_number(p_ip_address);
      if l_ip_num is null then return null; end if;
      select l.city_name into l_city
        from lib_geoip_blocks_v4 b
        left join lib_geoip_locations l on l.geoname_id = b.geoname_id
       where l_ip_num between b.start_ip and b.end_ip
       fetch first 1 rows only;
    end if;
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
    l_ip_hex  varchar2(32);
    l_ip_num  number;
  begin
    p_latitude := null;
    p_longitude := null;
    if is_ipv6(p_ip_address) then
      l_ip_hex := ipv6_to_hex(p_ip_address);
      if l_ip_hex is null then return; end if;
      select b.latitude, b.longitude into p_latitude, p_longitude
        from lib_geoip_blocks_v6 b
       where l_ip_hex between b.start_ip and b.end_ip
       fetch first 1 rows only;
    else
      l_ip_num := ip_to_number(p_ip_address);
      if l_ip_num is null then return; end if;
      select b.latitude, b.longitude into p_latitude, p_longitude
        from lib_geoip_blocks_v4 b
       where l_ip_num between b.start_ip and b.end_ip
       fetch first 1 rows only;
    end if;
  exception
    when no_data_found then null;
  end get_coordinates;

end lib_geoip_pkg;
/
