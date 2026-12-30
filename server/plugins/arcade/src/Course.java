import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.data.type.Leaves;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Mob;

/**
 * One skill trial, read from JSON. The built-in ones and the ones a bot's author sends in use the same format.
 * Positions count from the course's own zero point: the floor is at y 0, so feet stand at y 1. East is +x.
 */
final class Course {
    static final int MAX_BLOCKS = 300_000;
    private static final int REACH_X = 180, REACH_Z = 90, LOW = -60, HIGH = 120;
    private static final String FORBIDDEN = ".*(command_block|structure_|jigsaw|portal|end_gateway|spawner|vault|test_|light$).*";
    private static final Set<String> NO_MOBS = Set.of("wither", "ender_dragon", "warden", "ghast", "elder_guardian");

    record Goal(String type, String text, double[] box, boolean ground, String what, int count) {}

    record Thing(String kind, double x, double y, double z, String what, int count, Map<Material, Integer> inside) {}

    record Kit(Material what, int count) {}

    final String id, title, task, by, version;
    final boolean builtIn, breakAll;
    final int par, max, laps;
    final double[] start;
    final float yaw;
    final double below;
    final double[] mobsIn;
    final List<String> tips = new ArrayList<>();
    final List<Goal> goals = new ArrayList<>();
    final List<Kit> kit = new ArrayList<>();
    final List<Thing> things = new ArrayList<>();
    final JsonObject json;
    /** What the untouched course looks like, by packed position. */
    final Map<Long, BlockData> blocks = new HashMap<>();
    int x1 = 999, y1 = 999, z1 = 999, x2 = -999, y2 = -999, z2 = -999;
    private long count;

    /** Throws IllegalArgumentException with a sentence for whoever wrote it. */
    Course(String id, JsonObject o, boolean builtIn, String by) {
        need(id.matches("[a-z][a-z0-9_]{1,23}"), "id: 2 to 24 letters, digits or _, starting with a letter");
        this.id = id;
        this.builtIn = builtIn;
        this.by = by;
        json = o;
        version = Integer.toHexString(o.toString().hashCode());
        title = text(o, "title", id, 30);
        task = text(o, "task", "", 200);
        par = whole(o, "par", 30, 1, 1200);
        max = whole(o, "max", par * 3, 1, 1800);
        laps = whole(o, "laps", 1, 1, 20);
        start = numbers(o.get("start"), 3, "start");
        inReach(start[0], start[1], start[2], "start");
        yaw = o.has("yaw") ? (float) number(o.get("yaw"), "yaw") : -90;
        breakAll = !o.has("break") || !text(o, "break", "all", 10).equals("placed");
        JsonObject fail = o.has("fail") ? o.getAsJsonObject("fail") : new JsonObject();
        below = fail.has("below") ? number(fail.get("below"), "fail.below") : -15;
        need(below >= LOW && below < start[1], "fail.below has to be under the start and above " + LOW);
        mobsIn = fail.has("mobs_in") ? box(fail.get("mobs_in"), "fail.mobs_in") : null;
        for (JsonElement e : list(o, "tips", 12)) tips.add(cut(e.getAsString(), 200));
        for (JsonElement e : list(o, "kit", 36)) {
            JsonArray a = e.getAsJsonArray();
            kit.add(new Kit(material(a.get(0).getAsString(), true), whole(a.get(1), "kit count", 1, 2304)));
        }
        for (JsonElement e : list(o, "goals", 24)) goals.add(goal(e.getAsJsonObject()));
        need(!goals.isEmpty(), "goals: there has to be at least one");
        for (JsonElement e : list(o, "build", 400)) op(e.getAsJsonArray());
        need(!blocks.isEmpty(), "build: there is nothing to stand on");
    }

    private Goal goal(JsonObject g) {
        String type = text(g, "type", "reach", 10);
        String words = text(g, "text", "", 120);
        double[] box = g.has("box") ? box(g.get("box"), "goal box") : null;
        String what = text(g, "what", "", 60).toLowerCase(Locale.ROOT);
        switch (type) {
            case "reach" -> need(box != null, "a reach goal needs a box");
            case "have" -> what = material(what, true).getKey().getKey();
            case "mob" -> {
                need(box != null, "a mob goal needs a box");
                mob(what);
            }
            default -> throw new IllegalArgumentException("goal type " + type + ": use reach, have or mob");
        }
        return new Goal(type, words, box, g.has("ground") && g.get("ground").getAsBoolean(), what, whole(g, "count", 1, 1, 2304));
    }

