package core;

import com.google.gson.Gson;

public class Core {
    public static String json(Object value) {
        return new Gson().toJson(value);
    }
}
