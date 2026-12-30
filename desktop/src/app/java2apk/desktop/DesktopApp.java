package app.java2apk.desktop;

import app.java2apk.engine.Builder;
import app.java2apk.engine.Options;
import java.awt.BorderLayout;
import java.awt.Dimension;
import java.awt.FlowLayout;
import java.awt.GridBagConstraints;
import java.awt.GridBagLayout;
import java.awt.Insets;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URISyntaxException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.attribute.PosixFilePermission;
import java.security.Key;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;
import javax.swing.BorderFactory;
import javax.swing.JButton;
import javax.swing.JCheckBox;
import javax.swing.JComboBox;
import javax.swing.JComponent;
import javax.swing.JFileChooser;
import javax.swing.JFrame;
import javax.swing.JLabel;
import javax.swing.JOptionPane;
import javax.swing.JPanel;
import javax.swing.JPasswordField;
import javax.swing.JScrollPane;
import javax.swing.JTextArea;
import javax.swing.JTextField;
import javax.swing.SwingUtilities;
import javax.swing.filechooser.FileNameExtensionFilter;

public final class DesktopApp {
    private static final String KEY_ALIAS = "java2apk-desktop";
    private static final long MAX_UPLOAD = 20L * 1024 * 1024;
    private static final Pattern RESERVED_PACKAGE_PART = Pattern.compile(
            "(^|\\.)(abstract|assert|boolean|break|byte|case|catch|char|class|const|continue|default|do|double|else|enum|extends|final|finally|float|for|goto|if|implements|import|instanceof|int|interface|long|native|new|package|private|protected|public|return|short|static|strictfp|super|switch|synchronized|this|throw|throws|transient|try|void|volatile|while|true|false|null)(\\.|$)");
    private final JFrame frame = new JFrame("Java2APK Desktop");
    private final JTextField input = new JTextField();
    private final JTextField output = new JTextField();
    private final JTextField appName = new JTextField();
    private final JTextField packageName = new JTextField();
    private final JTextField versionName = new JTextField("1.0");
    private final JTextField versionCode = new JTextField("1");
    private final JPasswordField keyPassword = new JPasswordField();
    private final JComboBox<String> orientation = new JComboBox<String>(new String[] {"Automatic", "Portrait", "Landscape"});
    private final JCheckBox internet = new JCheckBox("Allow internet access for web apps");
    private final JButton buildButton = new JButton("Build APK");
    private final JTextArea log = new JTextArea();

    private DesktopApp() {
        frame.setDefaultCloseOperation(JFrame.EXIT_ON_CLOSE);
        frame.setMinimumSize(new Dimension(700, 560));
        frame.setSize(820, 650);
        frame.setLocationByPlatform(true);

        JPanel fields = new JPanel(new GridBagLayout());
        fields.setBorder(BorderFactory.createEmptyBorder(18, 18, 8, 18));
        GridBagConstraints c = new GridBagConstraints();
        c.insets = new Insets(5, 5, 5, 5);
        c.fill = GridBagConstraints.HORIZONTAL;
        c.weightx = 0;
        addRow(fields, c, 0, "Project (.java or .zip)", input, chooseInput());
        addRow(fields, c, 1, "Save APK to", output, chooseOutput());
        addRow(fields, c, 2, "App name", appName, null);
        addRow(fields, c, 3, "Package name (optional)", packageName, null);
        addRow(fields, c, 4, "Version name", versionName, null);
        addRow(fields, c, 5, "Version code", versionCode, null);
        addRow(fields, c, 6, "Orientation", orientation, null);
        addRow(fields, c, 7, "Signing-key password", keyPassword, null);
        c.gridx = 1;
        c.gridy = 8;
        c.gridwidth = 2;
        fields.add(internet, c);

        log.setEditable(false);
        log.setLineWrap(true);
        log.setWrapStyleWord(true);
        log.setText("Select a Java source file or ZIP project to build a signed APK.\n"
                + "Java Activity, console Java, and web projects are supported.");
        JPanel footer = new JPanel(new FlowLayout(FlowLayout.RIGHT));
        footer.add(buildButton);
        buildButton.addActionListener(event -> build());

        frame.add(fields, BorderLayout.NORTH);
        frame.add(new JScrollPane(log), BorderLayout.CENTER);
        frame.add(footer, BorderLayout.SOUTH);
    }

