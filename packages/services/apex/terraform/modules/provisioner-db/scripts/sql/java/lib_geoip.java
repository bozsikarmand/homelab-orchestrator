import com.maxmind.db.DatabaseRecord;
import com.maxmind.db.MaxMindDbConstructor;
import com.maxmind.db.MaxMindDbParameter;
import com.maxmind.db.Reader;

import java.io.File;
import java.net.InetAddress;
import java.nio.file.Path;

public class lib_geoip {
    public static String getLocationIdentifiers(String IP) {
        try {
            Path path = Path.of("resources/city.mmdb");
            File database = new File(path.toAbsolutePath().toString());

            try (Reader reader = new Reader(database)) {
                InetAddress ipAddress = InetAddress.getByName(IP);
                // maxmind-db 4.x: Reader.get() returns DatabaseRecord<T>, not T.
                // Use the record() accessor (Java records) to get the data value.
                DatabaseRecord<GeoLookupResult> rec = reader.get(ipAddress, GeoLookupResult.class);
                GeoLookupResult result = rec != null ? rec.data() : null;
                if (result == null) {
                    return "UNKNOWN_COUNTRY:UNKNOWN_CITY:UNKNOWN_LATITUDE:UNKNOWN_LONGITUDE:UNKNOWN_ACCURACY_RADIUS";
                }

                String country = result.getCountry() != null ? result.getCountry().getName() : "UNKNOWN_COUNTRY";
                String city = result.getCity() != null ? result.getCity().getName() : "UNKNOWN_CITY";
                String latitude = result.getLocation() != null && result.getLocation().getLatitude() != null ?
                        result.getLocation().getLatitude().toString() : "UNKNOWN_LATITUDE";
                String longitude = result.getLocation() != null && result.getLocation().getLongitude() != null ?
                        result.getLocation().getLongitude().toString() : "UNKNOWN_LONGITUDE";
                String accuracyRadius = result.getLocation() != null && result.getLocation().getAccuracyRadius() != null ?
                        result.getLocation().getAccuracyRadius().toString() : "UNKNOWN_ACCURACY_RADIUS";

                return country.concat(":").concat(city).concat(":").concat(latitude).concat(":").concat(longitude).concat(":").concat(accuracyRadius);
            }
        } catch (Exception e) {
            String country = "UNKNOWN_COUNTRY";
            String city = "UNKNOWN_CITY";
            String latitude = "UNKNOWN_LATITUDE";
            String longitude = "UNKNOWN_LONGITUDE";
            String accuracyRadius = "UNKNOWN_ACCURACY_RADIUS";

            return country.concat(":").concat(city).concat(":").concat(latitude).concat(":").concat(longitude).concat(":").concat(accuracyRadius);
        }
    }

    // Data classes for MaxMind DB mapping
    public static class GeoLookupResult {
        private final Country country;
        private final City city;
        private final Location location;

        @MaxMindDbConstructor
        public GeoLookupResult(
                @MaxMindDbParameter(name="country") Country country,
                @MaxMindDbParameter(name="city") City city,
                @MaxMindDbParameter(name="location") Location location
        ) {
            this.country = country;
            this.city = city;
            this.location = location;
        }

        public Country getCountry() {
            return this.country;
        }

        public City getCity() {
            return this.city;
        }

        public Location getLocation() {
            return this.location;
        }
    }

    public static class Country {
        private final String name;

        @MaxMindDbConstructor
        public Country(
                @MaxMindDbParameter(name="names") java.util.Map<String, String> names
        ) {
            this.name = names != null ? names.get("en") : null;
        }

        public String getName() {
            return this.name;
        }
    }

    public static class City {
        private final String name;

        @MaxMindDbConstructor
        public City(
                @MaxMindDbParameter(name="names") java.util.Map<String, String> names
        ) {
            this.name = names != null ? names.get("en") : null;
        }

        public String getName() {
            return this.name;
        }
    }

    public static class Location {
        private final Double latitude;
        private final Double longitude;
        private final Integer accuracyRadius;

        @MaxMindDbConstructor
        public Location(
                @MaxMindDbParameter(name="latitude") Double latitude,
                @MaxMindDbParameter(name="longitude") Double longitude,
                @MaxMindDbParameter(name="accuracy_radius") Integer accuracyRadius
        ) {
            this.latitude = latitude;
            this.longitude = longitude;
            this.accuracyRadius = accuracyRadius;
        }

        public Double getLatitude() {
            return this.latitude;
        }

        public Double getLongitude() {
            return this.longitude;
        }

        public Integer getAccuracyRadius() {
            return this.accuracyRadius;
        }
    }
}