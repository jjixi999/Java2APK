import java.util.*;
import java.util.function.*;

public class Lambdas {
    int base = 10;
    static class P { String hi() { return "P"; } }
    static class Q extends P { String hi() { return "Q"; } Supplier<String> up() { return super::hi; } }
    interface I { default Supplier<Integer> one() { return () -> 1; } static Supplier<Integer> two() { return () -> 2; } }
    private long twice(long x) { return x * 2; }

    public static void main(String[] args) {
        Lambdas me = new Lambdas();
        int k = 5;
        long big = 7L;
        Function<Integer, Integer> add = x -> x + k + me.base;
        BiFunction<Long, Double, String> mix = (a, b) -> a + big + ":" + b;
        Function<Integer, Long> widen = me::twice;
        IntBinaryOperator max = Math::max;
        Function<String, Integer> parse = Integer::new;
        Function<String, String> upper = String::toUpperCase;
        Supplier<List<String>> list = ArrayList::new;
        Consumer<String> sink = list.get()::add;
        sink.accept("x");
        ToLongFunction<Integer> unbox = Integer::intValue;
        Function<Integer, int[]> array = int[]::new;
        Runnable r = () -> System.out.println("run " + me.base);
        r.run();
        System.out.println(add.apply(1) + " " + mix.apply(1L, 2.5) + " " + widen.apply(21) + " " + max.applyAsInt(3, 9)
                + " " + parse.apply("42") + " " + upper.apply("ab") + " " + unbox.applyAsLong(8) + " " + array.apply(3).length
                + " " + new Q().up().get() + " " + new I() {}.one().get() + I.two().get() + " " + 'c' + 1.5f + true + null);
    }
}