    private static void addRow(JPanel panel, GridBagConstraints c, int row, String label, JComponent field, JButton button) {
        c.gridy = row;
        c.gridx = 0;
        c.gridwidth = 1;
        c.weightx = 0;
        panel.add(new JLabel(label), c);
        c.gridx = 1;
        c.weightx = 1;
        panel.add(field, c);
        if (button != null) {
            c.gridx = 2;
            c.weightx = 0;
            panel.add(button, c);
        }
    }

    private JButton chooseInput() {
        JButton button = new JButton("Browse…");
        button.addActionListener(event -> {
            JFileChooser chooser = new JFileChooser();
            chooser.setFileFilter(new FileNameExtensionFilter("Java source or ZIP project", "java", "zip"));
            if (chooser.showOpenDialog(frame) == JFileChooser.APPROVE_OPTION) {
                File selected = chooser.getSelectedFile();
                input.setText(selected.getAbsolutePath());
                String name = selected.getName().replaceFirst("(?i)\\.(java|zip)$", "");
                appName.setText(name);
                output.setText(new File(selected.getParentFile(), name + ".apk").getAbsolutePath());
            }
        });
        return button;
    }

    private JButton chooseOutput() {
        JButton button = new JButton("Browse…");
        button.addActionListener(event -> {
            JFileChooser chooser = new JFileChooser();
            chooser.setSelectedFile(output.getText().isEmpty() ? new File("app.apk") : new File(output.getText()));
            chooser.setFileFilter(new FileNameExtensionFilter("Android package (*.apk)", "apk"));
            if (chooser.showSaveDialog(frame) == JFileChooser.APPROVE_OPTION) {
                File selected = chooser.getSelectedFile();
                if (!selected.getName().toLowerCase().endsWith(".apk")) selected = new File(selected.getParentFile(), selected.getName() + ".apk");
                output.setText(selected.getAbsolutePath());
            }
        });
        return button;
    }

    private void build() {
        final File source = new File(input.getText().trim());
        final File target = new File(output.getText().trim());
        final String app = appName.getText().trim();
        final String pkg = packageName.getText().trim();
        final String version = versionName.getText().trim();
        final String code = versionCode.getText().trim();
        final char[] password = keyPassword.getPassword();
        final int orientationChoice = orientation.getSelectedIndex();
        final boolean allowInternet = internet.isSelected();

        try {
            validate(source, target, app, pkg, version, code, password);
        } catch (IllegalArgumentException e) {
            JOptionPane.showMessageDialog(frame, e.getMessage(), "Check build settings", JOptionPane.WARNING_MESSAGE);
            return;
        }
        if (target.exists() && JOptionPane.showConfirmDialog(frame, "Replace " + target + "?", "Confirm overwrite",
                JOptionPane.YES_NO_OPTION) != JOptionPane.YES_OPTION) return;

        buildButton.setEnabled(false);
        appendLog("\nStarting build…");
        Thread worker = new Thread(null, () -> {
            try {
                Map<String, String> templates = loadTemplates();
                File androidJar = androidJar();
                KeyStore signingStore = signingStore(password);
                Key key = signingStore.getKey(KEY_ALIAS, password);
                if (!(key instanceof PrivateKey)) throw new IOException("The signing key is missing or is not a private key.");
                X509Certificate certificate = (X509Certificate) signingStore.getCertificate(KEY_ALIAS);

                Builder builder = new Builder(androidJar, templates, (PrivateKey) key, certificate);
                String swingPack = System.getenv("JAVA2APK_SWING_APK");
                String desktopJar = System.getenv("JAVA2APK_DESKTOP_JAR");
                if (swingPack != null && !swingPack.trim().isEmpty() && desktopJar != null && !desktopJar.trim().isEmpty()) {
                    final File pack = new File(swingPack);
                    builder.swingPack(() -> pack);
                    builder.online(new File(desktopJar));
                }

                Options options = new Options();
                options.name = app;
                options.packageName = pkg;
                options.versionName = version;
                options.versionCode = Integer.parseInt(code);
                options.orientation = orientationChoice == 1 ? 1 : orientationChoice == 2 ? 0 : -1;
                options.internet = allowInternet;

                Path work = Files.createTempDirectory("java2apk-desktop-");
                try {
                    String appId = builder.build(source.getName(), Files.readAllBytes(source.toPath()), work.toFile(), target,
                            text -> appendLog(text), false, options);
                    appendLog("APK created: " + target);
                    appendLog("Package: " + appId);
                    SwingUtilities.invokeLater(() -> JOptionPane.showMessageDialog(frame, "APK created successfully:\n" + target,
                            "Build complete", JOptionPane.INFORMATION_MESSAGE));
                } finally {
                    deleteTree(work);
                }
            } catch (Exception e) {
                appendLog("Build failed: " + e.getMessage());
                SwingUtilities.invokeLater(() -> JOptionPane.showMessageDialog(frame, e.getMessage(), "Build failed", JOptionPane.ERROR_MESSAGE));
            } finally {
                java.util.Arrays.fill(password, '\0');
                SwingUtilities.invokeLater(() -> {
                    keyPassword.setText("");
                    buildButton.setEnabled(true);
                });
            }
        }, "java2apk-build", 16L * 1024 * 1024);
        worker.start();
    }

