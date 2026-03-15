import com.password4j.Argon2Function;
import com.password4j.Password;
import com.password4j.types.Argon2;

public class lib_crypto {
    /**
     * Gets the Argon2 function instance
     */
    private static Argon2Function getFunction() {
        int memory = 65536;
        int iterations = 2;
        int parallelism = 1;
        int outputLength = 256;
        Argon2 type = Argon2.ID;
        int version = 19;

        return Argon2Function.getInstance(
            memory,
            iterations,
            parallelism,
            outputLength,
            type,
            version
        );
    }

    /**
     * Hashes a password using Argon2id algorithm
     *
     * @param password Plain text password to hash
     * @return Hashed password string
     */
    public static String hash(String password) {
        return Password.hash(password).addRandomSalt().addPepper().with(getFunction()).getResult();
    }

    /**
     * Verifies a password against a hash
     * Matches the exact behavior of the working c2.java implementation
     *
     * @param password Plain text password to verify
     * @param hashedPassword Previously hashed password to compare against
     * @return true if password matches, false otherwise
     */
    public static boolean verify(String password, String hashedPassword) {
        try {
            return Password.check(password, hashedPassword).with(getFunction());
        } catch (Exception e) {
            return false;
        }
    }
}
