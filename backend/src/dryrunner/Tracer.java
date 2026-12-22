package dryrunner;

import com.sun.jdi.*;
import com.sun.jdi.connect.Connector;
import com.sun.jdi.connect.LaunchingConnector;
import com.sun.jdi.event.*;
import com.sun.jdi.request.*;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Launches the compiled program in a second JVM under JDI, single-steps through user code only,
 * and records a snapshot (line, call stack, locals, reachable heap, stdout length) at every step.
 */
final class Tracer {
    static final int MAX_OBJECTS = 1500, MAX_ITEMS = 300, MAX_FRAMES = 40;
    static final String[] SYSTEM_EXCLUDES = {"java.*", "javax.*", "jdk.*", "sun.*", "com.sun.*",
            "DryRunMain", "DryRunMain$*", "DryRun", "DryRun$*"};
    static final Map<String, String> BOXED = Map.of(
            "java.lang.Integer", "Integer", "java.lang.Long", "Long", "java.lang.Double", "Double",
            "java.lang.Float", "Float", "java.lang.Short", "Short", "java.lang.Byte", "Byte",
            "java.lang.Character", "Character", "java.lang.Boolean", "Boolean");
    static final Set<String> PRIMITIVE_NAMES = Set.of("int", "long", "double", "float", "short", "byte",
            "char", "boolean", "java.lang.String");

    private final Path classDir;
    private final Harness.Built built;
    private final int maxSteps;
    private final long timeoutMs;
    private final List<String> excludes = new ArrayList<>();

    private VirtualMachine vm;
    private EventRequestManager erm;
    private BreakpointRequest bpReq;
    private StepRequest stepReq;
    private MethodExitRequest exitReq;
    private volatile long deadline;
    private volatile boolean timedOut;
    private boolean truncated;

    private final List<Map<String, Object>> steps = new ArrayList<>();
    private ClassType helperType;
    private Field outField;
    private final StringBuilder liveOut = new StringBuilder();
    private int outCount;
    private final Map<String, ReferenceType> userTypes = new LinkedHashMap<>();
    private final Map<ReferenceType, Boolean> hasInstanceFields = new HashMap<>();

    Tracer(Path classDir, Harness.Built built, int maxSteps, long timeoutMs) {
        this.classDir = classDir;
        this.built = built;
        this.maxSteps = maxSteps;
        this.timeoutMs = timeoutMs;
        excludes.addAll(Arrays.asList(SYSTEM_EXCLUDES));
        if (built.providedListNode) excludes.add("ListNode");
        if (built.providedTreeNode) excludes.add("TreeNode");
    }

