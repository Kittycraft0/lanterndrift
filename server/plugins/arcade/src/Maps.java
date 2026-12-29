import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Random;
import java.util.Set;
import java.util.function.BiConsumer;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.data.BlockData;

/** Makes the maps: a new random one for every match, a few thousand blocks per tick, and takes them away again. */
final class Maps {
    static final int PER_TICK = 2500;

    private record Op(int x, int y, int z, BlockData data) {}

    /** What a map is made of. */
    record Theme(String name, Material[] floor, Material wall, Material accent, Material pillar, Material[] plants, Material light) {}

    static final List<Theme> THEMES = List.of(
        new Theme("Desert", new Material[] {Material.SMOOTH_SANDSTONE, Material.SMOOTH_SANDSTONE, Material.CUT_SANDSTONE}, Material.SANDSTONE,
            Material.CHISELED_SANDSTONE, Material.CUT_RED_SANDSTONE, new Material[] {Material.DEAD_BUSH}, Material.SHROOMLIGHT),
        new Theme("Forest", new Material[] {Material.GRASS_BLOCK, Material.GRASS_BLOCK, Material.MOSS_BLOCK, Material.COARSE_DIRT}, Material.MOSSY_COBBLESTONE,
            Material.COBBLESTONE, Material.OAK_LOG, new Material[] {Material.SHORT_GRASS, Material.FERN, Material.POPPY, Material.DANDELION}, Material.GLOWSTONE),
        new Theme("Nether", new Material[] {Material.NETHERRACK, Material.CRIMSON_NYLIUM, Material.BLACKSTONE}, Material.NETHER_BRICKS,
            Material.RED_NETHER_BRICKS, Material.POLISHED_BASALT, new Material[] {Material.CRIMSON_ROOTS, Material.CRIMSON_FUNGUS}, Material.SHROOMLIGHT),
        new Theme("Ice", new Material[] {Material.SNOW_BLOCK, Material.SNOW_BLOCK, Material.CALCITE}, Material.PACKED_ICE,
            Material.BLUE_ICE, Material.SPRUCE_LOG, new Material[] {Material.SWEET_BERRY_BUSH}, Material.SEA_LANTERN),
        new Theme("Castle", new Material[] {Material.STONE_BRICKS, Material.STONE_BRICKS, Material.CRACKED_STONE_BRICKS, Material.ANDESITE}, Material.STONE_BRICKS,
            Material.CHISELED_STONE_BRICKS, Material.POLISHED_DEEPSLATE, new Material[] {Material.FERN}, Material.OCHRE_FROGLIGHT),
        new Theme("Cherry", new Material[] {Material.GRASS_BLOCK, Material.GRASS_BLOCK, Material.PINK_CONCRETE_POWDER}, Material.CHERRY_PLANKS,
            Material.STRIPPED_CHERRY_LOG, Material.CHERRY_LOG, new Material[] {Material.PINK_TULIP, Material.SHORT_GRASS}, Material.PEARLESCENT_FROGLIGHT));

    final World world;
    final int cx, cy, cz;
    final Random random;
    final Theme theme;
    private final ArrayDeque<Op> todo = new ArrayDeque<>();
    private final Set<Long> used = new HashSet<>();
    private final List<Runnable> after = new ArrayList<>();

    Maps(World world, int cx, int cy, int cz, long seed) {
        this.world = world;
        this.cx = cx;
        this.cy = cy;
        this.cz = cz;
        random = new Random(seed);
        Theme[] all = THEMES.toArray(new Theme[0]);
        theme = all[random.nextInt(all.length)];
    }

    // ---- placing ----

    void set(int x, int y, int z, BlockData d) {
        todo.add(new Op(cx + x, cy + y, cz + z, d));
    }

    void set(int x, int y, int z, Material m) {
        set(x, y, z, m.createBlockData());
    }

