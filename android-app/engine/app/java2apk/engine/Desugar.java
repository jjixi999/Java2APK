package app.java2apk.engine;

import java.util.*;
import org.objectweb.asm.*;
import org.objectweb.asm.tree.*;

/**
 * Rewrites bytecode Android cannot run: lambdas/method references, indy string concat, and Java 11 nestmates.
 * Operates on a whole set of classes (internal name -> bytes).
 */
public final class Desugar implements Opcodes {
    private final Map<String, byte[]> out = new LinkedHashMap<String, byte[]>();

    public static Map<String, byte[]> run(Map<String, byte[]> classes) {
        Desugar d = new Desugar();
        Map<String, ClassNode> nodes = new LinkedHashMap<String, ClassNode>();
        for (Map.Entry<String, byte[]> e : classes.entrySet()) {
            ClassNode n = new ClassNode();
            new ClassReader(e.getValue()).accept(n, 0);
            nodes.put(n.name, n);
        }
        openNestmates(nodes);
        for (ClassNode n : nodes.values()) d.rewrite(n);
        return d.out;
    }

    /** Without nestmate support a private member used by a sibling class must become package visible. */
    private static void openNestmates(Map<String, ClassNode> nodes) {
        Set<String> used = new HashSet<String>();
        for (ClassNode n : nodes.values()) {
            for (MethodNode m : n.methods) {
                for (AbstractInsnNode i : m.instructions.toArray()) {
                    if (i instanceof MethodInsnNode && !((MethodInsnNode) i).owner.equals(n.name)) {
                        used.add(((MethodInsnNode) i).owner + "." + ((MethodInsnNode) i).name + ((MethodInsnNode) i).desc);
                    } else if (i instanceof FieldInsnNode && !((FieldInsnNode) i).owner.equals(n.name)) {
                        used.add(((FieldInsnNode) i).owner + "." + ((FieldInsnNode) i).name);
                    }
                }
            }
        }
        Set<String> opened = new HashSet<String>();
        for (ClassNode n : nodes.values()) {
            if (n.nestHostClass == null && n.nestMembers == null) continue;
            for (FieldNode f : n.fields) {
                if (used.contains(n.name + "." + f.name)) f.access &= ~ACC_PRIVATE;
            }
            for (MethodNode m : n.methods) {
                if (used.contains(n.name + "." + m.name + m.desc) && (m.access & ACC_PRIVATE) != 0) {
                    m.access &= ~ACC_PRIVATE;
                    if (!m.name.startsWith("<")) opened.add(n.name + "." + m.name + m.desc);
                }
            }
        }
        for (ClassNode n : nodes.values()) {
            for (MethodNode m : n.methods) {
                for (AbstractInsnNode i : m.instructions.toArray()) {
                    if (i.getOpcode() == INVOKESPECIAL) {
                        MethodInsnNode c = (MethodInsnNode) i;
                        if (opened.contains(c.owner + "." + c.name + c.desc)) c.setOpcode(INVOKEVIRTUAL);
                    }
                }
            }
            n.nestHostClass = null;
            n.nestMembers = null;
        }
    }

    private void rewrite(ClassNode n) {
        boolean itf = (n.access & ACC_INTERFACE) != 0;
        List<MethodNode> accessors = new ArrayList<MethodNode>();
        int count = 0;
        for (MethodNode m : n.methods) {
            for (AbstractInsnNode i : m.instructions.toArray()) {
                if (!(i instanceof InvokeDynamicInsnNode)) continue;
                InvokeDynamicInsnNode d = (InvokeDynamicInsnNode) i;
                if (d.bsm.getOwner().equals("java/lang/invoke/StringConcatFactory")) {
                    int base = m.maxLocals;
                    m.instructions.insertBefore(d, concat(d, base));
                    m.instructions.remove(d);
                    for (Type t : Type.getArgumentTypes(d.desc)) m.maxLocals += t.getSize();
                } else if (d.bsm.getOwner().equals("java/lang/invoke/LambdaMetafactory")) {
                    String name = n.name + "$$J2a" + count;
                    MethodNode accessor = accessor(n, itf, d, "j2a$acc$" + count++);
                    accessors.add(accessor);
                    lambdaClass(name, n.name, itf, d, accessor);
                    Type[] captured = Type.getArgumentTypes(d.desc);
                    MethodInsnNode make = new MethodInsnNode(INVOKESTATIC, name, "make", Type.getMethodDescriptor(Type.getReturnType(d.desc), captured), false);
                    m.instructions.set(d, make);
                } else {
                    throw new IllegalStateException("This code uses a Java feature that is not supported on the phone (" + d.bsm.getOwner() + ")");
                }
            }
        }
        n.methods.addAll(accessors);
        if ((n.version & 0xffff) > V1_8) n.version = V1_8;
        ClassWriter w = new ClassWriter(ClassWriter.COMPUTE_MAXS);
        n.accept(w);
        out.put(n.name, w.toByteArray());
    }

