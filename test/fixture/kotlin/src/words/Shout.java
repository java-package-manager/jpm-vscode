package words;

public class Shout {
    public static String shout(String name) {
        return new Greeting(name).greet().toUpperCase();
    }
}