    private void op(JsonArray a) {
        String kind = a.get(0).getAsString();
        switch (kind) {
            case "box" -> {
                need(a.size() == 8, "box: [\"box\", x1, y1, z1, x2, y2, z2, \"block\"]");
                int[] p = ints(a, 1, 6);
                BlockData d = block(a.get(7).getAsString());
                int ax = Math.min(p[0], p[3]), bx = Math.max(p[0], p[3]), ay = Math.min(p[1], p[4]), by = Math.max(p[1], p[4]), az = Math.min(p[2], p[5]), bz = Math.max(p[2], p[5]);
                inReach(ax, ay, az, "box");
                inReach(bx, by, bz, "box");
                spend((long) (bx - ax + 1) * (by - ay + 1) * (bz - az + 1));
                for (int x = ax; x <= bx; x++) for (int y = ay; y <= by; y++) for (int z = az; z <= bz; z++) put(x, y, z, d);
            }
            case "set" -> {
                need(a.size() == 5, "set: [\"set\", x, y, z, \"block\"]");
                int[] p = ints(a, 1, 3);
                inReach(p[0], p[1], p[2], "set");
                spend(1);
                put(p[0], p[1], p[2], block(a.get(4).getAsString()));
            }
            case "hills" -> {
                need(a.size() == 9, "hills: [\"hills\", x1, z1, x2, z2, seed, height, water, trees]");
                int[] p = ints(a, 1, 8);
                hills(Math.min(p[0], p[2]), Math.min(p[1], p[3]), Math.max(p[0], p[2]), Math.max(p[1], p[3]), p[4], Math.clamp(p[5], 0, 40), Math.clamp(p[6], -3, 40), Math.clamp(p[7], 0, 80));
            }
            case "tree" -> {
                need(a.size() == 4, "tree: [\"tree\", x, y, z]");
                int[] p = ints(a, 1, 3);
                tree(p[0], p[1], p[2]);
            }
            case "mob", "item" -> {
                need(a.size() >= 5, kind + ": [\"" + kind + "\", x, y, z, \"what\"]");
                need(things.size() < 40, "at most 40 mobs, items and chests");
                double[] p = {number(a.get(1), kind), number(a.get(2), kind), number(a.get(3), kind)};
                inReach(p[0], p[1], p[2], kind);
                String what = a.get(4).getAsString().toLowerCase(Locale.ROOT);
                if (kind.equals("mob")) mob(what);
                else what = material(what, true).getKey().getKey();
                things.add(new Thing(kind, p[0], p[1], p[2], what, a.size() > 5 ? whole(a.get(5), "count", 1, 64) : 1, Map.of()));
            }
            case "chest" -> {
                need(a.size() == 5 && things.size() < 40, "chest: [\"chest\", x, y, z, {\"item\": count}]");
                int[] p = ints(a, 1, 3);
                inReach(p[0], p[1], p[2], "chest");
                Map<Material, Integer> in = new HashMap<>();
                for (var e : a.get(4).getAsJsonObject().entrySet()) in.put(material(e.getKey(), true), whole(e.getValue(), "count", 1, 1728));
                put(p[0], p[1], p[2], Material.CHEST.createBlockData());
                things.add(new Thing("chest", p[0], p[1], p[2], "", 1, in));
            }
            default -> throw new IllegalArgumentException("build: I don't know \"" + kind + "\". Use box, set, hills, tree, chest, mob or item");
        }
    }

    /** Rolling ground that is the same every time for the same seed. Low places fill with water. */
    private void hills(int ax, int az, int bx, int bz, int seed, int height, int water, int trees) {
        inReach(ax, 0, az, "hills");
        inReach(bx, height + 8, bz, "hills");
        spend((long) (bx - ax + 1) * (bz - az + 1) * (height + 5));
        Random r = new Random(seed);
        double a = r.nextDouble() * 6, b = r.nextDouble() * 6, c = r.nextDouble() * 6;
        BlockData grass = Material.GRASS_BLOCK.createBlockData(), dirt = Material.DIRT.createBlockData(), wet = Material.WATER.createBlockData(), sand = Material.SAND.createBlockData(), stone = Material.STONE.createBlockData();
        Map<Long, Integer> tops = new HashMap<>();
        for (int x = ax; x <= bx; x++) for (int z = az; z <= bz; z++) {
            double n = 0.5 + 0.24 * Math.sin(x * 0.19 + a) + 0.16 * Math.sin(z * 0.23 + b) + 0.14 * Math.sin((x + z) * 0.41 + c);
            int h = (int) Math.round(height * Math.clamp(n, 0, 1));
            for (int y = -4; y <= h; y++) put(x, y, z, y == h ? h < water ? sand : grass : y > h - 3 ? dirt : stone);
            for (int y = h + 1; y <= water; y++) put(x, y, z, wet);
            tops.put(key(x, 0, z), h);
        }
        for (int i = 0; i < trees; i++) {
            int x = ax + 3 + r.nextInt(Math.max(1, bx - ax - 6)), z = az + 3 + r.nextInt(Math.max(1, bz - az - 6)), h = tops.get(key(x, 0, z));
            if (h > water) tree(x, h + 1, z);
        }
    }

    private void tree(int x, int y, int z) {
        inReach(x - 2, y, z - 2, "tree");
        inReach(x + 2, y + 6, z + 2, "tree");
        spend(60);
        Leaves leaf = (Leaves) Material.OAK_LEAVES.createBlockData();
        leaf.setPersistent(true);
        for (int dy = 3; dy <= 6; dy++) for (int dx = -2; dx <= 2; dx++) for (int dz = -2; dz <= 2; dz++) {
            int far = Math.abs(dx) + Math.abs(dz);
            if (far <= (dy < 5 ? 3 : 1)) put(x + dx, y + dy, z + dz, leaf);
        }
        for (int dy = 0; dy < 5; dy++) put(x, y + dy, z, Material.OAK_LOG.createBlockData());
    }

