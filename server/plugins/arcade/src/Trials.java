import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;
import java.util.stream.Stream;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;

/** The skill trials: which courses there are, everybody's times, and the commands. */
final class Trials {
    static final int CUSTOM = 24;
    private static final int KEEP_ROWS = 1500;

    record Best(String player, boolean bot, long ms, String run) {}

    record Menu(Inventory[] box, List<String> ids) implements InventoryHolder {
        @Override
        public Inventory getInventory() {
            return box[0];
        }
    }

    final Arcade arcade;
    final Path dir;
    /** Only touched on the server thread. */
    final Map<String, Course> courses = new LinkedHashMap<>();
    private final List<JsonObject> runs = new ArrayList<>(); // guarded by itself
    private final Set<String> bots = new HashSet<>();        // guarded by itself
    private final Set<UUID> openMode = new HashSet<>();
    private final Map<UUID, Long> plateWait = new HashMap<>();
    private final ExecutorService disk = Executors.newSingleThreadExecutor(r -> new Thread(r, "Trials disk"));
    private final SecureRandom random = new SecureRandom();
    private TrialLobby lobby;
    private TrialApi api;

    Trials(Arcade arcade, World world) {
        this.arcade = arcade;
        dir = arcade.getDataFolder().toPath().resolve("trials");
        try {
            Files.createDirectories(dir.resolve("courses"));
            Files.createDirectories(dir.resolve("runs"));
            try (var in = new InputStreamReader(arcade.getResource("trials.json"), StandardCharsets.UTF_8)) {
                for (JsonElement e : JsonParser.parseReader(in).getAsJsonArray()) {
                    JsonObject o = e.getAsJsonObject();
                    String id = o.get("id").getAsString();
                    courses.put(id, new Course(id, o, true, "server"));
                }
            }
            try (Stream<Path> all = Files.list(dir.resolve("courses"))) {
                for (Path f : all.filter(x -> x.toString().endsWith(".json")).sorted().toList()) {
                    try {
                        JsonObject o = JsonParser.parseString(Files.readString(f)).getAsJsonObject();
                        String id = f.getFileName().toString().replace(".json", "");
                        if (!courses.containsKey(id)) courses.put(id, new Course(id, o, false, o.has("by") ? o.get("by").getAsString() : "?"));
                    } catch (RuntimeException e) {
                        arcade.getLogger().warning("The course " + f.getFileName() + " does not work: " + e.getMessage());
                    }
                }
            }
            Path log = dir.resolve("runs.jsonl");
            if (Files.exists(log)) for (String line : Files.readAllLines(log)) {
                try {
                    runs.add(JsonParser.parseString(line).getAsJsonObject());
                } catch (RuntimeException e) {
                    // a line cut short by a crash
                }
            }
            Path b = dir.resolve("bots.txt");
            if (Files.exists(b)) bots.addAll(Files.readAllLines(b));
        } catch (Exception e) {
            arcade.getLogger().log(java.util.logging.Level.SEVERE, "The skill trials could not be loaded", e);
        }
        lobby = new TrialLobby(this, world);
        api = new TrialApi(this);
    }

