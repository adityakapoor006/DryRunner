package dryrunner;

import java.util.*;
import java.util.regex.*;

/**
 * Turns a LeetCode-style Solution class + an input string into compilable files:
 * Solution.java (user code, same line numbers), DryRunMain.java (builds inputs, calls the method)
 * and DryRun.java (output capture + helpers). Optionally ListNode.java / TreeNode.java.
 */
final class Harness {
    /** Prepended on line 1 of Solution.java so user line numbers stay identical. */
    static final String IMPORTS = "import java.util.*; import java.util.function.*; import java.util.stream.*; ";

    static final Set<String> KEYWORDS = Set.of("if", "for", "while", "switch", "catch", "return", "new", "else",
            "do", "try", "throw", "synchronized", "case", "assert", "class", "interface", "enum", "record");
    static final Set<String> MODIFIERS = Set.of("public", "private", "protected", "static", "final",
            "synchronized", "abstract", "native", "default");

    static final class Built {
        final Map<String, String> files = new LinkedHashMap<>();
        final Set<String> userClasses = new LinkedHashSet<>();
        final Map<Integer, String> lineToParam = new HashMap<>();
        int callLine;
        String method;
        String signature;
        String resultLabel;
        boolean providedListNode, providedTreeNode;
    }

    static final class HarnessException extends Exception {
        HarnessException(String m) { super(m); }
    }

