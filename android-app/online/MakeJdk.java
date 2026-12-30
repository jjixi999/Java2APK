import javax.tools.*; import java.io.*; import java.util.*; import java.util.zip.*;
public class MakeJdk { public static void main(String[] a) throws Exception {
  JavaCompiler c=ToolProvider.getSystemJavaCompiler();
  StandardJavaFileManager fm=c.getStandardFileManager(null,null,null);
  // setting --release makes the file manager show that version's class signatures
  c.getTask(null,fm,null,List.of("--release","17"),null,null);
  fm.handleOption("--release", List.of("17").iterator());
  TreeMap<String,byte[]> m=new TreeMap<>();
  for (Set<JavaFileManager.Location> set : fm.listLocationsForModules(StandardLocation.SYSTEM_MODULES))
    for (JavaFileManager.Location l : set)
      for (String root : new String[]{"java","javax"})
        for (JavaFileObject f : fm.list(l, root, EnumSet.of(JavaFileObject.Kind.CLASS), true))
          try (InputStream in=f.openInputStream()) { m.put(fm.inferBinaryName(l,f).replace('.','/')+".class", in.readAllBytes()); }
  try (ZipOutputStream z=new ZipOutputStream(new FileOutputStream(a[0]))) { for (var e:m.entrySet()) { z.putNextEntry(new ZipEntry(e.getKey())); z.write(e.getValue()); } }
  System.out.println(m.size()+" classes");
}}