    void close() {
        if (api != null) api.close();
        disk.shutdown();
        try {
            disk.awaitTermination(10, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    String newId() {
        return Long.toString(System.currentTimeMillis(), 36) + Integer.toString(random.nextInt(36 * 36), 36);
    }

    // ---- times ----

    /** Writes the run down. The list is kept in memory, the recording goes to its own file. */
    void keep(JsonObject meta, String rows) {
        synchronized (runs) {
            runs.add(meta);
        }
        String line = meta + "\n", id = meta.get("id").getAsString();
        disk.execute(() -> {
            try {
                Files.writeString(dir.resolve("runs.jsonl"), line, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                try (GZIPOutputStream z = new GZIPOutputStream(out)) {
                    z.write(rows.getBytes(StandardCharsets.UTF_8));
                }
                Files.write(dir.resolve("runs/" + id + ".jsonl.gz"), out.toByteArray());
                tidy();
            } catch (Exception e) {
                arcade.getLogger().warning("Could not save run " + id + ": " + e);
            }
        });
    }

    /** Old recordings go, except everybody's best ones. Their times stay. */
    private void tidy() throws java.io.IOException {
        List<Path> files;
        try (Stream<Path> all = Files.list(dir.resolve("runs"))) {
            files = new ArrayList<>(all.toList());
        }
        if (files.size() <= KEEP_ROWS) return;
        Map<String, JsonObject> best = new HashMap<>();
        for (JsonObject r : runs()) if (text(r, "status").equals("win")) {
            best.merge(text(r, "course") + "|" + text(r, "mode") + "|" + text(r, "player"), r, (a, b) -> a.get("ms").getAsLong() <= b.get("ms").getAsLong() ? a : b);
        }
        Set<String> stay = new HashSet<>();
        best.values().forEach(r -> stay.add(text(r, "id") + ".jsonl.gz"));
        files.sort(Comparator.comparing(f -> f.getFileName().toString())); // ids begin with the time
        for (Path f : files.subList(0, files.size() - KEEP_ROWS)) if (!stay.contains(f.getFileName().toString())) Files.deleteIfExists(f);
    }

    /** Null if there is no recording. */
    String rows(String id) throws java.io.IOException {
        Path f = dir.resolve("runs/" + id + ".jsonl.gz");
        if (!id.matches("[a-z0-9]{4,20}") || !Files.exists(f)) return null;
        try (GZIPInputStream in = new GZIPInputStream(new ByteArrayInputStream(Files.readAllBytes(f)))) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    List<JsonObject> runs() {
        synchronized (runs) {
            return new ArrayList<>(runs);
        }
    }

    static String text(JsonObject o, String k) {
        return o.has(k) ? o.get(k).getAsString() : "";
    }

    private Stream<JsonObject> on(Course c, boolean fair) {
        String mode = fair ? "fair" : "open";
        return runs().stream().filter(r -> text(r, "course").equals(c.id) && text(r, "version").equals(c.version) && text(r, "mode").equals(mode));
    }

    private static Best best(JsonObject r) {
        return new Best(text(r, "player"), r.has("bot") && r.get("bot").getAsBoolean(), text(r, "status").equals("win") ? r.get("ms").getAsLong() : -1, text(r, "id"));
    }

    Best best(Course c, boolean fair, Predicate<Best> who) {
        return on(c, fair).map(Trials::best).filter(b -> b.ms() >= 0 && who.test(b)).min(Comparator.comparingLong(Best::ms)).orElse(null);
    }

    /** Everybody's best time, the fastest first. */
    List<Best> top(Course c, boolean fair) {
        Map<String, Best> each = new HashMap<>();
        on(c, fair).map(Trials::best).filter(b -> b.ms() >= 0).forEach(b -> each.merge(b.player(), b, (x, y) -> x.ms() <= y.ms() ? x : y));
        return each.values().stream().sorted(Comparator.comparingLong(Best::ms)).toList();
    }

    List<Best> last(Course c, boolean fair, String player, int n) {
        List<Best> all = on(c, fair).map(Trials::best).filter(b -> b.player().equals(player)).toList();
        return all.subList(Math.max(0, all.size() - n), all.size()).reversed();
    }

    int tries(Course c, String player) {
        return (int) runs().stream().filter(r -> text(r, "course").equals(c.id) && text(r, "player").equals(player)).count();
    }

    boolean isBot(Player p) {
        synchronized (bots) {
            if (bots.contains(p.getName())) return true;
        }
        return arcade.isBot(p);
    }

    void markBot(String name, boolean bot) {
        List<String> now;
        synchronized (bots) {
            if (!(bot ? bots.add(name) : bots.remove(name))) return;
            now = List.copyOf(bots);
        }
        disk.execute(() -> {
            try {
                Files.write(dir.resolve("bots.txt"), now);
            } catch (Exception e) {
                arcade.getLogger().warning("Could not save bots.txt: " + e);
            }
        });
    }

    // ---- courses that bots' authors send ----

    void define(String id, JsonObject o) throws java.io.IOException {
        Course old = courses.get(id);
        if (old != null && old.builtIn) throw new IllegalArgumentException(id + " is built in. Choose another id");
        if (old == null && courses.values().stream().filter(c -> !c.builtIn).count() >= CUSTOM) throw new IllegalArgumentException("There are already " + CUSTOM + " own courses. Delete one first");
        Course c = new Course(id, o, false, text(o, "by").isEmpty() ? "?" : text(o, "by"));
        Files.writeString(dir.resolve("courses/" + id + ".json"), o.toString());
        courses.put(id, c);
        lobby.refresh();
    }

    boolean forget(String id) throws java.io.IOException {
        Course c = courses.get(id);
        if (c == null || c.builtIn) return false;
        Files.deleteIfExists(dir.resolve("courses/" + id + ".json"));
        courses.remove(id);
        lobby.refresh();
        return true;
    }

    // ---- playing ----

    boolean fair(Player p) {
        return !openMode.contains(p.getUniqueId());
    }

    void mode(Player p, boolean fair) {
        if (fair) openMode.remove(p.getUniqueId());
        else openMode.add(p.getUniqueId());
        p.sendMessage(Component.text(fair ? "Fair mode: times only count if a normal player could do it. Fly, speed and scaffold hacks are noticed."
            : "Open mode: anything goes, with its own records.", fair ? NamedTextColor.GREEN : NamedTextColor.YELLOW));
        if (arcade.matchOf(p) instanceof Trial t && t.fair != fair) {
            t.fair = fair;
            t.again(p);
        }
    }

    void start(Player p, Course c) {
        Match m = arcade.matchOf(p);
        if (m instanceof Trial t) {
            if (t.course == c) {
                t.fair = fair(p);
                t.again(p);
                return;
            }
            t.remove(p, false);
        }
        arcade.startTrial(p, c, fair(p));
    }

    void plate(Player p, org.bukkit.Location to) {
        String what = lobby == null ? null : lobby.plate(to);
        if (what == null || System.currentTimeMillis() - plateWait.getOrDefault(p.getUniqueId(), 0L) < 2000) return;
        plateWait.put(p.getUniqueId(), System.currentTimeMillis());
        Bukkit.getScheduler().runTask(arcade, () -> {
            if (!p.isOnline() || arcade.matchOf(p) != null) return;
            if (what.equals("+fair") || what.equals("+open")) mode(p, what.equals("+fair"));
            else if (courses.containsKey(what)) start(p, courses.get(what));
        });
    }

    void quit(Player p) {
        plateWait.remove(p.getUniqueId());
        openMode.remove(p.getUniqueId());
    }

    String lobbyPlace() {
        return TrialLobby.PLACE;
    }

    void everySecond() {
        lobby.show();
    }

    void shout(Component c, Player but) {
        for (Player o : Bukkit.getOnlinePlayers()) if (o != but && (o.getWorld() == arcade.world || o.getWorld().getName().equals(Arcade.LOBBY))) o.sendMessage(c);
    }

    boolean command(CommandSender s, String[] a) {
        if (a.length > 0 && a[0].equalsIgnoreCase("top")) return top(s, a.length > 1 ? a[1] : null);
        if (!(s instanceof Player p)) return Arcade.bad(s, "Only players can do that. Try /trial top");
        if (a.length == 0) {
            menu(p);
            return true;
        }
        switch (a[0].toLowerCase(Locale.ROOT)) {
            case "again" -> {
                if (!(arcade.matchOf(p) instanceof Trial t)) return Arcade.bad(p, "You are not on a course. Pick one with /trial");
                t.again(p);
                return true;
            }
            case "mode" -> {
                if (a.length != 2 || !a[1].matches("(?i)fair|open")) return Arcade.bad(p, "/trial mode fair or /trial mode open. You are in " + (fair(p) ? "fair" : "open") + " mode.");
                mode(p, a[1].equalsIgnoreCase("fair"));
                return true;
            }
            case "lobby" -> {
                if (arcade.matchOf(p) != null) return Arcade.bad(p, "/leave first.");
                lobby.send(p);
                return true;
            }
            default -> {
                Course c = courses.get(a[0].toLowerCase(Locale.ROOT));
                if (c == null) return Arcade.bad(p, "Courses: " + String.join(", ", courses.keySet()));
                if (a.length > 1 && a[1].matches("(?i)fair|open") && fair(p) != a[1].equalsIgnoreCase("fair")) {
                    if (a[1].equalsIgnoreCase("fair")) openMode.remove(p.getUniqueId());
                    else openMode.add(p.getUniqueId());
                }
                start(p, c);
                return true;
            }
        }
    }

    private boolean top(CommandSender s, String id) {
        Course c = id == null ? null : courses.get(id.toLowerCase(Locale.ROOT));
        if (c == null) {
            s.sendMessage(Component.text("Records (fair mode)", NamedTextColor.GOLD));
            for (Course x : courses.values()) {
                Best b = best(x, true, y -> true);
                s.sendMessage(Component.text("  " + x.title + ": ", NamedTextColor.WHITE).append(Component.text(b == null ? "nobody yet" : Trial.time(b.ms()) + " " + b.player(), NamedTextColor.YELLOW)));
            }
            return true;
        }
        for (boolean fair : new boolean[] {true, false}) {
            s.sendMessage(Component.text(c.title + (fair ? ", fair" : ", open"), NamedTextColor.GOLD));
            List<Best> l = top(c, fair);
            if (l.isEmpty()) s.sendMessage(Component.text("  nobody yet", NamedTextColor.GRAY));
            for (int i = 0; i < Math.min(8, l.size()); i++) s.sendMessage(Component.text("  " + (i + 1) + ". " + l.get(i).player() + (l.get(i).bot() ? " (bot)" : "") + "  ", NamedTextColor.WHITE).append(Component.text(Trial.time(l.get(i).ms()), NamedTextColor.YELLOW)));
        }
        return true;
    }

    List<String> words() {
        List<String> l = new ArrayList<>(List.of("again", "top", "mode", "lobby"));
        l.addAll(courses.keySet());
        return l;
    }

    private void menu(Player p) {
        List<String> ids = List.copyOf(courses.keySet());
        Inventory[] box = new Inventory[1];
        box[0] = Bukkit.createInventory(new Menu(box, ids), Math.min(54, (ids.size() + 8) / 9 * 9 + 9), Component.text("Skill Trials"));
        for (int i = 0; i < ids.size() && i < 45; i++) {
            Course c = courses.get(ids.get(i));
            Best mine = best(c, fair(p), b -> b.player().equals(p.getName())), all = best(c, fair(p), b -> true);
            ItemStack it = Arcade.item(icon(c), c.title, 1);
            it.editMeta(m -> m.lore(List.of(line(c.task), line("Par " + c.par + " s"), line("You: " + (mine == null ? "-" : Trial.time(mine.ms()))), line("Record: " + (all == null ? "-" : Trial.time(all.ms()) + " " + all.player())))));
            box[0].setItem(i, it);
        }
        int last = box[0].getSize() - 9;
        box[0].setItem(last + 3, Arcade.item(Material.LIME_CONCRETE, "Fair mode" + (fair(p) ? " (now)" : ""), 1));
        box[0].setItem(last + 5, Arcade.item(Material.ORANGE_CONCRETE, "Open mode" + (fair(p) ? "" : " (now)"), 1));
        p.openInventory(box[0]);
    }

    void click(Player p, Menu m, int slot) {
        int last = m.getInventory().getSize() - 9;
        if (slot == last + 3 || slot == last + 5) {
            Bukkit.getScheduler().runTask(arcade, () -> {
                p.closeInventory();
                mode(p, slot == last + 3);
            });
        } else if (slot >= 0 && slot < m.ids().size() && slot < last) {
            Bukkit.getScheduler().runTask(arcade, () -> {
                p.closeInventory();
                Course c = courses.get(m.ids().get(slot));
                if (c != null) start(p, c);
            });
        }
    }

    private static Component line(String s) {
        return Component.text(s, NamedTextColor.GRAY).decoration(TextDecoration.ITALIC, false);
    }

    static Material icon(Course c) {
        return switch (c.id) {
            case "river" -> Material.WATER_BUCKET;
            case "bridge" -> Material.COBBLESTONE;
            case "pillar" -> Material.LADDER;
            case "ship" -> Material.PURPUR_BLOCK;
            case "return" -> Material.POWERED_RAIL;
            case "terrain" -> Material.GRASS_BLOCK;
            case "enderman" -> Material.ENDER_PEARL;
            case "heads" -> Material.DRAGON_HEAD;
            default -> Material.PAPER;
        };
    }

    JsonArray live() {
        JsonArray a = new JsonArray();
        for (Match m : arcade.matches()) if (m instanceof Trial t) a.add(t.live());
        return a;
    }
}