    Map<String, Object> run() throws Exception {
        LaunchingConnector lc = Bootstrap.virtualMachineManager().defaultConnector();
        Map<String, Connector.Argument> a = lc.defaultArguments();
        a.get("main").setValue("DryRunMain");
        a.get("options").setValue("-cp " + classDir.toAbsolutePath()
                + " -Xss64m -Dfile.encoding=UTF-8 -XX:TieredStopAtLevel=1 -Xshare:auto");
        vm = lc.launch(a);
        Process proc = vm.process();
        ByteArrayOutputStream so = new ByteArrayOutputStream(), se = new ByteArrayOutputStream();
        Thread p1 = pump(proc.getInputStream(), so), p2 = pump(proc.getErrorStream(), se);

        deadline = System.currentTimeMillis() + timeoutMs;
        Thread dog = new Thread(() -> {
            while (true) {
                try { Thread.sleep(50); } catch (InterruptedException e) { return; }
                if (System.currentTimeMillis() > deadline) {
                    timedOut = true;
                    try { vm.exit(1); } catch (Exception ignored) {}
                    proc.destroyForcibly();
                    return;
                }
            }
        }, "dryrunner-watchdog");
        dog.setDaemon(true);
        dog.start();

        erm = vm.eventRequestManager();
        ClassPrepareRequest cpr = erm.createClassPrepareRequest();
        cpr.addClassFilter("DryRunMain");
        cpr.setSuspendPolicy(EventRequest.SUSPEND_ALL);
        cpr.enable();
        vm.resume();

        String internalError = null;
        EventQueue q = vm.eventQueue();
        outer:
        while (true) {
            EventSet es;
            try { es = q.remove(); } catch (VMDisconnectedException | InterruptedException e) { break; }
            for (Event ev : es) {
                if (ev instanceof VMDisconnectEvent) break outer;
                try {
                    handle(ev);
                } catch (VMDisconnectedException e) {
                    break outer;
                } catch (Exception e) {
                    if (internalError == null) internalError = e.toString();
                }
            }
            try { es.resume(); } catch (VMDisconnectedException e) { break; }
        }
        dog.interrupt();
        if (!proc.waitFor(3, TimeUnit.SECONDS)) proc.destroyForcibly();
        p1.join(2000);
        p2.join(2000);

        String stdoutRaw = so.toString(StandardCharsets.UTF_8);
        String stderrRaw = se.toString(StandardCharsets.UTF_8);
        Map<String, Object> res = new LinkedHashMap<>();
        res.put("ok", true);
        res.put("method", built.method);
        res.put("signature", built.signature);
        res.put("resultLabel", built.resultLabel);
        res.put("steps", steps);
        res.put("truncated", truncated);
        res.put("maxSteps", maxSteps);
        res.put("timedOut", timedOut);

        Matcher mo = Pattern.compile("@@DR_OUT@@(.*?)@@DR_END@@", Pattern.DOTALL).matcher(stdoutRaw);
        res.put("stdout", mo.find() ? mo.group(1) : liveOut.toString());
        Matcher mr = Pattern.compile("@@DR_RESULT@@(.*?)@@DR_END@@", Pattern.DOTALL).matcher(stdoutRaw);
        Matcher me = Pattern.compile("@@DR_ERROR@@(-?\\d+)@@(.*?)@@DR_END@@", Pattern.DOTALL).matcher(stdoutRaw);
        if (mr.find()) {
            res.put("result", mr.group(1));
        } else if (me.find()) {
            res.put("error", Map.of("line", Integer.parseInt(me.group(1)), "message", me.group(2)));
        } else if (timedOut && truncated) {
            res.put("error", Map.of("line", -1, "message",
                    "Still running after " + maxSteps + " steps, so it was stopped. Likely an infinite loop."));
        } else if (timedOut) {
            res.put("error", Map.of("line", -1, "message",
                    "Timed out after " + (timeoutMs / 1000) + "s. Is there an infinite loop?"));
        } else {
            String msg = stderrRaw.isBlank() ? "The program exited without finishing (did it call System.exit?)" : stderrRaw.trim();
            res.put("error", Map.of("line", -1, "message", msg));
        }
        if (internalError != null) res.put("internalWarning", internalError);
        return res;
    }

    private static Thread pump(InputStream in, ByteArrayOutputStream out) {
        Thread t = new Thread(() -> {
            byte[] buf = new byte[8192];
            try {
                int n;
                while ((n = in.read(buf)) > 0) synchronized (out) { out.write(buf, 0, n); }
            } catch (Exception ignored) {}
        }, "dryrunner-pump");
        t.setDaemon(true);
        t.start();
        return t;
    }

    // ------------------------------------------------------------------ events

    private void handle(Event ev) throws Exception {
        if (ev instanceof ClassPrepareEvent cpe) {
            List<Location> locs = cpe.referenceType().locationsOfLine(built.callLine);
            if (locs.isEmpty()) throw new IllegalStateException("No location for harness call line");
            bpReq = erm.createBreakpointRequest(locs.get(0));
            bpReq.setSuspendPolicy(EventRequest.SUSPEND_ALL);
            bpReq.enable();
        } else if (ev instanceof BreakpointEvent be) {
            bpReq.disable();
            ThreadReference th = be.thread();
            List<ReferenceType> helpers = vm.classesByName("DryRun");
            if (!helpers.isEmpty()) {
                helperType = (ClassType) helpers.get(0);
                outField = helperType.fieldByName("OUT");
            }
            // Instruction-level stepping, so a loop that lives on one line still yields one step per iteration.
            // onInstruction() collapses instructions back into "about to run line N" steps.
            stepReq = erm.createStepRequest(th, StepRequest.STEP_MIN, StepRequest.STEP_INTO);
            for (String ex : excludes) stepReq.addClassExclusionFilter(ex);
            stepReq.setSuspendPolicy(EventRequest.SUSPEND_ALL);
            stepReq.enable();
            exitReq = erm.createMethodExitRequest();
            exitReq.addThreadFilter(th);
            for (String ex : excludes) exitReq.addClassExclusionFilter(ex);
            exitReq.setSuspendPolicy(EventRequest.SUSPEND_ALL);
            exitReq.enable();
        } else if (ev instanceof StepEvent se) {
            Location loc = se.location();
            if (!isUserLocation(loc)) return;
            Method m = loc.method();
            if (m.isSynthetic() && !m.name().startsWith("lambda$")) return;
            if (isNewLineVisit(m, loc)) record(se.thread(), loc, "line", null);
        } else if (ev instanceof MethodExitEvent mx) {
            Method m = mx.method();
            Location loc = mx.location();
            if (!isUserLocation(loc)) return;
            lastMethod = null; // the caller resuming mid-line counts as a new step
            if (m.isConstructor() || m.isStaticInitializer() || "void".equals(m.returnTypeName())) return;
            record(mx.thread(), loc, "return", mx.returnValue());
        }
    }

