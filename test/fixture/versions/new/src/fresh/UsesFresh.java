package fresh;

import edition.Edition;
import edition.Label;

public class UsesFresh {
    public static void main(String[] args) {
        System.out.println(Edition.fresh() + Label.of(new Edition()));
    }
}