    /** A static method in the original class, so private and super:: targets stay legal. */
    private static MethodNode accessor(ClassNode host, boolean itf, InvokeDynamicInsnNode d, String name) {
        Handle h = (Handle) d.bsmArgs[1];
        List<Type> args = new ArrayList<Type>();
        boolean ctor = h.getTag() == H_NEWINVOKESPECIAL;
        boolean isStatic = h.getTag() == H_INVOKESTATIC;
        if (!isStatic && !ctor) {
            Type[] captured = Type.getArgumentTypes(d.desc);
            args.add(captured.length > 0 ? captured[0] : Type.getObjectType(h.getOwner()));
        }
        Collections.addAll(args, Type.getArgumentTypes(h.getDesc()));
        Type result = ctor ? Type.getObjectType(h.getOwner()) : Type.getReturnType(h.getDesc());
        MethodNode a = new MethodNode((itf ? ACC_PUBLIC : 0) | ACC_STATIC | ACC_SYNTHETIC, name,
                Type.getMethodDescriptor(result, args.toArray(new Type[0])), null, null);
        InsnList c = a.instructions;
        if (ctor) {
            c.add(new TypeInsnNode(NEW, h.getOwner()));
            c.add(new InsnNode(DUP));
        }
        int slot = 0;
        for (Type t : args) {
            c.add(new VarInsnNode(t.getOpcode(ILOAD), slot));
            slot += t.getSize();
        }
        int op = isStatic ? INVOKESTATIC : h.getTag() == H_INVOKEINTERFACE ? INVOKEINTERFACE
                : h.getTag() == H_INVOKEVIRTUAL ? INVOKEVIRTUAL : INVOKESPECIAL;
        c.add(new MethodInsnNode(op, h.getOwner(), h.getName(), h.getDesc(), h.isInterface()));
        c.add(new InsnNode(result.getOpcode(IRETURN)));
        a.maxLocals = slot;
        return a;
    }