    static Built build(String code, String input) throws HarnessException {
        Built b = new Built();
        String clean = blankOut(code);

        // A `package` line would break compilation in the default package: blank it (keeps line numbers).
        Matcher pk = Pattern.compile("\\bpackage\\s+[\\w.]+\\s*;").matcher(clean);
        if (pk.find() && clean.substring(0, pk.start()).isBlank()) {
            code = blankRange(code, pk.start(), pk.end());
            clean = blankOut(code);
        }

        Matcher cm = Pattern.compile("\\b(?:class|interface|enum|record)\\s+([A-Za-z_$][\\w$]*)").matcher(clean);
        while (cm.find()) b.userClasses.add(cm.group(1));

        Matcher sm = Pattern.compile("\\bclass\\s+Solution\\b").matcher(clean);
        if (!sm.find()) {
            throw new HarnessException("Couldn't find `class Solution`. Paste your whole LeetCode-style Solution class.");
        }
        int open = clean.indexOf('{', sm.end());
        if (open < 0) throw new HarnessException("`class Solution` has no body.");

        // ---- find the entry method: first public method declared directly in Solution ----
        Pattern mp = Pattern.compile(
                "((?:(?:public|private|protected|static|final|synchronized)\\s+)*)(?:<[^<>]*>\\s*)?"
                        + "([\\w$][\\w$<>\\[\\],.?\\s]*?)\\s+([\\w$]+)\\s*\\(([^()]*)\\)\\s*(?:throws\\s+[\\w$.,\\s]+)?\\{");
        Matcher mm = mp.matcher(clean);
        mm.region(open + 1, clean.length());
        int depth = 1, pos = open + 1;
        String[] chosen = null, firstAny = null; // {mods, ret, name, params}
        while (mm.find()) {
            for (; pos < mm.start(); pos++) {
                char c = clean.charAt(pos);
                if (c == '{') depth++;
                else if (c == '}') depth--;
            }
            if (depth <= 0) break;
            if (depth != 1) continue;
            String mods = mm.group(1), ret = mm.group(2).trim(), name = mm.group(3);
            if (KEYWORDS.contains(ret) || KEYWORDS.contains(name) || MODIFIERS.contains(ret)) continue;
            String[] sig = {mods, ret, name, mm.group(4)};
            if (firstAny == null) firstAny = sig;
            if (mods.contains("public")) { chosen = sig; break; }
        }
        if (chosen == null) chosen = firstAny;
        if (chosen == null) throw new HarnessException("Couldn't find a method inside `class Solution`.");

        String retType = chosen[1].replaceAll("\\s+", "");
        b.method = chosen[2];
        List<String[]> params = parseParams(chosen[3]);

        StringBuilder sig = new StringBuilder(retType + " " + b.method + "(");
        for (int i = 0; i < params.size(); i++) {
            if (i > 0) sig.append(", ");
            sig.append(params.get(i)[0]).append(' ').append(params.get(i)[1]);
        }
        b.signature = sig.append(')').toString();

        // ---- map inputs to parameters ----
        List<Map.Entry<String, V>> entries = new InputParser(input == null ? "" : input).parseAll();
        V[] args = new V[params.size()];
        boolean mapped = false;
        if (!entries.isEmpty() && entries.stream().allMatch(e -> e.getKey() != null)) {
            Map<String, V> byName = new HashMap<>();
            for (Map.Entry<String, V> e : entries) byName.put(e.getKey(), e.getValue());
            mapped = true;
            for (int i = 0; i < params.size(); i++) {
                V v = byName.get(params.get(i)[1]);
                if (v == null) { mapped = false; break; }
                args[i] = v;
            }
        }
        if (!mapped) {
            if (entries.size() != params.size()) {
                throw new HarnessException("`" + b.signature + "` takes " + params.size() + " input"
                        + (params.size() == 1 ? "" : "s") + " but the Input box has " + entries.size() + ".");
            }
            for (int i = 0; i < params.size(); i++) args[i] = entries.get(i).getValue();
        }

        // ---- ListNode / TreeNode support ----
        boolean usesList = Pattern.compile("\\bListNode\\b").matcher(clean).find();
        boolean usesTree = Pattern.compile("\\bTreeNode\\b").matcher(clean).find();
        if (usesList && !b.userClasses.contains("ListNode")) {
            b.providedListNode = true;
            b.files.put("ListNode.java", """
                    public class ListNode {
                        public int val;
                        public ListNode next;
                        public ListNode() {}
                        public ListNode(int val) { this.val = val; }
                        public ListNode(int val, ListNode next) { this.val = val; this.next = next; }
                    }
                    """);
        }
        if (usesTree && !b.userClasses.contains("TreeNode")) {
            b.providedTreeNode = true;
            b.files.put("TreeNode.java", """
                    public class TreeNode {
                        public int val;
                        public TreeNode left;
                        public TreeNode right;
                        public TreeNode() {}
                        public TreeNode(int val) { this.val = val; }
                        public TreeNode(int val, TreeNode left, TreeNode right) { this.val = val; this.left = left; this.right = right; }
                    }
                    """);
        }

        // ---- DryRunMain.java ----
        StringBuilder m = new StringBuilder();
        int[] line = {1};
        java.util.function.Function<String, Integer> add = s -> { m.append(s).append('\n'); return line[0]++; };
        add.apply("import java.util.*;");
        add.apply("public class DryRunMain {");
        add.apply("  public static void main(String[] __args) {");
        add.apply("    java.io.PrintStream __real = System.out;");
        add.apply("    System.setOut(new java.io.PrintStream(DryRun.OUT, true));");
        add.apply("    String __result;");
        add.apply("    try {");
        StringBuilder callArgs = new StringBuilder();
        for (int i = 0; i < params.size(); i++) {
            String type = params.get(i)[0], name = params.get(i)[1];
            String expr;
            try {
                expr = expr(args[i], type);
            } catch (HarnessException e) {
                throw new HarnessException("Input `" + name + "` (" + type + "): " + e.getMessage());
            }
            int ln = add.apply("      " + type + " " + name + " = " + expr + ";");
            b.lineToParam.put(ln, name);
            if (i > 0) callArgs.append(", ");
            callArgs.append(name);
        }
        add.apply("      Solution __s = new Solution();");
        if (retType.equals("void")) {
            b.callLine = add.apply("      __s." + b.method + "(" + callArgs + ");");
            if (params.isEmpty()) {
                add.apply("      __result = \"(void)\";");
            } else {
                b.resultLabel = params.get(0)[1] + " after the call";
                add.apply("      __result = DryRun.str(" + params.get(0)[1] + ");");
            }
        } else {
            b.callLine = add.apply("      var __r = __s." + b.method + "(" + callArgs + ");");
            add.apply("      __result = DryRun.str(__r);");
        }
        add.apply("    } catch (Throwable __t) {");
        add.apply("      DryRun.finish(__real, null, __t);");
        add.apply("      return;");
        add.apply("    }");
        add.apply("    DryRun.finish(__real, __result, null);");
        add.apply("  }");
        add.apply("}");

        b.files.put("Solution.java", IMPORTS + code);
        b.files.put("DryRunMain.java", m.toString());
        b.files.put("DryRun.java", helperSource(b.userClasses, usesList, usesTree));
        return b;
    }

