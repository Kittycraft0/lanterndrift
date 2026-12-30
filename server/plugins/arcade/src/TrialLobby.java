import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.entity.Display;
import org.bukkit.entity.Player;
import org.bukkit.entity.TextDisplay;
import org.bukkit.util.Transformation;
import org.joml.Vector3f;

/** The skill trials' own corner of the Minigames world, behind the hall of portals: a gold plate for every course. */
final class TrialLobby {
    static final String PLACE = Arcade.LOBBY + " 200.5 65 16.5 0 0";
    private static final int X = 200, Y = 64, NEAR = 10, FAR = 40, HALF = 27, OWN = 12;
    private static final String TAG = "trials";

    private record Stand(int x, int z, boolean south) {}

    private record Sign(Location at, float size, Component words) {}

    private final Trials trials;
    private final World world;
    private final Map<String, Stand> stands = new HashMap<>();
    private final Map<String, Sign> signs = new HashMap<>();
    private final Map<String, TextDisplay> shown = new HashMap<>();

    TrialLobby(Trials trials, World world) {
        this.trials = trials;
        this.world = world;
        if (world.getBlockAt(X, Y, FAR - 2).getType() != Material.CHISELED_QUARTZ_BLOCK) build();
        refresh();
    }

    private void set(int x, int y, int z, Material m) {
        world.getBlockAt(X + x, Y + y, z).setType(m, m == Material.DEEPSLATE_BRICK_WALL);
    }

    private void build() {
        for (int x = -HALF; x <= HALF; x++) for (int z = NEAR; z <= FAR; z++) {
            boolean path = z < NEAR + 3, edge = Math.abs(x) == HALF || z == FAR || z == NEAR + 3 && Math.abs(x) > 2;
            if (path && Math.abs(x) > 3) continue;
            for (int y = 1; y <= 12; y++) set(x, y, z, Material.AIR);
            set(x, 0, z, path ? Math.abs(x) == 3 ? Material.POLISHED_DEEPSLATE : Material.SMOOTH_QUARTZ : edge ? Material.POLISHED_DEEPSLATE : (x + z & 1) == 0 ? Material.POLISHED_DIORITE : Material.SMOOTH_STONE);
            if (path && Math.abs(x) == 3 || edge && !path) {
                boolean back = z == FAR;
                for (int y = 1; y <= 10; y++) set(x, y, z, back && y <= 9 ? y == 9 ? Material.POLISHED_DEEPSLATE : Material.DEEPSLATE_TILES : !back && y == 1 ? Material.DEEPSLATE_BRICK_WALL : Material.BARRIER);
                if (!back && !path && (x % 6 == 0 && z == NEAR + 3 || z % 6 == 0)) {
                    set(x, 1, z, Material.POLISHED_DEEPSLATE);
                    set(x, 2, z, Material.SEA_LANTERN);
                }
            }
        }
        // The way in, through the hall's south wall.
        for (int x = -2; x <= 2; x++) for (int y = 1; y <= 4; y++) set(x, y, 9, Math.abs(x) == 2 || y == 4 ? Material.POLISHED_DEEPSLATE : Material.AIR);
        set(0, 0, FAR - 2, Material.CHISELED_QUARTZ_BLOCK); // also how we know that it has been built
        pad(-7, Material.LIME_CONCRETE);
        pad(7, Material.ORANGE_CONCRETE);
    }

    private void pad(int x, Material m) {
        for (int dx = -1; dx <= 1; dx++) for (int dz = -1; dz <= 1; dz++) set(x + dx, 0, 27 + dz, m);
    }