    private void lambdaClass(String name, String host, boolean itf, InvokeDynamicInsnNode d, MethodNode accessor) {
        Type[] captured = Type.getArgumentTypes(d.desc);
        String iface = Type.getReturnType(d.desc).getInternalName();
        Type erased = (Type) d.bsmArgs[0];
        Type actual = (Type) d.bsmArgs[2];
        List<String> interfaces = new ArrayList<String>();
        interfaces.add(iface);
        List<Type> methods = new ArrayList<Type>();
        methods.add(erased);
        if (d.bsm.getName().equals("altMetafactory")) {
            int flags = (Integer) d.bsmArgs[3];
            int at = 4;
            if ((flags & 1) != 0) interfaces.add("java/io/Serializable");
            if ((flags & 2) != 0) {
                for (int k = (Integer) d.bsmArgs[at++]; k > 0; k--) interfaces.add(((Type) d.bsmArgs[at++]).getInternalName());
            }
            if ((flags & 4) != 0) {
                for (int k = (Integer) d.bsmArgs[at++]; k > 0; k--) methods.add((Type) d.bsmArgs[at++]);
            }
        }
        ClassWriter w = new ClassWriter(ClassWriter.COMPUTE_MAXS);
        w.visit(V1_8, ACC_FINAL | ACC_SYNTHETIC, name, null, "java/lang/Object", new LinkedHashSet<String>(interfaces).toArray(new String[0]));
        StringBuilder ctorDesc = new StringBuilder("(");
        for (int i = 0; i < captured.length; i++) {
            w.visitField(ACC_PRIVATE | ACC_FINAL, "a" + i, captured[i].getDescriptor(), null, null).visitEnd();
            ctorDesc.append(captured[i].getDescriptor());
        }
        ctorDesc.append(")V");

        MethodVisitor c = w.visitMethod(ACC_PRIVATE, "<init>", ctorDesc.toString(), null, null);
        c.visitCode();
        c.visitVarInsn(ALOAD, 0);
        c.visitMethodInsn(INVOKESPECIAL, "java/lang/Object", "<init>", "()V", false);
        int slot = 1;
        for (int i = 0; i < captured.length; i++) {
            c.visitVarInsn(ALOAD, 0);
            c.visitVarInsn(captured[i].getOpcode(ILOAD), slot);
            c.visitFieldInsn(PUTFIELD, name, "a" + i, captured[i].getDescriptor());
            slot += captured[i].getSize();
        }
        c.visitInsn(RETURN);
        c.visitMaxs(0, 0);
        c.visitEnd();

        MethodVisitor f = w.visitMethod(ACC_STATIC, "make", Type.getMethodDescriptor(Type.getReturnType(d.desc), captured), null, null);
        f.visitCode();
        f.visitTypeInsn(NEW, name);
        f.visitInsn(DUP);
        slot = 0;
        for (Type t : captured) {
            f.visitVarInsn(t.getOpcode(ILOAD), slot);
            slot += t.getSize();
        }
        f.visitMethodInsn(INVOKESPECIAL, name, "<init>", ctorDesc.toString(), false);
        f.visitInsn(ARETURN);
        f.visitMaxs(0, 0);
        f.visitEnd();

        Type[] targets = Type.getArgumentTypes(accessor.desc);
        Type result = Type.getReturnType(accessor.desc);
        Set<String> done = new HashSet<String>();
        for (Type sam : methods) {
            if (!done.add(sam.getDescriptor())) continue;
            MethodVisitor v = w.visitMethod(ACC_PUBLIC, d.name, sam.getDescriptor(), null, null);
            v.visitCode();
            int at = 0;
            for (int i = 0; i < captured.length; i++, at++) {
                v.visitVarInsn(ALOAD, 0);
                v.visitFieldInsn(GETFIELD, name, "a" + i, captured[i].getDescriptor());
                adapt(v, captured[i], targets[at]);
            }
            Type[] params = sam.getArgumentTypes();
            slot = 1;
            for (int i = 0; i < params.length; i++, at++) {
                v.visitVarInsn(params[i].getOpcode(ILOAD), slot);
                slot += params[i].getSize();
                Type middle = actual.getArgumentTypes()[i];
                adapt(v, params[i], middle);
                adapt(v, middle, targets[at]);
            }
            v.visitMethodInsn(INVOKESTATIC, host, accessor.name, accessor.desc, itf);
            Type wanted = sam.getReturnType();
            if (wanted.getSort() == Type.VOID) {
                if (result.getSize() > 0 && result.getSort() != Type.VOID) v.visitInsn(result.getSize() == 2 ? POP2 : POP);
            } else {
                Type middle = actual.getReturnType();
                adapt(v, result, middle);
                adapt(v, middle, wanted);
            }
            v.visitInsn(wanted.getOpcode(IRETURN));
            v.visitMaxs(0, 0);
            v.visitEnd();
        }
        w.visitEnd();
        out.put(name, w.toByteArray());
    }

    private static final String[] BOX = {null, "Boolean", "Character", "Byte", "Short", "Integer", "Float", "Long", "Double"};
    private static final Type[] PRIM = {null, Type.BOOLEAN_TYPE, Type.CHAR_TYPE, Type.BYTE_TYPE, Type.SHORT_TYPE, Type.INT_TYPE, Type.FLOAT_TYPE, Type.LONG_TYPE, Type.DOUBLE_TYPE};

    private static int boxSort(Type t) {
        for (int i = 1; i < BOX.length; i++) {
            if (t.getSort() == Type.OBJECT && t.getInternalName().equals("java/lang/" + BOX[i])) return i;
        }
        return 0;
    }