    private Method lastMethod;
    private int lastLine = -1;
    private final Set<Long> visitedSinceStep = new HashSet<>();

    /**
     * A step is "about to run line N": record when we enter a different method or line, or when the same line
     * re-executes an instruction already seen since the last step (a loop iterating on a single line).
     */
    private boolean isNewLineVisit(Method m, Location loc) {
        long pc = loc.codeIndex();
        boolean fresh = !m.equals(lastMethod) || loc.lineNumber() != lastLine || visitedSinceStep.contains(pc);
        if (fresh) {
            lastMethod = m;
            lastLine = loc.lineNumber();
            visitedSinceStep.clear();
        }
        visitedSinceStep.add(pc);
        return fresh;
    }

    private boolean isUserLocation(Location loc) {
        return loc.lineNumber() > 0 && isUserType(loc.declaringType().name());
    }

    private boolean isUserType(String name) {
        if (name.contains("$$")) return false; // lambda proxies / hidden classes
        int d = name.indexOf('$');
        String base = d < 0 ? name : name.substring(0, d);
        if (base.contains(".")) return false;
        return built.userClasses.contains(base);
    }

    private void record(ThreadReference th, Location loc, String kind, Value ret) throws Exception {
        if (steps.size() >= maxSteps) {
            if (!truncated) {
                truncated = true;
                erm.deleteEventRequest(stepReq);
                erm.deleteEventRequest(exitReq);
                // let the program finish untraced, but don't wait long on an infinite loop
                deadline = Math.min(deadline, System.currentTimeMillis() + 3000);
            }
            return;
        }
        steps.add(snapshot(th, loc, kind, ret));
    }

    // ------------------------------------------------------------------ snapshots

    private Map<String, Object> snapshot(ThreadReference th, Location loc, String kind, Value ret) throws Exception {
        Ctx c = new Ctx();
        List<Object> frames = new ArrayList<>();
        int userFrames = 0;
        for (StackFrame f : th.frames()) {
            Location l = f.location();
            if (!isUserType(l.declaringType().name())) continue;
            userFrames++;
            if (frames.size() >= MAX_FRAMES) continue;
            Map<String, Object> fr = new LinkedHashMap<>();
            Method m = l.method();
            fr.put("method", m.name().startsWith("lambda$") ? "lambda" : m.name());
            fr.put("cls", simpleType(l.declaringType().name()));
            fr.put("line", l.lineNumber());
            List<Object> argNames = new ArrayList<>();
            try { for (LocalVariable lv : m.arguments()) argNames.add(lv.name()); } catch (AbsentInformationException ignored) {}
            fr.put("args", argNames);
            List<Object> vars = new ArrayList<>();
            try {
                List<LocalVariable> vs = f.visibleVariables();
                Map<LocalVariable, Value> vals = f.getValues(vs);
                for (LocalVariable lv : vs) vars.add(m("n", lv.name(), "v", c.enc(vals.get(lv))));
            } catch (AbsentInformationException ignored) {}
            fr.put("vars", vars);
            ObjectReference self = f.thisObject();
            if (self != null && instanceFields(self.referenceType())) fr.put("this", c.enc(self));
            frames.add(fr);
        }

        List<Object> statics = new ArrayList<>();
        for (String name : built.userClasses) {
            ReferenceType rt = userTypes.get(name);
            if (rt == null) {
                List<ReferenceType> l = vm.classesByName(name);
                if (l.isEmpty()) continue;
                rt = l.get(0);
                userTypes.put(name, rt);
            }
            if (!rt.isPrepared()) continue;
            List<Field> fs = new ArrayList<>();
            for (Field f : rt.fields()) {
                if (!f.isStatic() || f.isSynthetic() || f.isEnumConstant()) continue;
                if (f.isFinal() && PRIMITIVE_NAMES.contains(f.typeName())) continue;
                fs.add(f);
            }
            if (fs.isEmpty()) continue;
            Map<Field, Value> vals = rt.getValues(fs);
            for (Field f : fs) statics.add(m("n", simpleType(name) + "." + f.name(), "v", c.enc(vals.get(f))));
        }

        readOut();
        Map<String, Object> step = new LinkedHashMap<>();
        step.put("kind", kind);
        step.put("line", loc.lineNumber());
        step.put("method", loc.method().name().startsWith("lambda$") ? "lambda" : loc.method().name());
        step.put("frames", frames);
        step.put("framesTotal", userFrames);
        if (!statics.isEmpty()) step.put("statics", statics);
        if (ret != null || "return".equals(kind)) step.put("ret", c.enc(ret));
        step.put("heap", c.heap);
        step.put("out", liveOut.length());
        return step;
    }