    private void validate(File source, File target, String app, String pkg, String version, String code, char[] password) {
        if (!source.isFile()) throw new IllegalArgumentException("Choose an existing .java file or .zip project.");
        String lower = source.getName().toLowerCase();
        if (!lower.endsWith(".java") && !lower.endsWith(".zip")) throw new IllegalArgumentException("Only .java and .zip inputs are supported.");
        if (source.length() > MAX_UPLOAD) throw new IllegalArgumentException("The selected file is larger than 20 MB.");
        if (target.getPath().trim().isEmpty()) throw new IllegalArgumentException("Choose where to save the APK.");
        if (!target.getName().toLowerCase().endsWith(".apk")) throw new IllegalArgumentException("The output filename must end in .apk.");
        if (app.length() > 40) throw new IllegalArgumentException("App name must be 40 characters or fewer.");
        if (!pkg.isEmpty() && (pkg.length() > 100 || !pkg.matches("[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+")
                || RESERVED_PACKAGE_PART.matcher(pkg).find())) {
            throw new IllegalArgumentException("Package name must look like com.example.myapp.");
        }
        if (!version.matches("[0-9A-Za-z][0-9A-Za-z._-]{0,29}")) throw new IllegalArgumentException("Version name is invalid.");
        if (!code.matches("[1-9][0-9]{0,8}")) throw new IllegalArgumentException("Version code must be a whole number from 1 to 999999999.");
        if (password.length < 8) throw new IllegalArgumentException("Signing-key password must be at least 8 characters.");
    }

    private void appendLog(String line) {
        SwingUtilities.invokeLater(() -> {
            log.append("\n" + line);
            log.setCaretPosition(log.getDocument().getLength());
        });
    }

    private static Map<String, String> loadTemplates() throws IOException {
        Map<String, String> templates = new HashMap<String, String>();
        templates.put("console", resource("console.java.txt"));
        templates.put("web", resource("web.java.txt"));
        return templates;
    }

    private static String resource(String name) throws IOException {
        try (InputStream input = DesktopApp.class.getResourceAsStream("/" + name)) {
            if (input == null) throw new IOException("Missing build resource: " + name);
            return new String(Builder.readAll(input), java.nio.charset.StandardCharsets.UTF_8);
        }
    }