    void box(int x1, int y1, int z1, int x2, int y2, int z2, Material m) {
        BlockData d = m.createBlockData();
        for (int x = Math.min(x1, x2); x <= Math.max(x1, x2); x++)
            for (int y = Math.min(y1, y2); y <= Math.max(y1, y2); y++)
                for (int z = Math.min(z1, z2); z <= Math.max(z1, z2); z++) set(x, y, z, d);
    }

    static void disc(double r, BiConsumer<Integer, Integer> each) {
        int n = (int) Math.ceil(r);
        for (int x = -n; x <= n; x++) for (int z = -n; z <= n; z++) if (x * x + z * z <= r * r) each.accept(x, z);
    }

    Material pick(Material... from) {
        return from[random.nextInt(from.length)];
    }

    /** For work that needs the blocks to be there, like filling chests. */
    void later(Runnable r) {
        after.add(r);
    }

    /** A block players changed, so it is cleaned up too. */
    void remember(Location l) {
        used.add(key(l.getBlockX(), l.getBlockY(), l.getBlockZ()));
    }

    /** True once everything is placed. */
    boolean work() {
        for (int i = 0; i < PER_TICK && !todo.isEmpty(); i++) {
            Op o = todo.poll();
            world.getBlockAt(o.x(), o.y(), o.z()).setBlockData(o.data(), false);
            used.add(key(o.x(), o.y(), o.z()));
        }
        if (!todo.isEmpty()) return false;
        after.forEach(Runnable::run);
        after.clear();
        return true;
    }

    void now() {
        while (!work()) { }
    }

    void clear() {
        todo.clear();
        BlockData air = Material.AIR.createBlockData();
        for (long k : used) todo.add(new Op(org.bukkit.block.Block.getBlockKeyX(k), org.bukkit.block.Block.getBlockKeyY(k), org.bukkit.block.Block.getBlockKeyZ(k), air));
        used.clear();
    }

    int size() {
        return used.size() + todo.size();
    }

    private static long key(int x, int y, int z) {
        return org.bukkit.block.Block.getBlockKey(x, y, z);
    }

    Location at(double x, double y, double z) {
        return new Location(world, cx + x, cy + y, cz + z);
    }

    /** Looking at the middle of the map. */
    Location facingMiddle(double x, double y, double z) {
        Location l = at(x, y, z);
        l.setDirection(at(0.5, y, 0.5).toVector().subtract(l.toVector()));
        l.setPitch(0);
        return l;
    }

    // ---- pieces ----

    void floor(double r, int depth) {
        disc(r, (x, z) -> {
            set(x, 0, z, pick(theme.floor()));
            for (int d = 1; d < depth; d++) set(x, -d, z, theme.wall());
        });
    }

    /** A wall around a round floor, with an invisible one on top. */
    void ring(double r, int high) {
        int n = (int) Math.ceil(r) + 1;
        for (int x = -n; x <= n; x++) for (int z = -n; z <= n; z++) {
            double far = Math.sqrt(x * x + z * z);
            if (far <= r || far > r + 1.5) continue;
            boolean post = (Math.floorMod((int) Math.round(Math.toDegrees(Math.atan2(z, x))), 30)) < 6;
            for (int y = 0; y <= high + (post ? 1 : 0); y++) set(x, y, z, post ? (y == high + 1 ? theme.light() : theme.pillar()) : y == high ? theme.accent() : theme.wall());
            for (int y = high + (post ? 2 : 1); y <= high + 14; y++) set(x, y, z, Material.BARRIER);
        }
    }

    void tree(int x, int y, int z, Material log, Material leaves, int high) {
        for (int dy = high - 2; dy <= high + 1; dy++) {
            int r = dy >= high ? 1 : 2;
            for (int dx = -r; dx <= r; dx++) for (int dz = -r; dz <= r; dz++) {
                if (Math.abs(dx) == r && Math.abs(dz) == r && (r == 2 && random.nextBoolean() || dy == high + 1)) continue;
                BlockData l = leaves.createBlockData();
                if (l instanceof org.bukkit.block.data.type.Leaves lv) lv.setPersistent(true);
                set(x + dx, y + dy, z + dz, l);
            }
        }
        for (int dy = 0; dy < high; dy++) set(x, y + dy, z, log);
    }

