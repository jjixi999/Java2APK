import java.nio.file.*;
import org.objectweb.asm.*;

/** Drops the recorded module hashes, so jlink can link the modules taken out of the Android runtime. */
public class NoHashes {
    public static void main(String[] args) throws Exception {
        Path file = Paths.get(args[0]);
        ClassReader in = new ClassReader(Files.readAllBytes(file));
        ClassWriter out = new ClassWriter(in, 0); // keeps the constant pool the other attributes point into
        in.accept(new ClassVisitor(Opcodes.ASM9, out) {
            @Override
            public void visitAttribute(Attribute a) {
                if (!a.type.equals("ModuleHashes")) super.visitAttribute(a);
            }
        }, 0);
        Files.write(file, out.toByteArray());
    }
}
