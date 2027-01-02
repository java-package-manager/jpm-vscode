package old;

import edition.Edition;
import edition.Label;

public class UsesOld {
    public static void main(String[] args) {
        System.out.println(Edition.old() + Label.of(new Edition()));
    }
}
