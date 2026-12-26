// Built-in sample problems. Each one exercises a different visual.
window.SAMPLES = [
  {
    name: "Two Sum (HashMap)",
    input: "nums = [2,7,11,15], target = 18",
    code: `class Solution {
    public int[] twoSum(int[] nums, int target) {
        Map<Integer, Integer> seen = new HashMap<>();
        for (int i = 0; i < nums.length; i++) {
            int need = target - nums[i];
            if (seen.containsKey(need)) {
                return new int[] { seen.get(need), i };
            }
            seen.put(nums[i], i);
        }
        return new int[0];
    }
}
`,
  },
  {
    name: "Binary Search (pointers)",
    input: "nums = [-1,0,3,5,9,12,15,20], target = 15",
    code: `class Solution {
    public int search(int[] nums, int target) {
        int lo = 0, hi = nums.length - 1;
        while (lo <= hi) {
            int mid = lo + (hi - lo) / 2;
            if (nums[mid] == target) return mid;
            if (nums[mid] < target) lo = mid + 1;
            else hi = mid - 1;
        }
        return -1;
    }
}
`,
  },
  {
    name: "Move Zeroes (in-place, void)",
    input: "nums = [0,1,0,3,12]",
    code: `class Solution {
    public void moveZeroes(int[] nums) {
        int write = 0;
        for (int read = 0; read < nums.length; read++) {
            if (nums[read] != 0) {
                int tmp = nums[write];
                nums[write] = nums[read];
                nums[read] = tmp;
                write++;
            }
        }
    }
}
`,
  },
  {
    name: "Reverse Linked List",
    input: "head = [1,2,3,4,5]",
    code: `/**
 * Definition for singly-linked list.
 * public class ListNode {
 *     int val;
 *     ListNode next;
 *     ListNode(int x) { val = x; }
 * }
 */
class Solution {
    public ListNode reverseList(ListNode head) {
        ListNode prev = null, curr = head;
        while (curr != null) {
            ListNode next = curr.next;
            curr.next = prev;
            prev = curr;
            curr = next;
        }
        return prev;
    }
}
`,
  },
  {
    name: "Middle of the Linked List (slow/fast)",
    input: "head = [1,2,3,4,5,6]",
    code: `/**
 * Definition for singly-linked list.
 * public class ListNode {
 *     int val;
 *     ListNode next;
 *     ListNode() {}
 *     ListNode(int val) { this.val = val; }
 *     ListNode(int val, ListNode next) { this.val = val; this.next = next; }
 * }
 */
class Solution {
    public ListNode middleNode(ListNode head) {
        ListNode slow = head, fast = head;
        while (fast != null && fast.next != null) {
            slow = slow.next;
            fast = fast.next.next;
        }
        return slow;
    }
}
`,
  },
  {
    name: "Max Depth of Binary Tree (recursion)",
    input: "root = [3,9,20,null,null,15,7]",
    code: `/**
 * Definition for a binary tree node.
 * public class TreeNode {
 *     int val;
 *     TreeNode left;
 *     TreeNode right;
 * }
 */
class Solution {
    public int maxDepth(TreeNode root) {
        if (root == null) return 0;
        int left = maxDepth(root.left);
        int right = maxDepth(root.right);
        return 1 + Math.max(left, right);
    }
}
`,
  },
  {
    name: "Unique Paths (2D DP)",
    input: "m = 3, n = 4",
    code: `class Solution {
    public int uniquePaths(int m, int n) {
        int[][] dp = new int[m][n];
        for (int i = 0; i < m; i++) {
            for (int j = 0; j < n; j++) {
                if (i == 0 || j == 0) dp[i][j] = 1;
                else dp[i][j] = dp[i - 1][j] + dp[i][j - 1];
            }
        }
        return dp[m - 1][n - 1];
    }
}
`,
  },
  {
    name: "Valid Parentheses (stack)",
    input: 's = "{[()]}()"',
    code: `class Solution {
    public boolean isValid(String s) {
        Deque<Character> stack = new ArrayDeque<>();
        for (char c : s.toCharArray()) {
            if (c == '(' || c == '[' || c == '{') {
                stack.push(c);
            } else {
                if (stack.isEmpty()) return false;
                char open = stack.pop();
                if (c == ')' && open != '(') return false;
                if (c == ']' && open != '[') return false;
                if (c == '}' && open != '{') return false;
            }
        }
        return stack.isEmpty();
    }
}
`,
  },
  {
    name: "Climbing Stairs (memo recursion)",
    input: "n = 5",
    code: `class Solution {
    int[] memo;

    public int climbStairs(int n) {
        memo = new int[n + 1];
        return ways(n);
    }

    private int ways(int n) {
        if (n <= 2) return n;
        if (memo[n] != 0) return memo[n];
        memo[n] = ways(n - 1) + ways(n - 2);
        return memo[n];
    }
}
`,
  },
  {
    name: "Next Right Pointers (your own Node class)",
    input: "root = [1,2,3,4,5,6,7]",
    code: `// Your own helper class: DryRunner sees left/right fields and builds the tree from [..]
class Node {
    public int val;
    public Node left;
    public Node right;
    public Node next;

    public Node() {}
    public Node(int _val) { val = _val; }
}

class Solution {
    public Node connect(Node root) {
        Node level = root;
        while (level != null && level.left != null) {
            for (Node cur = level; cur != null; cur = cur.next) {
                cur.left.next = cur.right;
                if (cur.next != null) cur.right.next = cur.next.left;
            }
            level = level.left;
        }
        return root;
    }
}
`,
  },
  {
    name: "Merge Intervals (inputs written as Java)",
    input: "intervals = [new Interval(1, 3), new Interval(2, 6), new Interval(8, 10)]",
    code: `// Any input value starting with \`new\` is passed through as Java.
class Interval {
    int start, end;
    Interval(int start, int end) { this.start = start; this.end = end; }
}

class Solution {
    public List<Interval> merge(List<Interval> intervals) {
        intervals.sort((a, b) -> a.start - b.start);
        List<Interval> out = new ArrayList<>();
        for (Interval in : intervals) {
            Interval last = out.isEmpty() ? null : out.get(out.size() - 1);
            if (last != null && in.start <= last.end) {
                last.end = Math.max(last.end, in.end);
            } else {
                out.add(new Interval(in.start, in.end));
            }
        }
        return out;
    }
}
`,
  },
];
