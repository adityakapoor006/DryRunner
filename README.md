# DryRunner

Paste a LeetCode-style Java `Solution`, give it an input, press **Execute**, and step through the run
line by line. Arrays show pointer arrows, DP tables show as grids, HashMaps as tables, and linked lists and
trees are drawn as diagrams, along with a live call stack and console.

## Run it

Needs only a JDK 17+ (no Maven, Gradle or npm).

```bash
./run.sh
```

This opens http://localhost:7070. Use `PORT=8080 ./run.sh` for another port and `NO_OPEN=1` to skip opening the browser.

## Using it

- Paste your whole `class Solution { ... }`. DryRunner calls the first `public` method.
- Input: LeetCode example style `nums = [2,7,11,15], target = 9`, or one value per line.
  Supported parameter types: primitives and their boxes, `String`, `char`, arrays of any depth
  (`int[][]`, `char[][]` from `[["1","0"]]`), `List<…>` / `Set<…>`, `ListNode` (`[1,2,3]`) and
  `TreeNode` (level order, `[3,9,20,null,null,15,7]`). `ListNode`/`TreeNode` are provided if you
  don't define them.
- Your own helper classes: write them in the editor next to `Solution` (top level or `static`
  inside it) and use them freely.
  - A class with a `next` field of its own type is built from `[1,2,3]` as a chain (a `prev` field
    is filled in too). One with `left`/`right` fields is built from level order, like `TreeNode`.
    The value goes in `val`, or `value`/`data`/`key`/..., or the first number or string field.
  - Anything else can be written as Java: an input value starting with `new` is passed through,
    e.g. `p = new Pair(3, 4)` or `intervals = [new Interval(1, 3), new Interval(2, 6)]`.
  - Returned objects without a `toString()` print their fields, e.g. `Pair{a=2, b=1}`.
- Keys: `⌘/Ctrl+Enter` executes, `←`/`→` step, `Space` plays or pauses, `Home`/`End` jump.
  Click a call-stack frame to inspect a caller's variables.
- **Iterations** (button above the visualization): one card per pass of a loop, showing the
  variables and data structures at the end of that pass, with what changed in the pass highlighted.
  Variables declared inside the loop body (in italics) keep their last value from the pass. With
  several loops, pick one from the dropdown; for nested loops the inner one gives a card per inner
  pass. Click a card to open that step. Loops written on a single line can't be split.
- Each step means **"about to run this line"**: the state shown is what that line will act on.
- Up to 3,000 steps are recorded. After that the program runs to completion untraced, and a likely
  infinite loop is stopped.

## How it works

```
web/ (vanilla JS UI)  ──POST /api/run──▶  dryrunner.Server (JDK HttpServer, 127.0.0.1 only)
                                            │
                                            ├─ Harness   builds DryRunMain.java (parses inputs, calls your method)
                                            ├─ Runner    javac -g (debug info → local variable names)
                                            └─ Tracer    launches a 2nd JVM under JDI, steps through *your*
                                                         classes only (java.* excluded), snapshots each step:
                                                         line, call stack, locals, reachable heap, stdout
```

- The tracer steps by bytecode and collapses that back into line steps, so loops written on one line
  still show every iteration.
- JDK collections (`ArrayList`, `HashMap`, `TreeMap`, `HashSet`, `ArrayDeque`, `PriorityQueue`,
  `LinkedList`, `Stack`, `List.of`, …) are unpacked from their internal fields into plain lists and maps.
- The frontend chooses each visual from the data's shape: a 1D sequence, a matrix, a map, a set,
  an object with `next` (linked list) or with `left`/`right` (tree).

The trace JSON format is language-neutral, so C++, Python and C# can be added later as new tracers
(through the Debug Adapter Protocol) without changing the UI.
