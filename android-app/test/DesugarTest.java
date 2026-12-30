import app.java2apk.engine.Desugar;
import java.io.*;
import java.nio.file.*;
import java.util.*;

/** args: classesDir outDir */
public class DesugarTest {
    public static void main(String[] args) throws IOException {
        Map<String, byte[]> in = new LinkedHashMap<String, byte[]>();
        for (File f : new File(args[0]).listFiles()) in.put(f.getName().replace(".class", ""), Files.readAllBytes(f.toPath()));
        for (Map.Entry<String, byte[]> e : Desugar.run(in).entrySet()) Files.write(Paths.get(args[1], e.getKey() + ".class"), e.getValue());
    }
}
