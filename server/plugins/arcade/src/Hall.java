import java.util.EnumMap;
import java.util.Map;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Axis;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.data.Orientable;
import org.bukkit.entity.Display;
import org.bukkit.entity.TextDisplay;

/** The hall in the Minigames world, with a portal for every game. */
final class Hall {
    private static final int X = 200, Y = 64, STEP = 6;

    private final World world;
    private final Map<Kind, TextDisplay> signs = new EnumMap<>(Kind.class);

    Hall(World world) {
        this.world = world;
        if (world.getBlockAt(X, Y, 0).getType().isAir()) build();
        world.setSpawnLocation(new Location(world, X, Y + 1, 0, 180, 0));
        for (TextDisplay t : world.getEntitiesByClass(TextDisplay.class)) if (t.getScoreboardTags().contains("arcade")) t.remove();
        for (Kind k : Kind.values()) {
            sign(k);
        }
    }

    private void sign(Kind k) {
        signs.put(k, world.spawn(new Location(world, x(k) + 0.5, Y + 6.4, -8.4), TextDisplay.class, t -> {
            t.addScoreboardTag("arcade");
            t.setPersistent(false);
            t.setBillboard(Display.Billboard.FIXED);
            t.text(Component.text(k.title));
        }));
    }

    private static int x(Kind k) {
        return X + (k.ordinal() - Kind.values().length / 2) * STEP;
    }

    private void build() {
        int half = Kind.values().length * STEP / 2 + 3;
        for (int x = -half; x <= half; x++) for (int z = -11; z <= 9; z++) {
            boolean edge = Math.abs(x) == half || z == -11 || z == 9;
            set(x, 0, z, edge ? Material.POLISHED_DEEPSLATE : z == 0 || x == 0 ? Material.SMOOTH_QUARTZ : (x + z & 1) == 0 ? Material.POLISHED_ANDESITE : Material.STONE_BRICKS);
            if (edge) {
                boolean post = x % 6 == 0 && Math.abs(x) != half || Math.abs(x) == half && z % 5 == 0;
                if (z == -11) for (int y = 1; y <= 8; y++) set(x, y, z, y == 8 ? Material.POLISHED_DEEPSLATE : Material.DEEPSLATE_BRICKS);
                else {
                    set(x, 1, z, post ? Material.POLISHED_DEEPSLATE : Material.DEEPSLATE_BRICK_WALL);
                    if (post) set(x, 2, z, Material.LANTERN);
                    for (int y = post ? 3 : 2; y <= 10; y++) set(x, y, z, Material.BARRIER);
                }
            }
        }
        for (int[] c : new int[][] {{-12, 5}, {12, 5}, {-6, 5}, {6, 5}}) {
            for (int dx = -1; dx <= 1; dx++) for (int dz = -1; dz <= 1; dz++) set(c[0] + dx, 0, c[1] + dz, Material.MOSS_BLOCK);
            for (int y = 1; y <= 3; y++) set(c[0], y, c[1], Material.CHERRY_LOG);
            for (int dx = -1; dx <= 1; dx++) for (int dz = -1; dz <= 1; dz++) for (int y = 4; y <= 5; y++) {
                var leaf = (org.bukkit.block.data.type.Leaves) Material.CHERRY_LEAVES.createBlockData();
                leaf.setPersistent(true);
                if (y == 4 || dx == 0 || dz == 0) world.getBlockAt(X + c[0] + dx, Y + y, c[1] + dz).setBlockData(leaf, false);
            }
        }
        Orientable swirl = (Orientable) Material.NETHER_PORTAL.createBlockData();
        swirl.setAxis(Axis.X);
        for (Kind k : Kind.values()) {
            int px = x(k) - X;
            for (int dx = -2; dx <= 2; dx++) for (int y = 1; y <= 5; y++) {
                boolean frame = Math.abs(dx) == 2 || y == 5;
                if (frame) set(px + dx, y, -9, y == 5 && dx == 0 ? Material.SEA_LANTERN : Material.CRYING_OBSIDIAN);
                else world.getBlockAt(X + px + dx, Y + y, -9).setBlockData(swirl, false);
            }
        }
    }

    private void set(int x, int y, int z, Material m) {
        Block b = world.getBlockAt(X + x, Y + y, z);
        // Walls connect to their neighbours, so those get a normal update.
        b.setType(m, m == Material.DEEPSLATE_BRICK_WALL);
    }

    /** The game whose portal this is, or null. */
    Kind portal(Location l) {
        if (l.getWorld() != world || l.getBlockZ() != -9) return null;
        for (Kind k : Kind.values()) if (Math.abs(l.getBlockX() - x(k)) <= 1) return k;
        return null;
    }

    void show(Kind k, int waiting, int playing) {
        if (!world.isChunkLoaded(x(k) >> 4, -9 >> 4)) return; // nobody is there to read it
        if (!signs.get(k).isValid()) sign(k);
        TextDisplay t = signs.get(k);
        Component c = Component.text(k.title, NamedTextColor.GOLD).append(Component.newline())
            .append(Component.text(waiting > 0 ? waiting + " waiting" : playing > 0 ? playing + " playing" : "Walk in", waiting > 0 ? NamedTextColor.GREEN : NamedTextColor.WHITE));
        if (!c.equals(t.text())) t.text(c);
    }
}
