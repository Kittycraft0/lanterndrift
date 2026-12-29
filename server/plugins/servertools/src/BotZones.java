import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Location;
import org.bukkit.command.CommandSender;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.entity.Animals;
import org.bukkit.entity.ArmorStand;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Hanging;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.entity.Vehicle;
import org.bukkit.entity.AbstractVillager;
import org.bukkit.event.Cancellable;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockIgniteEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.hanging.HangingBreakByEntityEvent;
import org.bukkit.event.player.PlayerArmorStandManipulateEvent;
import org.bukkit.event.player.PlayerBucketEmptyEvent;
import org.bukkit.event.player.PlayerBucketFillEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.plugin.java.JavaPlugin;

/** /nobots: areas where bots may walk but not change anything. */
final class BotZones implements Listener {
    private record Zone(String world, int x, int z, int radius) {
        boolean has(Location l) {
            return l.getWorld().getName().equals(world) && Math.abs(l.getBlockX() - x) <= radius && Math.abs(l.getBlockZ() - z) <= radius;
        }
    }

    private final JavaPlugin plugin;
    private final Path file;
    private final Map<String, Zone> zones = new TreeMap<>();
    private final TreeSet<String> bots = new TreeSet<>(); // lower case, may end in *
    private final Map<UUID, Long> told = new HashMap<>();

    BotZones(JavaPlugin plugin) {
        this.plugin = plugin;
        file = plugin.getDataFolder().toPath().resolve("nobots.yml");
        YamlConfiguration y = YamlConfiguration.loadConfiguration(file.toFile());
        bots.addAll(y.getStringList("bots"));
        ConfigurationSection z = y.getConfigurationSection("zones");
        if (z != null) for (String k : z.getKeys(false)) {
            zones.put(k, new Zone(z.getString(k + ".world"), z.getInt(k + ".x"), z.getInt(k + ".z"), z.getInt(k + ".radius")));
        }
    }

    private void save() {
        YamlConfiguration y = new YamlConfiguration();
        y.set("bots", new ArrayList<>(bots));
        zones.forEach((k, v) -> {
            y.set("zones." + k + ".world", v.world());
            y.set("zones." + k + ".x", v.x());
            y.set("zones." + k + ".z", v.z());
            y.set("zones." + k + ".radius", v.radius());
        });
        try {
            Files.createDirectories(file.getParent());
            y.save(file.toFile());
        } catch (Exception e) {
            plugin.getLogger().warning("Could not save nobots.yml: " + e);
        }
    }

    boolean isBot(Player p) {
        if (ServerTools.isBot(p)) return true;
        String n = p.getName().toLowerCase(Locale.ROOT);
        for (String b : bots) if (b.endsWith("*") ? n.startsWith(b.substring(0, b.length() - 1)) : n.equals(b)) return true;
        return false;
    }

    // ---- command ----

    boolean command(CommandSender s, String[] a) {
        if (!Ranks.atLeast(s, "operator")) return Say.bad(s, "Only operators and up can do that.");
        if (a.length == 0) return list(s);
        String what = a[0].toLowerCase(Locale.ROOT);
        if (what.equals("add") && (a.length == 2 || a.length == 3)) {
            if (!(s instanceof Player p)) return Say.bad(s, "Stand in the middle of the area, in the game.");
            if (!a[1].matches("[A-Za-z0-9_-]{1,32}")) return Say.bad(s, "Use a simple name, like base.");
            int r;
            try {
                r = a.length == 3 ? Integer.parseInt(a[2]) : 30;
            } catch (NumberFormatException e) {
                return false;
            }
            if (r < 1 || r > 1000) return Say.bad(s, "Pick a distance from 1 to 1000 blocks.");
            Location l = p.getLocation();
            zones.put(a[1].toLowerCase(Locale.ROOT), new Zone(l.getWorld().getName(), l.getBlockX(), l.getBlockZ(), r));
            save();
            Say.good(s, "Bots can no longer change anything within " + r + " blocks of here, at any height.");
            if (bots.isEmpty()) Say.bad(s, "No players are marked as bots yet: /nobots mark NAME");
            return true;
        }
        if (what.equals("remove") && a.length == 2) {
            if (zones.remove(a[1].toLowerCase(Locale.ROOT)) == null) return Say.bad(s, "There is no area called " + a[1] + ".");
            save();
            return Say.good(s, "Removed " + a[1] + ".");
        }
        if (what.equals("mark") && a.length == 2) {
            var known = a[1].contains("*") ? null : Say.find(a[1]);
            String name = (known == null || known.getName() == null ? a[1] : known.getName()).toLowerCase(Locale.ROOT);
            if (name.startsWith("*") || !name.matches("[^*]{2,17}\\*?")) return Say.bad(s, "Use a name, or the start of one: /nobots mark .Evo*");
            bots.add(name);
            save();
            return Say.good(s, name + " counts as a bot now.");
        }
        if (what.equals("unmark") && a.length == 2) {
            String n = a[1].toLowerCase(Locale.ROOT);
            if (!bots.remove(n) && !bots.remove("." + n) && !bots.remove("+" + n)) return Say.bad(s, a[1] + " was not marked.");
            save();
            return Say.good(s, a[1] + " no longer counts as a bot.");
        }
        return false;
    }

