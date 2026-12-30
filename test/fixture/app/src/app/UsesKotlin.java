package app;

import words.Greeting;

public class UsesKotlin {
    static String greeting() {
        return new Greeting("app").greet();
    }
}