    /** Gives every course its plate. The built-in ones stand along the back, the bots' own ones along the front. */
    void refresh() {
        world.getEntitiesByClass(TextDisplay.class).stream().filter(t -> t.getScoreboardTags().contains(TAG)).forEach(org.bukkit.entity.Entity::remove);
        signs.clear();
        shown.clear();
        List<String> old = new ArrayList<>(stands.keySet());
        Map<String, Stand> before = new HashMap<>(stands);
        stands.clear();
        int back = 0, own = 0;
        for (Course c : trials.courses.values()) {
            if (c.builtIn && back < 8) stands.put(c.id, new Stand(-21 + 6 * back++, FAR - 3, true));
            else if (!c.builtIn && own < OWN) {
                int i = own++;
                stands.put(c.id, i < 6 ? new Stand(i < 3 ? -22 + 6 * i : 10 + 6 * (i - 3), NEAR + 6, false) : new Stand(i < 9 ? -25 : 25, 22 + 5 * ((i - 6) % 3), false));
            }
        }
        for (String id : old) if (!stands.containsKey(id)) floor(before.get(id), false);
        for (var e : stands.entrySet()) {
            Course c = trials.courses.get(e.getKey());
            floor(e.getValue(), true);
            Stand s = e.getValue();
            text(c.id, s.x() + 0.5, 3.3, s.z() + (s.south() ? 1.4 : -0.4), s.south() ? 180 : 0, 0.8f, Component.text(c.title));
        }
        text("*title", 0.5, 7.2, FAR - 0.1, 180, 4, Component.text("SKILL TRIALS", NamedTextColor.GOLD));
        text("*sub", 0.5, 6.2, FAR - 0.1, 180, 1.4f, Component.text("Minigames: beat your best time, or the bots'", NamedTextColor.WHITE));
        text("*way", 0.5, 5.2, 8.9, 180, 1.4f, Component.text("Minigames: ", NamedTextColor.GRAY).append(Component.text("Skill Trials", NamedTextColor.GOLD)));
        text("*fair", -6.5, 2.4, 27.5, 180, 1, Component.text("Fair mode", NamedTextColor.GREEN).append(Component.newline()).append(Component.text("hacks don't count", NamedTextColor.WHITE)));
        text("*open", 7.5, 2.4, 27.5, 180, 1, Component.text("Open mode", NamedTextColor.GOLD).append(Component.newline()).append(Component.text("anything goes", NamedTextColor.WHITE)));
        if (own > 0) text("*own", 0.5, 5.2, NEAR + 3.6, 0, 1.4f, Component.text("Made by the bots' authors", NamedTextColor.LIGHT_PURPLE));
    }

    private void floor(Stand s, boolean on) {
        set(s.x(), 0, s.z(), on ? Material.GOLD_BLOCK : (s.x() + s.z() & 1) == 0 ? Material.POLISHED_DIORITE : Material.SMOOTH_STONE);
        set(s.x(), 1, s.z(), on ? Material.LIGHT_WEIGHTED_PRESSURE_PLATE : Material.AIR);
    }

    private void text(String id, double x, double y, double z, float yaw, float size, Component words) {
        signs.put(id, new Sign(new Location(world, X + x, Y + y, z, yaw, 0), size, words));
    }

    private TextDisplay spawn(Sign s) {
        return world.spawn(s.at(), TextDisplay.class, t -> {
            t.addScoreboardTag(TAG);
            t.setPersistent(false);
            t.setBillboard(Display.Billboard.FIXED);
            t.setLineWidth(150);
            t.setTransformation(new Transformation(new Vector3f(), new org.joml.Quaternionf(), new Vector3f(s.size()), new org.joml.Quaternionf()));
            t.text(s.words());
        });
    }

    /** Puts up missing signs and keeps the times on the stands right, while somebody is there to read them. */
    void show() {
        if (world.getPlayers().isEmpty()) return;
        for (var e : signs.entrySet()) {
            Location l = e.getValue().at();
            if (!world.isChunkLoaded(l.getBlockX() >> 4, l.getBlockZ() >> 4)) continue;
            TextDisplay d = shown.get(e.getKey());
            if (d == null || !d.isValid()) {
                if (d != null) d.remove();
                d = spawn(e.getValue());
                shown.put(e.getKey(), d);
            }
            if (!stands.containsKey(e.getKey())) continue;
            Component t = times(trials.courses.get(e.getKey()));
            if (!t.equals(d.text())) d.text(t);
        }
    }

    private Component times(Course c) {
        Trials.Best human = trials.best(c, true, b -> !b.bot()), bot = trials.best(c, true, Trials.Best::bot);
        return Component.text(c.title, NamedTextColor.GOLD).append(Component.newline())
            .append(Component.text("Player ", NamedTextColor.GRAY)).append(Component.text(human == null ? "-" : Trial.time(human.ms()), NamedTextColor.AQUA)).append(Component.newline())
            .append(Component.text("Bot ", NamedTextColor.GRAY)).append(Component.text(bot == null ? "-" : Trial.time(bot.ms()), NamedTextColor.LIGHT_PURPLE)).append(Component.newline())
            .append(Component.text("Par " + c.par + " s", NamedTextColor.WHITE));
    }

    /** The course on this plate, "+fair" or "+open" on the pads, or null. */
    String plate(Location l) {
        if (l.getWorld() != world || l.getBlockY() != Y + 1) return null;
        int x = l.getBlockX() - X, z = l.getBlockZ();
        if (Math.abs(z - 27) <= 1 && Math.abs(Math.abs(x) - 7) <= 1) return x < 0 ? "+fair" : "+open";
        for (var e : stands.entrySet()) if (e.getValue().x() == x && e.getValue().z() == z) return e.getKey();
        return null;
    }

    void send(Player p) {
        if (p.getWorld() == world) p.teleport(new Location(world, X + 0.5, Y + 1, NEAR + 6.5, 0, 0));
        else p.sendMessage(Component.text("Go to /world games first, then /trial lobby. Or pick a course with /trial from anywhere.", NamedTextColor.YELLOW));
    }
}