    /** A floating island: flat on top, narrowing below. */
    void island(int x, int y, int z, double r, Material top, Material middle, Material rock) {
        for (int d = 0; d <= r * 1.2; d++) {
            int depth = d;
            double rr = r * (1 - d / (r * 1.3)) + random.nextDouble() * 0.6;
            disc(rr, (dx, dz) -> set(x + dx, y - depth, z + dz, depth == 0 ? top : depth < 3 ? middle : random.nextInt(9) == 0 ? pick(Material.COAL_ORE, Material.IRON_ORE, Material.GOLD_ORE) : rock));
        }
    }

    // ---- whole maps ----

    /** Round arena with cover that is the same for both sides. */
    void arena(int r) {
        floor(r, 2);
        ring(r, 4);
        for (int i = 0; i < 5 + r / 4; i++) {
            int x = random.nextInt(2 * r - 6) - r + 3, z = random.nextInt(r - 4) + 1, high = 1 + random.nextInt(3), kind = random.nextInt(4);
            if (x * x + z * z > (r - 4) * (r - 4) || Math.abs(z) < 3 && Math.abs(x) > r - 9) continue; // not on top of the starting spots
            for (int side : new int[] {1, -1}) {
                int px = x * side, pz = z * side;
                switch (kind) {
                    case 0 -> {
                        for (int y = 1; y <= high + 1; y++) set(px, y, pz, theme.pillar());
                        set(px, high + 2, pz, theme.light());
                    }
                    case 1 -> box(px, 1, pz, px + 2 * side, high, pz, theme.wall());
                    case 2 -> box(px, 1, pz, px + side, 1, pz + side, theme.accent());
                    default -> {
                        if (theme.pillar().name().endsWith("_LOG")) {
                            tree(px, 1, pz, theme.pillar(), Material.valueOf(theme.pillar().name().replace("_LOG", "_LEAVES")), 4);
                        } else box(px, 1, pz, px, high, pz + 2 * side, theme.wall());
                    }
                }
            }
        }
        if (theme.floor()[0] == Material.GRASS_BLOCK || theme.floor()[0] == Material.SNOW_BLOCK) return;
        for (int i = 0; i < 4; i++) { // lights in the floor
            int x = (int) (Math.cos(i * Math.PI / 2 + 0.8) * r / 2), z = (int) (Math.sin(i * Math.PI / 2 + 0.8) * r / 2);
            set(x, 0, z, theme.light());
        }
    }

    void sumo(double r) {
        disc(r, (x, z) -> {
            double far = Math.sqrt(x * x + z * z);
            set(x, 0, z, far > r - 1.2 ? Material.RED_CONCRETE : far < 1.5 ? Material.GOLD_BLOCK : (int) far % 2 == 0 ? Material.WHITE_CONCRETE : Material.QUARTZ_BLOCK);
        });
    }

    /** Stacked floors to break or run through. */
    void layers(int count, double r, int gap, Material[] mats) {
        for (int i = 0; i < count; i++) {
            int y = -i * gap;
            Material m = mats[i % mats.length];
            disc(r, (x, z) -> set(x, y, z, m));
        }
    }

    static double[] around(int i, int n, double r) {
        double a = 2 * Math.PI * i / n;
        return new double[] {Math.round(Math.cos(a) * r), Math.round(Math.sin(a) * r)};
    }

    Material top() {
        return theme.floor()[0];
    }

    private static boolean soil(Material m) {
        return m == Material.GRASS_BLOCK;
    }

