package app;

import org.junit.jupiter.api.Test;

class MainTest {
    @Test
    void works() {
        org.junit.jupiter.api.Assertions.assertEquals("[1]", core.Core.json(java.util.List.of(1)));
    }
}
