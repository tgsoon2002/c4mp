package com.acme.shop.util;

import java.util.Locale;

public class Strings {

    public static final String EMPTY = "";
    public static final int WIDTH = 12, PAD = 2;

    public static String pad(String s) {
        return Strings.padTo(s, WIDTH);
    }

    public static String padTo(String s, int width) {
        StringBuilder sb = new StringBuilder(s);
        while (sb.length() < width) {
            sb.append(' ');
        }
        return sb.toString();
    }

    public static String title(String s) {
        return s.substring(0, 1).toUpperCase(Locale.ROOT) + s.substring(1);
    }
}
