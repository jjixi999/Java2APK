import app.java2apk.engine.Desugar;
import java.nio.file.*;
import java.util.*;

/** Rewrites lambdas in a class folder, so dx can turn them into Android code. */
public class Run {
    public static void main(String[] args) throws Exception {
        Path root = Paths.get(args[0]);
        Map<String, byte[]> in = new LinkedHashMap<>();
        for (Path p : (Iterable<Path>) Files.walk(root)::iterator) {
            String n = root.relativize(p).toString();
            if (n.endsWith(".class")) in.put(n.substring(0, n.length() - 6), Files.readAllBytes(p));
        }
        for (Map.Entry<String, byte[]> e : Desugar.run(in).entrySet()) {
            Path p = root.resolve(e.getKey() + ".class");
            Files.createDirectories(p.getParent());
            Files.write(p, e.getValue());
        }
    }
}