    private static void adapt(MethodVisitor v, Type from, Type to) {
        if (from.equals(to)) return;
        boolean p = from.getSort() < Type.ARRAY;
        boolean q = to.getSort() < Type.ARRAY;
        if (p && q) {
            widen(v, from, to);
        } else if (p) {
            String box = "java/lang/" + BOX[from.getSort()];
            v.visitMethodInsn(INVOKESTATIC, box, "valueOf", "(" + from.getDescriptor() + ")L" + box + ";", false);
        } else if (q) {
            int sort = boxSort(from) != 0 ? boxSort(from) : to.getSort();
            String box = "java/lang/" + BOX[sort];
            v.visitTypeInsn(CHECKCAST, box);
            v.visitMethodInsn(INVOKEVIRTUAL, box, PRIM[sort].getClassName() + "Value", "()" + PRIM[sort].getDescriptor(), false);
            widen(v, PRIM[sort], to);
        } else if (!to.getInternalName().equals("java/lang/Object")) {
            v.visitTypeInsn(CHECKCAST, to.getInternalName());
        }
    }

    private static void widen(MethodVisitor v, Type from, Type to) {
        int f = from.getSort() <= Type.INT ? Type.INT : from.getSort();
        int t = to.getSort();
        if (f == Type.INT && t == Type.LONG) v.visitInsn(I2L);
        else if (f == Type.INT && t == Type.FLOAT) v.visitInsn(I2F);
        else if (f == Type.INT && t == Type.DOUBLE) v.visitInsn(I2D);
        else if (f == Type.LONG && t == Type.FLOAT) v.visitInsn(L2F);
        else if (f == Type.LONG && t == Type.DOUBLE) v.visitInsn(L2D);
        else if (f == Type.FLOAT && t == Type.DOUBLE) v.visitInsn(F2D);
    }

    private static InsnList concat(InvokeDynamicInsnNode d, int base) {
        Type[] args = Type.getArgumentTypes(d.desc);
        InsnList c = new InsnList();
        int[] slots = new int[args.length];
        int next = base;
        for (int i = 0; i < args.length; i++) {
            slots[i] = next;
            next += args[i].getSize();
        }
        for (int i = args.length - 1; i >= 0; i--) c.add(new VarInsnNode(args[i].getOpcode(ISTORE), slots[i]));
        c.add(new TypeInsnNode(NEW, "java/lang/StringBuilder"));
        c.add(new InsnNode(DUP));
        c.add(new MethodInsnNode(INVOKESPECIAL, "java/lang/StringBuilder", "<init>", "()V", false));
        String recipe;
        if (d.bsm.getName().equals("makeConcatWithConstants")) {
            recipe = (String) d.bsmArgs[0];
        } else {
            char[] ones = new char[args.length];
            Arrays.fill(ones, '\u0001');
            recipe = new String(ones);
        }
        int arg = 0;
        int constant = 1;
        StringBuilder text = new StringBuilder();
        for (int i = 0; i <= recipe.length(); i++) {
            char ch = i < recipe.length() ? recipe.charAt(i) : 0;
            if (i < recipe.length() && ch != 1 && ch != 2) { text.append(ch); continue; }
            if (ch == 2) { text.append(d.bsmArgs[constant++]); continue; }
            if (text.length() > 0) {
                c.add(new LdcInsnNode(text.toString()));
                c.add(append("Ljava/lang/String;"));
                text.setLength(0);
            }
            if (ch == 1) {
                Type t = args[arg];
                c.add(new VarInsnNode(t.getOpcode(ILOAD), slots[arg++]));
                int s = t.getSort();
                c.add(append(s == Type.BYTE || s == Type.SHORT ? "I" : s >= Type.ARRAY
                        ? (t.getDescriptor().equals("Ljava/lang/String;") ? t.getDescriptor() : "Ljava/lang/Object;") : t.getDescriptor()));
            }
        }
        c.add(new MethodInsnNode(INVOKEVIRTUAL, "java/lang/StringBuilder", "toString", "()Ljava/lang/String;", false));
        return c;
    }

    private static MethodInsnNode append(String type) {
        return new MethodInsnNode(INVOKEVIRTUAL, "java/lang/StringBuilder", "append", "(" + type + ")Ljava/lang/StringBuilder;", false);
    }
}
