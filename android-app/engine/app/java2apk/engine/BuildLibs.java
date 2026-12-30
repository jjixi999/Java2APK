package app.java2apk.engine;

import java.io.*;
import java.util.*;
import java.util.zip.*;

/** Build-time tool: merges and desugars the libraries the phone app bundles. args: out.jar in.jar... */
public final class BuildLibs {
    public static void main(String[] args) throws IOException {
        Map<String, byte[]> classes = new LinkedHashMap<String, byte[]>();
        Map<String, byte[]> resources = new LinkedHashMap<String, byte[]>();
        for (int i = 1; i < args.length; i++) {
            for (Map.Entry<String, byte[]> e : Builder.readZip(new FileInputStream(args[i]), 1L << 30).entrySet()) {
                String n = e.getKey();
                // annotation processing, javax.tools and Ant support need classes Android does not have
                if (n.startsWith("org/eclipse/jdt/internal/compiler/apt/") || n.startsWith("org/eclipse/jdt/internal/compiler/tool/")
                        || n.startsWith("org/eclipse/jdt/internal/antadapter/") || (n.startsWith("org/eclipse/jdt/core/") && !n.startsWith("org/eclipse/jdt/core/compiler/"))
                        || n.startsWith("META-INF/") || n.endsWith("module-info.class")) continue;
                if (n.endsWith(".class")) classes.put(n, e.getValue());
                else resources.put(n, e.getValue());
            }
        }
        try (ZipOutputStream z = new ZipOutputStream(new FileOutputStream(args[0]))) {
            for (Map.Entry<String, byte[]> e : Desugar.run(classes).entrySet()) Builder.put(z, e.getKey() + ".class", e.getValue());
            for (Map.Entry<String, byte[]> e : resources.entrySet()) Builder.put(z, e.getKey(), e.getValue());
        }
    }
}