    private boolean list(CommandSender s) {
        s.sendMessage(Component.text("Areas where bots can't change things: " + (zones.isEmpty() ? "none" : ""), NamedTextColor.GOLD));
        zones.forEach((k, z) -> s.sendMessage(Component.text("  " + k + ": " + z.radius() + " blocks around " + z.x() + ", " + z.z()
            + " in " + z.world(), NamedTextColor.WHITE)));
        s.sendMessage(Component.text("Bots: ", NamedTextColor.GOLD).append(Component.text(
            (bots.isEmpty() ? "" : String.join(", ", bots) + ", ") + "and every /bot player", NamedTextColor.WHITE)));
        s.sendMessage(Component.text("/nobots add NAME DISTANCE, remove NAME, mark PLAYER, unmark PLAYER", NamedTextColor.GRAY));
        return true;
    }

    List<String> complete(CommandSender s, String[] a) {
        if (a.length == 1) return List.of("add", "remove", "mark", "unmark").stream().filter(x -> x.startsWith(a[0].toLowerCase())).toList();
        if (a.length != 2) return List.of();
        return switch (a[0].toLowerCase()) {
            case "mark" -> Say.names(s, a[1]);
            case "unmark" -> List.copyOf(bots);
            case "remove" -> List.copyOf(zones.keySet());
            default -> List.of();
        };
    }

    // ---- the rule ----

    private void check(Cancellable event, Entity by, Location at) {
        if (zones.isEmpty()) return;
        if (by instanceof Projectile pr && pr.getShooter() instanceof Entity s) by = s;
        if (!(by instanceof Player p)) return;
        for (Map.Entry<String, Zone> z : zones.entrySet()) {
            if (!z.getValue().has(at)) continue;
            if (!isBot(p)) return;
            event.setCancelled(true);
            long now = System.currentTimeMillis();
            if (now - told.getOrDefault(p.getUniqueId(), 0L) > 5000) {
                told.put(p.getUniqueId(), now);
                Zone a = z.getValue();
                Say.bad(p, "Bots can't change anything here. This area is " + a.radius() + " blocks around " + a.x() + ", " + a.z() + ".");
            }
            return;
        }
    }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void on(BlockBreakEvent e) { check(e, e.getPlayer(), e.getBlock().getLocation()); }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void on(BlockPlaceEvent e) { check(e, e.getPlayer(), e.getBlock().getLocation()); }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void on(BlockIgniteEvent e) { check(e, e.getPlayer(), e.getBlock().getLocation()); }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void on(PlayerBucketEmptyEvent e) { check(e, e.getPlayer(), e.getBlock().getLocation()); }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void on(PlayerBucketFillEvent e) { check(e, e.getPlayer(), e.getBlock().getLocation()); }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void on(HangingBreakByEntityEvent e) { check(e, e.getRemover(), e.getEntity().getLocation()); }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void on(PlayerArmorStandManipulateEvent e) { check(e, e.getPlayer(), e.getRightClicked().getLocation()); }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void on(PlayerInteractEntityEvent e) {
        if (isOwned(e.getRightClicked())) check(e, e.getPlayer(), e.getRightClicked().getLocation());
    }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void on(EntityDamageByEntityEvent e) {
        if (isOwned(e.getEntity())) check(e, e.getDamager(), e.getEntity().getLocation()); // monsters are fair game
    }

    private static boolean isOwned(Entity e) {
        return e instanceof Animals || e instanceof AbstractVillager || e instanceof Hanging || e instanceof ArmorStand || e instanceof Vehicle;
    }

    /** Chests, trampling crops, and tools that change blocks (hoes, axes, flint and steel). Doors still work. */
    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void on(PlayerInteractEvent e) {
        if (e.getClickedBlock() == null || zones.isEmpty()) return;
        boolean chest = e.getAction() == Action.RIGHT_CLICK_BLOCK && e.getClickedBlock().getState(false) instanceof InventoryHolder;
        boolean trample = e.getAction() == Action.PHYSICAL && e.getClickedBlock().getType() == org.bukkit.Material.FARMLAND;
        String item = e.getItem() == null ? "" : e.getItem().getType().getKey().getKey();
        boolean tool = e.getAction() == Action.RIGHT_CLICK_BLOCK && item.matches(".*_(hoe|axe|shovel)|flint_and_steel|bone_meal|fire_charge|.*_spawn_egg|end_crystal");
        if (chest || trample || tool) check(e, e.getPlayer(), e.getClickedBlock().getLocation());
    }
}
