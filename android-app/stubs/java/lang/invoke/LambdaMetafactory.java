// Compile-time placeholder only. Never packaged into built apps.
package java.lang.invoke;

public class LambdaMetafactory {
    public static CallSite metafactory(MethodHandles.Lookup c, String n, MethodType t, MethodType s, MethodHandle i, MethodType a) { return null; }
    public static CallSite altMetafactory(MethodHandles.Lookup c, String n, MethodType t, Object... args) { return null; }
}