    private static File androidJar() throws IOException {
        String explicit = System.getenv("JAVA2APK_ANDROID_JAR");
        if (explicit != null && !explicit.trim().isEmpty()) {
            File jar = new File(explicit);
            if (jar.isFile()) return jar;
            throw new IOException("JAVA2APK_ANDROID_JAR does not point to an existing android.jar.");
        }
        for (String root : new String[] {System.getenv("ANDROID_SDK_ROOT"), System.getenv("ANDROID_HOME")}) {
            if (root == null || root.trim().isEmpty()) continue;
            File jar = new File(root, "platforms/android-23/android.jar");
            if (jar.isFile()) return jar;
        }
        try {
            File appJar = new File(DesktopApp.class.getProtectionDomain().getCodeSource().getLocation().toURI());
            File bundled = new File(appJar.getParentFile(), "android.jar");
            if (bundled.isFile()) return bundled;
        } catch (URISyntaxException e) {
            throw new IOException("Could not locate the bundled Android SDK platform.", e);
        }
        throw new IOException("Android API 23 SDK platform not found. Set ANDROID_SDK_ROOT or JAVA2APK_ANDROID_JAR.");
    }

    private static KeyStore signingStore(char[] password) throws Exception {
        Path directory = Paths.get(System.getProperty("user.home"), ".java2apk");
        Files.createDirectories(directory);
        try {
            Files.setPosixFilePermissions(directory, java.util.EnumSet.of(
                    PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE, PosixFilePermission.OWNER_EXECUTE));
        } catch (UnsupportedOperationException ignored) {
            // Windows uses the user's profile ACL instead of POSIX file modes.
        }
        Path file = directory.resolve("desktop-signing.p12");
        if (!Files.exists(file)) createSigningKey(file, password);
        try {
            Files.setPosixFilePermissions(file, java.util.EnumSet.of(PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE));
        } catch (UnsupportedOperationException ignored) {
            // Windows uses the user's profile ACL instead of POSIX file modes.
        }
        KeyStore store = KeyStore.getInstance("PKCS12");
        try (InputStream in = new FileInputStream(file.toFile())) {
            store.load(in, password);
        }
        if (!store.containsAlias(KEY_ALIAS)) throw new IOException("The desktop signing key does not contain the expected alias.");
        return store;
    }

    private static void createSigningKey(Path file, char[] password) throws Exception {
        String executable = System.getProperty("os.name").toLowerCase().contains("win") ? "keytool.exe" : "keytool";
        File keytool = new File(System.getProperty("java.home"), "bin/" + executable);
        if (!keytool.isFile()) keytool = new File(System.getProperty("java.home"), "../bin/" + executable);
        ProcessBuilder command = new ProcessBuilder(keytool.getAbsolutePath(), "-genkeypair", "-noprompt",
                "-storetype", "PKCS12", "-keystore", file.toString(), "-alias", KEY_ALIAS, "-keyalg", "RSA",
                "-keysize", "2048", "-validity", "10000", "-dname", "CN=Java2APK Desktop",
                "-storepass:env", "JAVA2APK_KEY_PASSWORD");
        command.environment().put("JAVA2APK_KEY_PASSWORD", new String(password));
        command.redirectErrorStream(true);
        Process process = command.start();
        byte[] output;
        try (InputStream in = process.getInputStream()) {
            output = Builder.readAll(in);
        }
        int exit = process.waitFor();
        if (exit != 0) {
            Files.deleteIfExists(file);
            throw new IOException("Could not create the signing key: " + new String(output, java.nio.charset.StandardCharsets.UTF_8).trim());
        }
    }

    private static void deleteTree(Path root) throws IOException {
        if (!Files.exists(root)) return;
        try (java.util.stream.Stream<Path> paths = Files.walk(root)) {
            for (Path path : (Iterable<Path>) paths.sorted(java.util.Comparator.reverseOrder())::iterator) Files.deleteIfExists(path);
        }
    }

    private void show() {
        frame.setVisible(true);
    }

    public static void main(String[] args) {
        SwingUtilities.invokeLater(() -> new DesktopApp().show());
    }
}