    private boolean instanceFields(ReferenceType rt) {
        return hasInstanceFields.computeIfAbsent(rt, t -> {
            for (Field f : t.allFields()) if (!f.isStatic() && !f.isSynthetic()) return true;
            return false;
        });
    }

    /** Reads new bytes written to DryRun.OUT (the redirected System.out) so console output lines up with steps. */
    private void readOut() {
        if (helperType == null || outField == null) return;
        try {
            ObjectReference baos = (ObjectReference) helperType.getValue(outField);
            ReferenceType bt = baos.referenceType();
            int count = ((IntegerValue) baos.getValue(bt.fieldByName("count"))).value();
            if (count > outCount) {
                ArrayReference buf = (ArrayReference) baos.getValue(bt.fieldByName("buf"));
                List<Value> vals = buf.getValues(outCount, count - outCount);
                byte[] bytes = new byte[vals.size()];
                for (int i = 0; i < bytes.length; i++) bytes[i] = ((ByteValue) vals.get(i)).value();
                liveOut.append(new String(bytes, StandardCharsets.UTF_8));
                outCount = count;
            }
        } catch (Exception ignored) {}
    }

    // ------------------------------------------------------------------ value encoding

    static Map<String, Object> m(Object... kv) {
        Map<String, Object> map = new LinkedHashMap<>();
        for (int i = 0; i < kv.length; i += 2) map.put((String) kv[i], kv[i + 1]);
        return map;
    }

    static String simpleType(String tn) {
        String arr = "";
        while (tn.endsWith("[]")) { arr += "[]"; tn = tn.substring(0, tn.length() - 2); }
        int dot = tn.lastIndexOf('.');
        if (dot >= 0) tn = tn.substring(dot + 1);
        int dollar = tn.lastIndexOf('$');
        if (dollar >= 0 && dollar + 1 < tn.length() && !Character.isDigit(tn.charAt(dollar + 1))) tn = tn.substring(dollar + 1);
        return tn + arr;
    }

    /** Per-snapshot encoder: turns JDI values into JSON-able maps; objects go into a shared heap by id. */
    private final class Ctx {
        final Map<String, Object> heap = new LinkedHashMap<>();
        int count;

        Object enc(Value v) {
            if (v == null) return m("k", "null");
            if (v instanceof PrimitiveValue pv) return prim(pv);
            if (v instanceof StringReference s) return m("k", "s", "v", s.value());
            if (!(v instanceof ObjectReference o)) return m("k", "null");
            String tn = o.referenceType().name();
            String boxed = BOXED.get(tn);
            if (boxed != null) {
                Value inner = get(o, "value");
                Map<String, Object> r = inner instanceof PrimitiveValue pv ? prim(pv) : m("k", "null");
                r.put("t", boxed);
                return r;
            }
            if (tn.equals("java.lang.StringBuilder") || tn.equals("java.lang.StringBuffer")) {
                return m("k", "s", "t", simpleType(tn), "v", builderText(o));
            }
            String id = Long.toString(o.uniqueID());
            if (!heap.containsKey(id)) {
                if (count >= MAX_OBJECTS) return m("k", "r", "id", id, "cut", true);
                count++;
                heap.put(id, null); // placeholder: handles cycles
                heap.put(id, build(o, tn));
            }
            return m("k", "r", "id", id);
        }

