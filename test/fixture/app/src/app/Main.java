package app;

import core.Core;

public class Main {
    public static void main(String[] args) throws Exception {
        System.out.println(Core.json(java.util.List.of(1, 2)) + new String(Main.class.getResourceAsStream("/hi.txt").readAllBytes()));
    }
}
