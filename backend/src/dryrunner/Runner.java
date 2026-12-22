package dryrunner;

import javax.tools.*;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;

/** One execution: build harness -> compile with -g -> trace -> clean up. */
final class Runner {
    static final int DEFAULT_MAX_STEPS = 3000;
    static final long TIMEOUT_MS = 15000;

    static Map<String, Object> run(String code, String input, int maxSteps) {
        long t0 = System.currentTimeMillis();
        Harness.Built built;
        try {
            built = Harness.build(code, input);
        } catch (Harness.HarnessException e) {
            return error("input", e.getMessage(), List.of());
        }

        Path dir = null;
        try {
            dir = Files.createTempDirectory("dryrunner-");
            List<Path> sources = new ArrayList<>();
            for (Map.Entry<String, String> f : built.files.entrySet()) {
                Path p = dir.resolve(f.getKey());
                Files.writeString(p, f.getValue(), StandardCharsets.UTF_8);
                sources.add(p);
            }

            Map<String, Object> compileErr = compile(dir, sources, built);
            if (compileErr != null) return compileErr;

            Map<String, Object> res = new Tracer(dir, built, maxSteps, TIMEOUT_MS).run();
            res.put("ms", System.currentTimeMillis() - t0);
            return res;
        } catch (Exception e) {
            return error("internal", "DryRunner failed: " + e, List.of());
        } finally {
            if (dir != null) deleteTree(dir);
        }
    }

    private static Map<String, Object> compile(Path dir, List<Path> sources, Harness.Built built) throws IOException {
        JavaCompiler jc = ToolProvider.getSystemJavaCompiler();
        if (jc == null) return error("internal", "No Java compiler found. Run DryRunner with a JDK, not a JRE.", List.of());
        DiagnosticCollector<JavaFileObject> dc = new DiagnosticCollector<>();
        boolean ok;
        try (StandardJavaFileManager fm = jc.getStandardFileManager(dc, Locale.ENGLISH, StandardCharsets.UTF_8)) {
            Iterable<? extends JavaFileObject> units = fm.getJavaFileObjectsFromPaths(sources);
            List<String> opts = List.of("-g", "-d", dir.toString(), "-encoding", "UTF-8", "-nowarn", "-Xlint:none", "-proc:none");
            ok = jc.getTask(null, fm, dc, opts, null, units).call();
        }
        if (ok) return null;

        List<Object> userErrors = new ArrayList<>();
        List<String> harnessErrors = new ArrayList<>();
        for (Diagnostic<? extends JavaFileObject> d : dc.getDiagnostics()) {
            if (d.getKind() != Diagnostic.Kind.ERROR) continue;
            String src = d.getSource() == null ? "" : Paths.get(d.getSource().toUri()).getFileName().toString();
            String msg = d.getMessage(Locale.ENGLISH);
            int line = (int) d.getLineNumber();
            if (src.equals("Solution.java")) {
                long col = d.getColumnNumber();
                if (line == 1) col = Math.max(1, col - Harness.IMPORTS.length());
                userErrors.add(Tracer.m("line", line, "col", col, "message", msg));
            } else if (src.equals("DryRunMain.java") && built.lineToParam.containsKey(line)) {
                harnessErrors.add("Input `" + built.lineToParam.get(line) + "` doesn't match its parameter type: " + firstLine(msg));
            } else if (src.equals("DryRunMain.java")) {
                harnessErrors.add("Couldn't call `" + built.signature + "`: " + firstLine(msg));
            } else {
                harnessErrors.add(src + ": " + firstLine(msg));
            }
        }
        if (!userErrors.isEmpty()) return error("compile", "Compilation failed", userErrors);
        return error("input", String.join("\n", harnessErrors), List.of());
    }

    private static String firstLine(String s) {
        int i = s.indexOf('\n');
        return i < 0 ? s : s.substring(0, i);
    }

    static Map<String, Object> error(String phase, String message, List<Object> errors) {
        return Tracer.m("ok", false, "phase", phase, "message", message, "errors", errors);
    }

    private static void deleteTree(Path dir) {
        try (var walk = Files.walk(dir)) {
            walk.sorted(Comparator.reverseOrder()).forEach(p -> {
                try { Files.deleteIfExists(p); } catch (IOException ignored) {}
            });
        } catch (IOException ignored) {}
    }
}
