import com.google.gson.Gson;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Stream;
import org.bukkit.Bukkit;
import org.bukkit.Statistic;
import org.bukkit.entity.Player;
import org.bukkit.plugin.java.JavaPlugin;

/** Writes everyone's score where the map's web page can read it. */
final class Dashboard {
    private static final Path WEB = Path.of("bluemap", "web");

    /** Short names keep the file small: there are hundreds of players. No positions; the map has those. */
    private record Row(String n, String u, boolean on, int s, int d, double p, long seen, Double hp, Double alive, String w) {}

    private record Saved(long stats, long adv, Score score, int deaths, double hours) {}

    private record Live(double hp, double alive, String world) {}

    private final JavaPlugin plugin;
    private final Vanish vanish;
    private final Map<UUID, Saved> cache = new HashMap<>();
    private final Map<UUID, String> names = new HashMap<>(); // only used by the writer
    private boolean busy;

    Dashboard(JavaPlugin plugin, Vanish vanish) {
        this.plugin = plugin;
        this.vanish = vanish;
        Bukkit.getScheduler().runTaskTimer(plugin, this::update, 200, 20 * 20);
    }

    private void update() {
        Path players = ServerTools.playersFolder();
        if (busy || players == null || !Files.isDirectory(WEB)) return;
        Map<UUID, Live> live = new HashMap<>();
        for (Player p : Bukkit.getOnlinePlayers()) {
            if (vanish.is(p)) continue;
            live.put(p.getUniqueId(), new Live(Math.round(p.getHealth()) / 2.0, tenth(p.getStatistic(Statistic.TIME_SINCE_DEATH) / 72000.0), Worlds.label(p.getWorld())));
        }
        busy = true;
        Bukkit.getScheduler().runTaskAsynchronously(plugin, () -> {
            try {
                write(players, live);
            } catch (Exception e) {
                plugin.getLogger().warning("Could not update the score page: " + e);
            } finally {
                Bukkit.getScheduler().runTask(plugin, () -> busy = false);
            }
        });
    }

    private void write(Path players, Map<UUID, Live> live) throws Exception {
        List<Row> rows = new ArrayList<>();
        if (!Files.isDirectory(players.resolve("stats"))) return;
        try (Stream<Path> files = Files.list(players.resolve("stats"))) {
            for (Path f : files.toList()) {
                UUID id;
                try {
                    id = UUID.fromString(f.getFileName().toString().replace(".json", ""));
                } catch (IllegalArgumentException e) {
                    continue;
                }
                String name = names.computeIfAbsent(id, i -> Bukkit.getOfflinePlayer(i).getName()); // reads a file the first time
                if (name == null) continue;
                Path adv = players.resolve("advancements").resolve(id + ".json");
                long t1 = Files.getLastModifiedTime(f).toMillis(), t2 = Files.exists(adv) ? Files.getLastModifiedTime(adv).toMillis() : 0;
                Saved s = cache.get(id);
                if (s == null || s.stats() != t1 || s.adv() != t2) { // read only what changed
                    Score score = Score.load(players, id);
                    if (score == null) continue;
                    s = new Saved(t1, t2, score, score.rawDeaths(), score.hours());
                    cache.put(id, s);
                }
                Live l = live.get(id);
                rows.add(new Row(name, id.toString(), l != null, s.score().total(), s.deaths(), tenth(s.hours()), t1 / 1000,
                    l == null ? null : l.hp(), l == null ? null : l.alive(), l == null ? null : l.world()));
            }
        }
        rows.sort(Comparator.comparingInt(Row::s).reversed());
        Path out = WEB.resolve("players");
        Files.createDirectories(out);
        Path tmp = out.resolve("players.json.tmp");
        Files.writeString(tmp, new Gson().toJson(Map.of("time", System.currentTimeMillis() / 1000, "players", rows)));
        Files.move(tmp, out.resolve("players.json"), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        for (String f : List.of("players.js", "players.css")) {
            try (var in = plugin.getResource(f)) {
                byte[] now = in.readAllBytes();
                if (!Files.exists(out.resolve(f)) || !java.util.Arrays.equals(now, Files.readAllBytes(out.resolve(f)))) Files.write(out.resolve(f), now);
            }
        }
    }

    private static double tenth(double d) {
        return Math.round(d * 10) / 10.0;
    }
}