    void skywars(int n, double r) {
        Material mid = soil(top()) ? Material.DIRT : theme.wall();
        island(0, 0, 0, 9, top(), mid, Material.STONE);
        box(-2, 1, -2, 2, 1, 2, theme.wall());
        box(-1, 2, -1, 1, 2, 1, theme.accent());
        set(0, 3, 0, theme.light());
        for (int[] c : new int[][] {{5, 0}, {-5, 0}, {0, 5}, {0, -5}}) set(c[0], 1, c[1], Material.CHEST);
        for (int i = 0; i < n; i++) {
            double[] p = around(i, n, r);
            int x = (int) p[0], z = (int) p[1];
            island(x, 0, z, 4.6, top(), mid, Material.STONE);
            set(x + 2, 1, z + 2, Material.CHEST);
            set(x - 2, 1, z - 2, Material.CHEST);
            if (theme.pillar().name().endsWith("_LOG")) {
                tree(x + 2, 1, z - 2, theme.pillar(), Material.valueOf(theme.pillar().name().replace("_LOG", "_LEAVES")), 4);
            } else box(x + 2, 1, z - 2, x + 2, 3, z - 2, theme.pillar());
        }
    }

    static final Material[] WOOL = {Material.RED_WOOL, Material.BLUE_WOOL, Material.LIME_WOOL, Material.YELLOW_WOOL};
    static final Material[] BED = {Material.RED_BED, Material.BLUE_BED, Material.LIME_BED, Material.YELLOW_BED};

    void bedwars(int teams, double r) {
        Material mid = soil(top()) ? Material.DIRT : theme.wall();
        island(0, 0, 0, 10, top(), mid, Material.STONE);
        for (int[] c : new int[][] {{4, 4}, {-4, 4}, {4, -4}, {-4, -4}}) {
            box(c[0], 1, c[1], c[0], 4, c[1], theme.pillar());
            set(c[0], 5, c[1], theme.light());
        }
        box(-4, 6, -4, 4, 6, 4, theme.wall());
        set(-2, 0, 0, Material.EMERALD_BLOCK);
        set(2, 0, 0, Material.EMERALD_BLOCK);
        for (int i = 0; i < teams; i++) {
            double[] p = around(i, teams, r);
            int x = (int) p[0], z = (int) p[1];
            island(x, 0, z, 8, top(), mid, Material.STONE);
            int ox = Integer.signum(x), oz = Integer.signum(z); // away from the middle; islands sit on an axis
            for (int a = -4; a <= 4; a++) set(x + ox * 6 + oz * a, 1, z + oz * 6 + ox * a, WOOL[i]); // a back wall in the team colour
            set(x + ox * 4, 0, z + oz * 4, Material.IRON_BLOCK);
            org.bukkit.block.data.type.Bed foot = (org.bukkit.block.data.type.Bed) BED[i].createBlockData(), head = (org.bukkit.block.data.type.Bed) BED[i].createBlockData();
            org.bukkit.block.BlockFace in = ox > 0 ? org.bukkit.block.BlockFace.WEST : ox < 0 ? org.bukkit.block.BlockFace.EAST
                : oz > 0 ? org.bukkit.block.BlockFace.NORTH : org.bukkit.block.BlockFace.SOUTH;
            foot.setFacing(in);
            head.setFacing(in);
            head.setPart(org.bukkit.block.data.type.Bed.Part.HEAD);
            set(x - ox * 4, 1, z - oz * 4, foot);
            set(x - ox * 5, 1, z - oz * 5, head);
        }
    }

    /** What hiders can be. All of these stand around in the town. */
    static final Material[] PROPS = {Material.BARREL, Material.HAY_BLOCK, Material.PUMPKIN, Material.MELON, Material.BOOKSHELF, Material.CRAFTING_TABLE,
        Material.COMPOSTER, Material.CAULDRON, Material.LOOM, Material.OAK_LOG, Material.SMITHING_TABLE, Material.FLETCHING_TABLE, Material.BEEHIVE, Material.NOTE_BLOCK};