    // ------------------------------------------------------------------ parameters

    static List<String[]> parseParams(String ps) {
        List<String[]> out = new ArrayList<>();
        ps = ps.trim();
        if (ps.isEmpty()) return out;
        for (String p : splitTop(ps)) {
            p = p.replaceAll("@\\w+(\\([^)]*\\))?", "").replaceAll("\\bfinal\\b", "").trim();
            int k = p.length() - 1;
            while (k >= 0 && Character.isJavaIdentifierPart(p.charAt(k))) k--;
            String name = p.substring(k + 1);
            String type = p.substring(0, k + 1).replaceAll("\\s+", "");
            if (type.endsWith("...")) type = type.substring(0, type.length() - 3) + "[]";
            out.add(new String[]{type, name});
        }
        return out;
    }

    static List<String> splitTop(String s) {
        List<String> parts = new ArrayList<>();
        int depth = 0, st = 0;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '<') depth++;
            else if (c == '>') depth--;
            else if (c == ',' && depth == 0) { parts.add(s.substring(st, i)); st = i + 1; }
        }
        parts.add(s.substring(st));
        return parts;
    }

    // ------------------------------------------------------------------ input values -> Java expressions

    /** A parsed input value: n=number, s=string, b=boolean, z=null, a=array. */
    record V(char kind, String text, List<V> items) {}

    static String expr(V v, String type) throws HarnessException {
        if (type.endsWith("[]")) return "new " + type + " " + arrInit(v, type);
        Matcher lm = Pattern.compile("^(List|ArrayList|LinkedList|Collection|Iterable|Set|HashSet)<(.+)>$").matcher(type);
        if (lm.matches()) {
            String raw = lm.group(1), elem = lm.group(2);
            if (v.kind == 'z') return "null";
            if (v.kind != 'a') throw new HarnessException("expected a list like [1,2,3]");
            String impl = switch (raw) {
                case "LinkedList" -> "LinkedList";
                case "Set", "HashSet" -> "HashSet";
                default -> "ArrayList";
            };
            if (v.items.isEmpty()) return "new " + impl + "<" + elem + ">()";
            StringJoiner j = new StringJoiner(", ");
            for (V x : v.items) j.add(expr(x, elem));
            return "new " + impl + "<" + elem + ">(Arrays.<" + elem + ">asList(" + j + "))";
        }
        if (type.equals("ListNode")) {
            if (v.kind == 'z') return "null";
            if (v.kind != 'a') throw new HarnessException("expected a list like [1,2,3]");
            StringJoiner j = new StringJoiner(",");
            for (V x : v.items) j.add(scalar(x, "int"));
            return "DryRun.list(new int[] {" + j + "})";
        }
        if (type.equals("TreeNode")) {
            if (v.kind == 'z') return "null";
            if (v.kind != 'a') throw new HarnessException("expected level-order like [3,9,20,null,null,15,7]");
            StringJoiner j = new StringJoiner(",");
            for (V x : v.items) j.add(scalar(x, "Integer"));
            return "DryRun.tree(new Integer[] {" + j + "})";
        }
        return scalar(v, type);
    }

    static String arrInit(V v, String type) throws HarnessException {
        if (v.kind != 'a') throw new HarnessException("expected an array like [1,2,3]");
        String elem = type.substring(0, type.length() - 2);
        StringJoiner j = new StringJoiner(", ", "{", "}");
        for (V x : v.items) j.add(elem.endsWith("[]") ? arrInit(x, elem) : expr(x, elem));
        return j.toString();
    }

    static String scalar(V v, String type) throws HarnessException {
        boolean boxed = Character.isUpperCase(type.charAt(0));
        if (v.kind == 'z') {
            if (boxed) return "null";
            throw new HarnessException("null isn't allowed for " + type);
        }
        switch (type) {
            case "int", "Integer", "short", "Short", "byte", "Byte" -> {
                if (v.kind != 'n' || !v.text.matches("[-+]?\\d+")) throw new HarnessException("expected a whole number, got " + show(v));
                String t = v.text.replace("+", "");
                return switch (type) {
                    case "short", "Short" -> "(short) " + t;
                    case "byte", "Byte" -> "(byte) " + t;
                    default -> t;
                };
            }
            case "long", "Long" -> {
                if (v.kind != 'n' || !v.text.matches("[-+]?\\d+")) throw new HarnessException("expected a whole number, got " + show(v));
                return v.text.replace("+", "") + "L";
            }
            case "double", "Double", "float", "Float" -> {
                if (v.kind != 'n') throw new HarnessException("expected a number, got " + show(v));
                String t = v.text.replace("+", "");
                return type.toLowerCase().equals("float") ? t + "f" : t + "d";
            }
            case "boolean", "Boolean" -> {
                if (v.kind != 'b') throw new HarnessException("expected true or false, got " + show(v));
                return v.text;
            }
            case "char", "Character" -> {
                String t = v.kind == 's' || v.kind == 'n' ? v.text : null;
                if (t == null || t.length() != 1) throw new HarnessException("expected a single character like \"a\", got " + show(v));
                return charLit(t.charAt(0));
            }
            case "String", "CharSequence", "Object" -> {
                if (v.kind == 's') return strLit(v.text);
                if (type.equals("Object") && (v.kind == 'n' || v.kind == 'b')) return v.text;
                throw new HarnessException("expected a string like \"abc\", got " + show(v));
            }
            default -> throw new HarnessException("parameter type `" + type + "` isn't supported yet");
        }
    }

    static String show(V v) {
        return switch (v.kind) {
            case 'a' -> "an array";
            case 's' -> "\"" + v.text + "\"";
            default -> v.text;
        };
    }

    static String strLit(String s) {
        StringBuilder sb = new StringBuilder("\"");
        for (char c : s.toCharArray()) sb.append(escapeChar(c, '"'));
        return sb.append('"').toString();
    }

    static String charLit(char c) { return "'" + escapeChar(c, '\'') + "'"; }

    static String escapeChar(char c, char quote) {
        return switch (c) {
            case '\\' -> "\\\\";
            case '\n' -> "\\n";
            case '\t' -> "\\t";
            case '\r' -> "\\r";
            default -> c == quote ? "\\" + c : (c < 0x20 ? String.format("\\u%04x", (int) c) : String.valueOf(c));
        };
    }

    /** Parses `nums = [2,7], target = 9` or one value per line. */
    static final class InputParser {
        final String s;
        int i;

        InputParser(String s) { this.s = s; }

        HarnessException err(String m) { return new HarnessException("Input: " + m + " (at character " + (i + 1) + ")"); }

        List<Map.Entry<String, V>> parseAll() throws HarnessException {
            List<Map.Entry<String, V>> out = new ArrayList<>();
            while (true) {
                skipSep();
                if (i >= s.length()) return out;
                String name = null;
                Matcher nm = Pattern.compile("([A-Za-z_$][\\w$]*)\\s*=(?!=)").matcher(s);
                nm.region(i, s.length());
                if (nm.lookingAt()) { name = nm.group(1); i = nm.end(); }
                out.add(new AbstractMap.SimpleEntry<>(name, value()));
            }
        }

        void skipSep() { while (i < s.length() && (Character.isWhitespace(s.charAt(i)) || s.charAt(i) == ',')) i++; }

        void ws() { while (i < s.length() && Character.isWhitespace(s.charAt(i))) i++; }

        V value() throws HarnessException {
            ws();
            if (i >= s.length()) throw err("expected a value");
            char c = s.charAt(i);
            if (c == '[') {
                i++;
                List<V> items = new ArrayList<>();
                ws();
                if (i < s.length() && s.charAt(i) == ']') { i++; return new V('a', null, items); }
                while (true) {
                    items.add(value());
                    ws();
                    if (i >= s.length()) throw err("missing ]");
                    char d = s.charAt(i++);
                    if (d == ']') return new V('a', null, items);
                    if (d != ',') throw err("expected , or ]");
                }
            }
            if (c == '"' || c == '\'') {
                char q = c;
                i++;
                StringBuilder sb = new StringBuilder();
                while (true) {
                    if (i >= s.length()) throw err("unterminated string");
                    char d = s.charAt(i++);
                    if (d == q) break;
                    if (d == '\\' && i < s.length()) {
                        char e = s.charAt(i++);
                        sb.append(switch (e) { case 'n' -> '\n'; case 't' -> '\t'; case 'r' -> '\r'; default -> e; });
                    } else sb.append(d);
                }
                return new V('s', sb.toString(), null);
            }
            if (s.startsWith("true", i)) { i += 4; return new V('b', "true", null); }
            if (s.startsWith("false", i)) { i += 5; return new V('b', "false", null); }
            if (s.startsWith("null", i)) { i += 4; return new V('z', "null", null); }
            int st = i;
            while (i < s.length() && "+-0123456789.eE".indexOf(s.charAt(i)) >= 0) i++;
            if (st == i) throw err("unexpected '" + c + "'");
            return new V('n', s.substring(st, i), null);
        }
    }

    // ------------------------------------------------------------------ helper class source

    static String helperSource(Set<String> userClasses, boolean list, boolean tree) {
        StringJoiner users = new StringJoiner(", ");
        for (String u : userClasses) users.add(strLit(u));
        StringBuilder sb = new StringBuilder();
        sb.append("""
                import java.util.*;
                public class DryRun {
                  public static final java.io.ByteArrayOutputStream OUT = new java.io.ByteArrayOutputStream();
                """);
        sb.append("  static final String[] USER = {").append(users).append("};\n");
        sb.append("""
                  public static void finish(java.io.PrintStream real, String result, Throwable t) {
                    System.out.flush();
                    real.print("@@DR_OUT@@" + OUT.toString() + "@@DR_END@@");
                    if (t == null) real.print("@@DR_RESULT@@" + result + "@@DR_END@@");
                    else real.print("@@DR_ERROR@@" + userLine(t) + "@@" + t + "@@DR_END@@");
                    real.flush();
                  }
                  static int userLine(Throwable t) {
                    for (StackTraceElement e : t.getStackTrace()) {
                      String c = e.getClassName();
                      int d = c.indexOf('$');
                      String base = d < 0 ? c : c.substring(0, d);
                      for (String u : USER) if (u.equals(base)) return e.getLineNumber();
                    }
                    return -1;
                  }
                  public static String str(Object o) {
                    if (o == null) return "null";
                    if (o instanceof String) return "\\"" + o + "\\"";
                    if (o instanceof Character) return "'" + o + "'";
                    if (o.getClass().isArray()) {
                      int n = java.lang.reflect.Array.getLength(o);
                      StringBuilder sb = new StringBuilder("[");
                      for (int i = 0; i < n; i++) { if (i > 0) sb.append(","); sb.append(str(java.lang.reflect.Array.get(o, i))); }
                      return sb.append("]").toString();
                    }
                    if (o instanceof Collection) {
                      StringBuilder sb = new StringBuilder("[");
                      boolean first = true;
                      for (Object x : (Collection<?>) o) { if (!first) sb.append(","); first = false; sb.append(str(x)); }
                      return sb.append("]").toString();
                    }
                    if (o instanceof Map) {
                      StringBuilder sb = new StringBuilder("{");
                      boolean first = true;
                      for (Map.Entry<?, ?> e : ((Map<?, ?>) o).entrySet()) { if (!first) sb.append(", "); first = false; sb.append(str(e.getKey())).append(": ").append(str(e.getValue())); }
                      return sb.append("}").toString();
                    }
                """);
        if (list) sb.append("""
                    if (o instanceof ListNode) {
                      StringBuilder sb = new StringBuilder("[");
                      ListNode c = (ListNode) o; int guard = 0;
                      while (c != null && guard++ < 1000) { if (guard > 1) sb.append(","); sb.append(c.val); c = c.next; }
                      if (c != null) sb.append(",...(cycle?)");
                      return sb.append("]").toString();
                    }
                """);
        if (tree) sb.append("""
                    if (o instanceof TreeNode) {
                      List<String> out = new ArrayList<>();
                      Deque<TreeNode> q = new ArrayDeque<>();
                      List<TreeNode> level = new ArrayList<>(); level.add((TreeNode) o);
                      int guard = 0;
                      while (!level.isEmpty() && guard++ < 64) {
                        List<TreeNode> next = new ArrayList<>();
                        for (TreeNode t : level) {
                          if (t == null) { out.add("null"); continue; }
                          out.add(String.valueOf(t.val)); next.add(t.left); next.add(t.right);
                        }
                        level = next;
                        if (level.stream().allMatch(Objects::isNull)) break;
                      }
                      while (!out.isEmpty() && out.get(out.size() - 1).equals("null")) out.remove(out.size() - 1);
                      return "[" + String.join(",", out) + "]";
                    }
                """);
        sb.append("""
                    return String.valueOf(o);
                  }
                """);
        if (list) sb.append("""
                  public static ListNode list(int[] a) {
                    ListNode dummy = new ListNode(0), c = dummy;
                    for (int x : a) { c.next = new ListNode(x); c = c.next; }
                    return dummy.next;
                  }
                """);
        if (tree) sb.append("""
                  public static TreeNode tree(Integer[] a) {
                    if (a.length == 0 || a[0] == null) return null;
                    TreeNode root = new TreeNode(a[0]);
                    Deque<TreeNode> q = new ArrayDeque<>();
                    q.add(root);
                    int i = 1;
                    while (!q.isEmpty() && i < a.length) {
                      TreeNode n = q.poll();
                      if (i < a.length && a[i] != null) { n.left = new TreeNode(a[i]); q.add(n.left); }
                      i++;
                      if (i < a.length && a[i] != null) { n.right = new TreeNode(a[i]); q.add(n.right); }
                      i++;
                    }
                    return root;
                  }
                """);
        sb.append("}\n");
        return sb.toString();
    }

    // ------------------------------------------------------------------ text utils

    /** Replaces comment and string/char literal contents with spaces, keeping newlines and length. */
    static String blankOut(String src) {
        char[] c = src.toCharArray();
        int i = 0, n = c.length;
        while (i < n) {
            if (c[i] == '/' && i + 1 < n && c[i + 1] == '/') {
                while (i < n && c[i] != '\n') c[i++] = ' ';
            } else if (c[i] == '/' && i + 1 < n && c[i + 1] == '*') {
                c[i++] = ' '; c[i++] = ' ';
                while (i < n && !(c[i] == '*' && i + 1 < n && c[i + 1] == '/')) { if (c[i] != '\n') c[i] = ' '; i++; }
                if (i < n) { c[i++] = ' '; if (i < n) c[i++] = ' '; }
            } else if (c[i] == '"' || c[i] == '\'') {
                char q = c[i++];
                while (i < n && c[i] != q && c[i] != '\n') {
                    if (c[i] == '\\' && i + 1 < n) { c[i++] = ' '; }
                    c[i++] = ' ';
                }
                i++;
            } else {
                i++;
            }
        }
        return new String(c);
    }

    static String blankRange(String s, int from, int to) {
        StringBuilder sb = new StringBuilder(s);
        for (int i = from; i < to; i++) if (sb.charAt(i) != '\n') sb.setCharAt(i, ' ');
        return sb.toString();
    }
}
