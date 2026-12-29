import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.OfflinePlayer;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.plugin.java.JavaPlugin;

/** /deaths: where and how someone last died, with the hits that led up to it. */
final class Deaths implements Listener {
    private static final int KEEP = 10;
    private static final long WINDOW_MS = 20_000;

    private record Hit(long at, String by, double hearts, double left) {}

    private final JavaPlugin plugin;
    private final Path folder;
    private final Map<UUID, Deque<Hit>> recent = new HashMap<>();

    Deaths(JavaPlugin plugin) {
        this.plugin = plugin;
        folder = plugin.getDataFolder().toPath().resolve("deaths");
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onHit(EntityDamageEvent event) {
        if (!(event.getEntity() instanceof Player p) || event.getFinalDamage() <= 0 || !Worlds.isSurvival(p.getWorld())) return;
        Deque<Hit> hits = recent.computeIfAbsent(p.getUniqueId(), k -> new ArrayDeque<>());
        long now = System.currentTimeMillis();
        hits.removeIf(h -> now - h.at() > WINDOW_MS);
        if (hits.size() >= 12) hits.removeFirst();
        double lost = Math.min(event.getFinalDamage(), p.getHealth());
        hits.addLast(new Hit(now, source(event), lost / 2, (p.getHealth() - lost) / 2));
    }

    private static String source(EntityDamageEvent event) {
        if (event instanceof EntityDamageByEntityEvent e) {
            Entity by = e.getDamager();
            if (by instanceof Projectile pr) {
                return (pr.getShooter() instanceof Entity s ? plain(s) + "'s " : "") + pr.getType().getKey().getKey().replace('_', ' ');
            }
            return plain(by);
        }
        return event.getCause().name().toLowerCase().replace('_', ' ');
    }

    private static String plain(Entity e) {
        return e instanceof Player p ? p.getName() : e.getType().getKey().getKey().replace('_', ' ');
    }

    @EventHandler
    public void onQuit(PlayerQuitEvent event) {
        recent.remove(event.getPlayer().getUniqueId());
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onDeath(PlayerDeathEvent event) {
        Player p = event.getEntity();
        Deque<Hit> hits = recent.remove(p.getUniqueId());
        if (!Worlds.isSurvival(p.getWorld())) return;
        long now = System.currentTimeMillis();
        StringBuilder story = new StringBuilder();
        if (hits != null) for (Hit h : hits) {
            if (now - h.at() > WINDOW_MS) continue;
            if (!story.isEmpty()) story.append('|');
            story.append(String.format("%.1fs before: %s, -%.1f hearts, %.1f left", (now - h.at()) / 1000.0, h.by(), h.hearts(), h.left()));
        }
        Component message = event.deathMessage();
        String how = message == null ? p.getName() + " died" : PlainTextComponentSerializer.plainText().serialize(message);
        String chest = p.hasMetadata("deathchest") ? p.getMetadata("deathchest").getFirst().asString() : "";
        for (var m : List.copyOf(p.getMetadata("deathchest"))) p.removeMetadata("deathchest", m.getOwningPlugin());
        Location at = p.getLocation();
        String line = String.join("\t", "" + now, Worlds.label(at.getWorld()), at.getBlockX() + " " + at.getBlockY() + " " + at.getBlockZ(),
            clean(how), chest, clean(story.toString()));
        Path file = folder.resolve(p.getUniqueId() + ".txt");
        Bukkit.getScheduler().runTaskAsynchronously(plugin, () -> save(file, line));
    }

    private static String clean(String s) {
        return s.replaceAll("[\\t\\r\\n]", " ");
    }

    private synchronized void save(Path file, String line) {
        try {
            Files.createDirectories(folder);
            List<String> all = new ArrayList<>(Files.exists(file) ? Files.readAllLines(file) : List.of());
            all.addFirst(line);
            Files.write(file, all.subList(0, Math.min(KEEP, all.size())));
        } catch (Exception e) {
            plugin.getLogger().warning("Could not save a death: " + e);
        }
    }

    boolean command(CommandSender to, String[] a) {
        if (a.length > 2) return false;
        int which = 0;
        String name = null;
        for (String s : a) {
            if (s.matches("[1-9]|10") && which == 0) which = Integer.parseInt(s);
            else name = s;
        }
        if (name == null && !(to instanceof Player)) return false;
        OfflinePlayer who = name == null ? (Player) to : Say.find(name);
        if (who == null) return Say.bad(to, "Nobody called " + name + " has joined yet.");
        boolean self = to instanceof Player p && p.getUniqueId().equals(who.getUniqueId());
        if (!self && !Ranks.atLeast(to, "admin")) return Say.bad(to, "You can only see your own deaths.");
        List<String> all;
        synchronized (this) {
            try {
                Path file = folder.resolve(who.getUniqueId() + ".txt");
                all = Files.exists(file) ? Files.readAllLines(file) : List.of();
            } catch (Exception e) {
                return Say.bad(to, "Could not read the deaths: " + e.getMessage());
            }
        }
        if (all.isEmpty()) return Say.good(to, "No deaths recorded" + (self ? "" : " for " + who.getName()) + ". Only deaths from now on are kept.");
        if (which > all.size()) return Say.bad(to, "Only " + all.size() + " deaths are kept.");
        if (which == 0 && all.size() == 1) which = 1;
        if (which == 0) {
            to.sendMessage(Component.text("Last deaths of " + who.getName(), NamedTextColor.GOLD));
            for (int i = 0; i < all.size(); i++) {
                String[] d = all.get(i).split("\t", -1);
                String cmd = "/deaths " + (self ? "" : who.getName() + " ") + (i + 1);
                to.sendMessage(Say.click((i + 1) + ". ", NamedTextColor.YELLOW, cmd, true)
                    .append(Component.text(d[3] + " ", NamedTextColor.WHITE))
                    .append(Component.text(ago(d[0]) + ", " + d[1] + " " + d[2], NamedTextColor.GRAY)));
            }
            to.sendMessage(Component.text("/deaths 1 shows the newest one in detail", NamedTextColor.GRAY));
            return true;
        }
        String[] d = all.get(which - 1).split("\t", -1);
        to.sendMessage(Component.text(d[3], NamedTextColor.GOLD));
        to.sendMessage(Component.text("  When: " + ago(d[0]), NamedTextColor.GRAY));
        to.sendMessage(Component.text("  Where: " + d[1] + ", " + d[2], NamedTextColor.GRAY));
        to.sendMessage(Component.text("  Chest: " + (d[4].isEmpty() ? "none" : "placed at " + d[4]), NamedTextColor.GRAY));
        if (!d[5].isEmpty()) {
            to.sendMessage(Component.text("  What happened:", NamedTextColor.GRAY));
            for (String h : d[5].split("\\|")) to.sendMessage(Component.text("    " + h, NamedTextColor.WHITE));
        }
        return true;
    }

    private static String ago(String then) {
        long m = (System.currentTimeMillis() - Long.parseLong(then)) / 60_000;
        return m < 1 ? "just now" : m < 60 ? m + " min ago" : m < 2880 ? m / 60 + " h ago" : m / 1440 + " days ago";
    }
}