    /** A little town of nine plots with streets between them. */
    void town() {
        int half = 28;
        Material wood = pick(Material.OAK_PLANKS, Material.SPRUCE_PLANKS, Material.BIRCH_PLANKS, Material.CHERRY_PLANKS);
        for (int x = -half; x <= half; x++) for (int z = -half; z <= half; z++) {
            boolean street = Math.abs(Math.abs(x) - 9) <= 1 || Math.abs(Math.abs(z) - 9) <= 1;
            set(x, -1, z, Material.STONE);
            set(x, 0, z, street ? pick(Material.COBBLESTONE, Material.GRAVEL, Material.ANDESITE, Material.STONE_BRICKS) : Material.GRASS_BLOCK);
            if (Math.abs(x) == half || Math.abs(z) == half) {
                for (int y = 1; y <= 3; y++) set(x, y, z, y == 3 ? Material.MOSSY_COBBLESTONE_WALL : Material.MOSSY_STONE_BRICKS);
                for (int y = 4; y <= 16; y++) set(x, y, z, Material.BARRIER);
            }
        }
        for (int gx = -1; gx <= 1; gx++) for (int gz = -1; gz <= 1; gz++) {
            int x = gx * 18, z = gz * 18, kind = gx == 0 && gz == 0 ? 9 : random.nextInt(6);
            switch (kind) {
                case 0, 1, 2 -> house(x, z, wood, random.nextInt(4));
                case 3 -> market(x, z);
                case 4 -> farm(x, z);
                case 5 -> barn(x, z);
                default -> square(x, z);
            }
            for (int i = 0; i < 9; i++) prop(x + random.nextInt(15) - 7, z + random.nextInt(15) - 7);
        }
        for (int i = 0; i < 16; i++) prop(random.nextInt(51) - 25, random.nextInt(51) - 25);
    }

    private final Set<Long> taken = new HashSet<>(); // so props do not end up inside walls

    private void solid(int x, int z) {
        taken.add(((long) x << 32) ^ (z & 0xffffffffL));
    }

    private void prop(int x, int z) {
        if (Math.abs(x) > 26 || Math.abs(z) > 26 || taken.contains(((long) x << 32) ^ (z & 0xffffffffL))) return;
        solid(x, z);
        Material m = pick(PROPS);
        set(x, 1, z, m);
        if (random.nextInt(5) == 0) set(x, 2, z, pick(PROPS));
    }

    private void house(int x, int z, Material wood, int door) {
        Material frame = Material.valueOf(wood.name().replace("_PLANKS", "_LOG")), roof = pick(Material.BRICKS, Material.DARK_OAK_PLANKS, Material.DEEPSLATE_TILES);
        int w = 5 + random.nextInt(2), h = 4;
        for (int dx = -w; dx <= w; dx++) for (int dz = -w; dz <= w; dz++) {
            boolean edge = Math.abs(dx) == w || Math.abs(dz) == w, corner = Math.abs(dx) == w && Math.abs(dz) == w;
            set(x + dx, 0, z + dz, wood);
            set(x + dx, h + 1, z + dz, roof);
            if (!edge) continue;
            boolean way = Math.abs(dx) <= 0 && dz == (door % 2 == 0 ? w : -w) || Math.abs(dz) <= 0 && dx == (door < 2 ? w : -w); // two ways out
            for (int y = 1; y <= h; y++) {
                if (way && y <= 2) continue;
                boolean window = !corner && y == 2 && (dx + dz) % 3 == 0;
                set(x + dx, y, z + dz, corner ? frame : window ? Material.GLASS : wood);
            }
            solid(x + dx, z + dz);
        }
        for (int r = 1; r <= w; r++) for (int dx = -w + r; dx <= w - r; dx++) for (int dz = -w; dz <= w; dz++) set(x + dx, h + 1 + r, z + dz, roof);
        for (int dz = -w + 1; dz < 0; dz++) if (dz != -2) { // an inner wall with a gap
            for (int y = 1; y <= h; y++) set(x, y, z + dz, wood);
            solid(x, z + dz);
        }
        set(x + 2, h, z + 2, Material.GLOWSTONE);
        set(x - 2, h, z - 2, Material.GLOWSTONE);
    }