        Map<String, Object> prim(PrimitiveValue pv) {
            Object val;
            String t;
            if (pv instanceof IntegerValue x) { t = "int"; val = x.value(); }
            else if (pv instanceof LongValue x) {
                t = "long";
                long l = x.value();
                val = Math.abs(l) > (1L << 53) ? Long.toString(l) : (Object) l;
            }
            else if (pv instanceof BooleanValue x) { t = "boolean"; val = x.value(); }
            else if (pv instanceof CharValue x) { t = "char"; val = String.valueOf(x.value()); }
            else if (pv instanceof DoubleValue x) { t = "double"; val = x.value(); }
            else if (pv instanceof FloatValue x) { t = "float"; val = x.value(); }
            else if (pv instanceof ShortValue x) { t = "short"; val = (int) x.value(); }
            else if (pv instanceof ByteValue x) { t = "byte"; val = (int) x.value(); }
            else { t = "?"; val = pv.toString(); }
            return m("k", "p", "t", t, "v", val);
        }

        Value get(ObjectReference o, String field) {
            Field f = o.referenceType().fieldByName(field);
            return f == null ? null : o.getValue(f);
        }

        int intOf(Value v) { return v instanceof IntegerValue iv ? iv.value() : 0; }

        List<Object> encAll(ArrayReference arr, int from, int n) {
            List<Object> items = new ArrayList<>();
            if (arr == null || n <= 0) return items;
            n = Math.min(Math.min(n, MAX_ITEMS), arr.length() - from);
            if (n <= 0) return items;
            for (Value x : arr.getValues(from, n)) items.add(enc(x));
            return items;
        }

        Object val(ObjectReference entry, boolean keysOnly) { return keysOnly ? null : enc(get(entry, "value")); }

        Map<String, Object> seq(String kind, String tn, List<Object> items, int size) {
            return m("kind", kind, "type", simpleType(tn), "size", size, "items", items);
        }

        Map<String, Object> build(ObjectReference o, String tn) {
            if (o instanceof ArrayReference ar) {
                int len = ar.length();
                return m("kind", "array", "type", simpleType(tn), "len", len, "items", encAll(ar, 0, len));
            }
            switch (tn) {
                case "java.util.ArrayList": {
                    int size = intOf(get(o, "size"));
                    return seq("list", tn, encAll((ArrayReference) get(o, "elementData"), 0, size), size);
                }
                case "java.util.Vector":
                case "java.util.Stack": {
                    int size = intOf(get(o, "elementCount"));
                    return seq("list", tn, encAll((ArrayReference) get(o, "elementData"), 0, size), size);
                }
                case "java.util.LinkedList": {
                    List<Object> items = new ArrayList<>();
                    Value node = get(o, "first");
                    while (node instanceof ObjectReference n && items.size() < MAX_ITEMS) {
                        items.add(enc(get(n, "item")));
                        node = get(n, "next");
                    }
                    return seq("list", tn, items, intOf(get(o, "size")));
                }
                case "java.util.ArrayDeque": {
                    ArrayReference els = (ArrayReference) get(o, "elements");
                    int head = intOf(get(o, "head")), tail = intOf(get(o, "tail"));
                    List<Object> items = new ArrayList<>();
                    int size = 0;
                    if (els != null && els.length() > 0) {
                        int cap = els.length();
                        List<Value> all = els.getValues();
                        for (int i = head; i != tail && size < cap; i = (i + 1) % cap) {
                            if (items.size() < MAX_ITEMS) items.add(enc(all.get(i)));
                            size++;
                        }
                    }
                    return seq("list", tn, items, size);
                }
                case "java.util.PriorityQueue": {
                    int size = intOf(get(o, "size"));
                    return seq("list", tn, encAll((ArrayReference) get(o, "queue"), 0, size), size);
                }
                case "java.util.HashMap":
                case "java.util.LinkedHashMap":
                case "java.util.TreeMap":
                    return m("kind", "map", "type", simpleType(tn), "entries", mapEntries(o));
                case "java.util.HashSet":
                case "java.util.LinkedHashSet":
                case "java.util.TreeSet": {
                    Value inner = get(o, tn.equals("java.util.TreeSet") ? "m" : "map");
                    List<Object> items = new ArrayList<>();
                    if (inner instanceof ObjectReference im) for (Object[] e : mapPairs(im, true)) items.add(e[0]);
                    return seq("set", tn, items, items.size());
                }
                case "java.util.Arrays$ArrayList": {
                    ArrayReference arr = (ArrayReference) get(o, "a");
                    int len = arr == null ? 0 : arr.length();
                    return seq("list", "List", encAll(arr, 0, len), len);
                }
                case "java.util.ImmutableCollections$ListN": {
                    ArrayReference arr = (ArrayReference) get(o, "elements");
                    int len = arr == null ? 0 : arr.length();
                    return seq("list", "List", encAll(arr, 0, len), len);
                }
                case "java.util.ImmutableCollections$List12":
                case "java.util.ImmutableCollections$Set12": {
                    List<Object> items = new ArrayList<>();
                    for (String f : new String[]{"e0", "e1"}) {
                        Value x = get(o, f);
                        if (x instanceof ObjectReference xr && xr.referenceType().name().equals("java.lang.Object")) continue;
                        if (x != null) items.add(enc(x));
                    }
                    return seq(tn.endsWith("List12") ? "list" : "set", tn.endsWith("List12") ? "List" : "Set", items, items.size());
                }
                case "java.util.ImmutableCollections$SetN": {
                    List<Object> items = new ArrayList<>();
                    ArrayReference arr = (ArrayReference) get(o, "elements");
                    if (arr != null) for (Value x : arr.getValues()) if (x != null && items.size() < MAX_ITEMS) items.add(enc(x));
                    return seq("set", "Set", items, items.size());
                }
                default:
                    break;
            }
            if (tn.startsWith("java.") || tn.startsWith("javax.") || tn.startsWith("jdk.") || tn.startsWith("sun.")) {
                return m("kind", "object", "type", simpleType(tn), "opaque", true, "fields", new LinkedHashMap<>());
            }
            List<Field> fs = new ArrayList<>();
            for (Field f : o.referenceType().allFields()) if (!f.isStatic() && !f.isSynthetic()) fs.add(f);
            Map<Field, Value> vals = o.getValues(fs);
            Map<String, Object> fields = new LinkedHashMap<>();
            for (Field f : fs) fields.put(f.name(), enc(vals.get(f)));
            return m("kind", "object", "type", simpleType(tn), "fields", fields);
        }