    private void put(int x, int y, int z, BlockData d) {
        blocks.put(key(x, y, z), d);
        x1 = Math.min(x1, x);
        y1 = Math.min(y1, y);
        z1 = Math.min(z1, z);
        x2 = Math.max(x2, x);
        y2 = Math.max(y2, y);
        z2 = Math.max(z2, z);
    }

    static long key(int x, int y, int z) {
        return Block.getBlockKey(x, y, z);
    }

    Collection<Map.Entry<Long, BlockData>> all() {
        return blocks.entrySet();
    }

    private void spend(long n) {
        count += n;
        need(count <= MAX_BLOCKS, "too big: at most " + MAX_BLOCKS + " blocks in all");
    }

    // ---- checking what came in ----

    private static void need(boolean ok, String why) {
        if (!ok) throw new IllegalArgumentException(why);
    }

    private static void inReach(double x, double y, double z, String what) {
        need(Math.abs(x) <= REACH_X && Math.abs(z) <= REACH_Z && y >= LOW && y <= HIGH, what + " is outside x -180..180, y -60..120, z -90..90");
    }

    private static BlockData block(String s) {
        BlockData d;
        try {
            d = Bukkit.createBlockData(s.contains(":") ? s : "minecraft:" + s);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("unknown block: " + cut(s, 80));
        }
        need(!d.getMaterial().getKey().getKey().matches(FORBIDDEN), "not allowed here: " + cut(s, 80));
        return d;
    }

    static Material material(String s, boolean item) {
        Material m = Material.matchMaterial(s);
        need(m != null && (!m.isAir() || !item) && (!item || m.isItem()) && !m.getKey().getKey().matches(FORBIDDEN), "unknown or not allowed: " + cut(s, 60));
        return m;
    }

    static EntityType mob(String s) {
        EntityType t = null;
        for (EntityType x : EntityType.values()) if (x != EntityType.UNKNOWN && x.getKey().getKey().equals(s)) t = x;
        need(t != null && t.getEntityClass() != null && Mob.class.isAssignableFrom(t.getEntityClass()) && !NO_MOBS.contains(s), "unknown or not allowed mob: " + cut(s, 60));
        return t;
    }

    private static JsonArray list(JsonObject o, String name, int most) {
        if (!o.has(name)) return new JsonArray();
        need(o.get(name).isJsonArray(), name + " has to be a list");
        JsonArray a = o.getAsJsonArray(name);
        need(a.size() <= most, name + ": at most " + most);
        return a;
    }

    private static double number(JsonElement e, String what) {
        double d;
        try {
            d = e.getAsDouble();
        } catch (RuntimeException x) {
            throw new IllegalArgumentException(what + " has to be a number");
        }
        need(Double.isFinite(d), what + " has to be a number");
        return d;
    }

    private static double[] numbers(JsonElement e, int n, String what) {
        need(e != null && e.isJsonArray() && e.getAsJsonArray().size() == n, what + " has to be a list of " + n + " numbers");
        double[] out = new double[n];
        for (int i = 0; i < n; i++) out[i] = number(e.getAsJsonArray().get(i), what);
        return out;
    }

    private static double[] box(JsonElement e, String what) {
        double[] b = numbers(e, 6, what);
        return new double[] {Math.min(b[0], b[3]), Math.min(b[1], b[4]), Math.min(b[2], b[5]), Math.max(b[0], b[3]), Math.max(b[1], b[4]), Math.max(b[2], b[5])};
    }

    static boolean in(double[] b, double x, double y, double z) {
        return x >= b[0] && y >= b[1] && z >= b[2] && x <= b[3] && y <= b[4] && z <= b[5];
    }

    private static int[] ints(JsonArray a, int from, int n) {
        int[] out = new int[n];
        for (int i = 0; i < n; i++) {
            double d = number(a.get(from + i), a.get(0).getAsString());
            need(d == Math.rint(d) && Math.abs(d) < 1_000_000, a.get(0).getAsString() + " needs whole numbers");
            out[i] = (int) d;
        }
        return out;
    }

    private static int whole(JsonElement e, String what, int low, int high) {
        double d = number(e, what);
        need(d == Math.rint(d) && d >= low && d <= high, what + " has to be a whole number from " + low + " to " + high);
        return (int) d;
    }

    private static int whole(JsonObject o, String name, int normal, int low, int high) {
        return o.has(name) ? whole(o.get(name), name, low, high) : normal;
    }

    private static String text(JsonObject o, String name, String normal, int most) {
        return o.has(name) ? cut(o.get(name).getAsString(), most) : normal;
    }

    private static String cut(String s, int most) {
        String clean = s.replaceAll("[\\p{Cntrl}§]", " ").trim();
        return clean.length() > most ? clean.substring(0, most) : clean;
    }
}
