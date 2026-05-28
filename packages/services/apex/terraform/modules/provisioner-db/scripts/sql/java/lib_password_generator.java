import org.passay.data.CharacterData;
import org.passay.data.EnglishCharacterData;
import org.passay.rule.CharacterRule;
import org.passay.generate.PasswordGenerator;
import org.passay.Rule;

import java.util.ArrayList;
import java.util.List;

/**
 * Library for password generation with configurable parameters
 */
public class lib_password_generator {

    /**
     * Generates a password based on specified requirements
     *
     * @param length Total length of the password
     * @param uppercaseLetters 1 to include uppercase letters, 0 otherwise
     * @param lowercaseLetters 1 to include lowercase letters, 0 otherwise
     * @param numbers 1 to include numbers, 0 otherwise
     * @param extendedASCIISpecialCharacters 1 to include special characters, 0 otherwise
     * @return A generated password meeting the specified criteria
     */
    public static String generate(int length, int uppercaseLetters, int lowercaseLetters,
                                  int numbers, int extendedASCIISpecialCharacters) {

        // List to store character rules
        List<CharacterRule> rules = new ArrayList<>();

        // Add rules based on parameters
        if (uppercaseLetters == 1) {
            CharacterData upperCaseCharacterData = EnglishCharacterData.UpperCase;
            CharacterRule upperCaseRule = new CharacterRule(upperCaseCharacterData);
            rules.add(upperCaseRule);
        }

        if (lowercaseLetters == 1) {
            CharacterData lowerCaseCharacterData = EnglishCharacterData.LowerCase;
            CharacterRule lowerCaseRule = new CharacterRule(lowerCaseCharacterData);
            rules.add(lowerCaseRule);
        }

        if (numbers == 1) {
            CharacterData digitCharacterData = EnglishCharacterData.Digit;
            CharacterRule digitRule = new CharacterRule(digitCharacterData);
            rules.add(digitRule);
        }

        if (extendedASCIISpecialCharacters == 1) {
            // Custom definition of special characters
            CharacterData specialChars = EnglishCharacterData.Special;
            CharacterRule specialCharRule = new CharacterRule(specialChars);
            rules.add(specialCharRule);
        }

        // Create password generator and generate password
        PasswordGenerator passGenerator = new PasswordGenerator(length, rules);
        return passGenerator.generate();
    }
}