    private void market(int x, int z) {
        for (int[] c : new int[][] {{-5, -4}, {3, -4}, {-5, 3}, {3, 3}}) {
            Material wool = pick(Material.RED_WOOL, Material.YELLOW_WOOL, Material.LIGHT_BLUE_WOOL, Material.LIME_WOOL);
            for (int dx = 0; dx <= 3; dx++) for (int dz = 0; dz <= 2; dz++) {
                set(x + c[0] + dx, 4, z + c[1] + dz, dx % 2 == 0 ? wool : Material.WHITE_WOOL);
                if ((dx == 0 || dx == 3) && (dz == 0 || dz == 2)) {
                    for (int y = 1; y <= 3; y++) set(x + c[0] + dx, y, z + c[1] + dz, Material.OAK_FENCE);
                    solid(x + c[0] + dx, z + c[1] + dz);
                } else if (dz == 1 && random.nextInt(3) > 0) {
                    set(x + c[0] + dx, 1, z + c[1] + dz, pick(PROPS));
                    solid(x + c[0] + dx, z + c[1] + dz);
                }
            }
        }
    }

    private void farm(int x, int z) {
        for (int dx = -6; dx <= 6; dx++) for (int dz = -6; dz <= 6; dz++) {
            solid(x + dx, z + dz);
            if (dz % 4 == 0) set(x + dx, 0, z + dz, Material.COARSE_DIRT);
            else if (dz % 4 == 2 || dz % 4 == -2) set(x + dx, 1, z + dz, random.nextInt(3) == 0 ? pick(Material.PUMPKIN, Material.MELON, Material.HAY_BLOCK) : Material.SHORT_GRASS);
        }
    }

    private void barn(int x, int z) {
        for (int dx = -6; dx <= 6; dx++) for (int dz = -5; dz <= 5; dz++) {
            set(x + dx, 0, z + dz, Material.COARSE_DIRT);
            int top = 7 - Math.abs(dz) / 2;
            set(x + dx, top, z + dz, Material.DARK_OAK_PLANKS);
            if (Math.abs(dx) == 6 && Math.abs(dz) > 1) {
                for (int y = 1; y < top; y++) set(x + dx, y, z + dz, Math.abs(dz) == 5 ? Material.STRIPPED_SPRUCE_LOG : Material.RED_TERRACOTTA);
                solid(x + dx, z + dz);
            } else if (Math.abs(dz) == 5) {
                for (int y = 1; y < top; y++) set(x + dx, y, z + dz, Material.RED_TERRACOTTA);
                solid(x + dx, z + dz);
            } else if (random.nextInt(6) == 0 && Math.abs(dz) > 1) {
                for (int y = 1; y <= 1 + random.nextInt(2); y++) set(x + dx, y, z + dz, Material.HAY_BLOCK);
                solid(x + dx, z + dz);
            }
        }
        set(x, 6, z, Material.GLOWSTONE);
    }

    /** The middle of town, where the seekers come from. */
    private void square(int x, int z) {
        for (int dx = -7; dx <= 7; dx++) for (int dz = -7; dz <= 7; dz++) {
            set(x + dx, 0, z + dz, (dx + dz) % 2 == 0 ? Material.POLISHED_ANDESITE : Material.STONE_BRICKS);
            if (Math.abs(dx) <= 2 && Math.abs(dz) <= 2) solid(x + dx, z + dz);
        }
        for (int[] c : new int[][] {{-6, -6}, {6, -6}, {-6, 6}, {6, 6}}) {
            for (int y = 1; y <= 3; y++) set(x + c[0], y, z + c[1], Material.OAK_FENCE);
            set(x + c[0], 4, z + c[1], Material.LANTERN);
            solid(x + c[0], z + c[1]);
        }
    }

    /** Where people wait: a small glass room. */
    void room() {
        for (int x = -7; x <= 7; x++) for (int z = -7; z <= 7; z++) {
            boolean edge = Math.abs(x) == 7 || Math.abs(z) == 7;
            set(x, 0, z, edge ? Material.SEA_LANTERN : (x + z) % 2 == 0 ? Material.SMOOTH_QUARTZ : theme.wall());
            set(x, 6, z, edge ? Material.SEA_LANTERN : Material.TINTED_GLASS);
            if (edge) for (int y = 1; y <= 5; y++) set(x, y, z, Material.GLASS);
        }
    }
}