        List<Object> mapEntries(ObjectReference map) {
            List<Object> out = new ArrayList<>();
            for (Object[] e : mapPairs(map, false)) out.add(List.of(e[0], e[1]));
            return out;
        }

        /** Encoded [key, value] pairs of a HashMap / LinkedHashMap / TreeMap in iteration order (value null if keysOnly). */
        List<Object[]> mapPairs(ObjectReference map, boolean keysOnly) {
            List<Object[]> out = new ArrayList<>();
            String tn = map.referenceType().name();
            if (tn.equals("java.util.TreeMap")) {
                Deque<ObjectReference> st = new ArrayDeque<>();
                Value cur = get(map, "root");
                while ((cur instanceof ObjectReference || !st.isEmpty()) && out.size() < MAX_ITEMS) {
                    while (cur instanceof ObjectReference c) { st.push(c); cur = get(c, "left"); }
                    ObjectReference n = st.pop();
                    out.add(new Object[]{enc(get(n, "key")), val(n, keysOnly)});
                    cur = get(n, "right");
                }
                return out;
            }
            if (map.referenceType().fieldByName("head") != null) { // LinkedHashMap: insertion order
                Value n = get(map, "head");
                while (n instanceof ObjectReference e && out.size() < MAX_ITEMS) {
                    out.add(new Object[]{enc(get(e, "key")), val(e, keysOnly)});
                    n = get(e, "after");
                }
                return out;
            }
            Value tv = get(map, "table");
            if (!(tv instanceof ArrayReference table)) return out;
            for (Value bucket : table.getValues()) {
                Value n = bucket;
                while (n instanceof ObjectReference e && out.size() < MAX_ITEMS) {
                    out.add(new Object[]{enc(get(e, "key")), val(e, keysOnly)});
                    n = get(e, "next");
                }
            }
            return out;
        }

        String builderText(ObjectReference sb) {
            try {
                int count = intOf(get(sb, "count"));
                Value coderV = get(sb, "coder");
                int coder = coderV instanceof ByteValue bv ? bv.value() : 0;
                ArrayReference arr = (ArrayReference) get(sb, "value");
                if (arr == null || count == 0) return "";
                int nBytes = Math.min(arr.length(), coder == 0 ? count : count * 2);
                List<Value> vals = arr.getValues(0, nBytes);
                byte[] b = new byte[vals.size()];
                for (int i = 0; i < b.length; i++) b[i] = ((ByteValue) vals.get(i)).value();
                return coder == 0 ? new String(b, StandardCharsets.ISO_8859_1) : new String(b, StandardCharsets.UTF_16LE);
            } catch (Exception e) {
                return "?";
            }
        }
    }
}
