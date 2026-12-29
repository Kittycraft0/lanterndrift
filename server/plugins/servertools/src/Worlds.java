import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Statistic;
import org.bukkit.World;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Display;
import org.bukkit.entity.Player;
import org.bukkit.entity.TextDisplay;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.event.world.WorldLoadEvent;
import org.bukkit.generator.ChunkGenerator;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.scoreboard.Criteria;
import org.bukkit.scoreboard.Objective;

/**
 * /world: move between survival (with its nether and end) and the minigame worlds. Multiverse-Inventories
 * keeps separate inventories; this remembers where people were, and their game mode.
 */
final class Worlds implements Listener {
    static final String LOBBY = "games";
    private static final long COMBAT_MS = 10_000;

    /** Empty worlds, for places that are built by hand. */
    static final class Empty extends ChunkGenerator {
        @Override
        public Location getFixedSpawnLocation(World world, java.util.Random random) {
            return new Location(world, 0.5, 65, 0.5);
        }
    }

    private record Menu(Inventory[] box, List<String> worlds) implements InventoryHolder {
        @Override
        public Inventory getInventory() {
            return box[0];
        }
    }

    private final JavaPlugin plugin;
    private final NamespacedKey placeKey, modeKey;
    private final Map<UUID, Long> hurt = new HashMap<>();

    Worlds(JavaPlugin plugin) {
        this.plugin = plugin;
        placeKey = new NamespacedKey(plugin, "survival_place");
        modeKey = new NamespacedKey(plugin, "survival_mode");
        Bukkit.getScheduler().runTask(plugin, () -> {
            World w = Bukkit.getWorld(LOBBY);
            if (w != null) prepare(w);
        });
    }

    /** The main world, its nether and its end. */
    static boolean isSurvival(World w) {
        String main = Bukkit.getWorlds().getFirst().getName();
        return w.getName().equals(main) || w.getName().equals(main + "_nether") || w.getName().equals(main + "_the_end");
    }

    static String label(World w) {
        if (!isSurvival(w)) return w.getName().equals(LOBBY) || w.getName().equals("arena") ? "Minigames" : title(w.getName());
        return switch (w.getEnvironment()) {
            case NETHER -> "Nether";
            case THE_END -> "End";
            default -> "Overworld";
        };
    }

    private static String title(String s) {
        s = s.replace('_', ' ');
        return s.substring(0, 1).toUpperCase(Locale.ROOT) + s.substring(1);
    }

    static List<String> choices() {
        List<String> out = new ArrayList<>(List.of("survival"));
        for (World w : Bukkit.getWorlds()) if (!isSurvival(w) && !w.getName().equals("arena")) out.add(w.getName()); // the arena belongs to the minigames
        return out;
    }

    boolean command(CommandSender sender, String[] a) {
        if (!(sender instanceof Player p)) return Say.bad(sender, "Only players can do that.");
        if (a.length > 1) return false;
        if (a.length == 0) {
            menu(p);
            return true;
        }
        for (String c : choices()) {
            if (c.equalsIgnoreCase(a[0]) || c.equals(LOBBY) && a[0].equalsIgnoreCase("minigames")) {
                go(p, c);
                return true;
            }
        }
        return Say.bad(p, "Worlds: " + String.join(", ", choices()));
    }

    private void menu(Player p) {
        List<String> worlds = choices();
        Inventory[] box = new Inventory[1];
        box[0] = Bukkit.createInventory(new Menu(box, worlds), Math.min(54, (worlds.size() + 8) / 9 * 9), Component.text("Pick a world"));
        for (int i = 0; i < Math.min(54, worlds.size()); i++) {
            String w = worlds.get(i);
            boolean survival = w.equals("survival");
            ItemStack icon = new ItemStack(survival ? Material.GRASS_BLOCK : w.equals(LOBBY) ? Material.NETHER_STAR : Material.ENDER_EYE);
            long here = Bukkit.getOnlinePlayers().stream().filter(p::canSee)
                .filter(o -> survival ? isSurvival(o.getWorld()) : o.getWorld().getName().equals(w) || w.equals(LOBBY) && o.getWorld().getName().equals("arena")).count();
            icon.editMeta(m -> {
                m.displayName(Component.text(survival ? "Survival" : label(Bukkit.getWorld(w)), NamedTextColor.GREEN).decoration(TextDecoration.ITALIC, false));
                m.lore(List.of(Component.text(here + (here == 1 ? " player" : " players"), NamedTextColor.GRAY).decoration(TextDecoration.ITALIC, false)));
            });
            box[0].setItem(i, icon);
        }
        p.openInventory(box[0]);
    }

    private void go(Player p, String choice) {
        boolean toSurvival = choice.equals("survival");
        boolean inSurvival = isSurvival(p.getWorld());
        if (toSurvival ? inSurvival : p.getWorld().getName().equals(choice)) {
            Say.bad(p, "You are already there.");
            return;
        }
        if (inSurvival && p.getGameMode() != GameMode.CREATIVE && p.getGameMode() != GameMode.SPECTATOR) { // no escaping a fight or a fall
            if (System.currentTimeMillis() - hurt.getOrDefault(p.getUniqueId(), 0L) < COMBAT_MS) {
                Say.bad(p, "You were just hurt. Wait 10 seconds.");
                return;
            }
            if (p.getFallDistance() > 1 || !((org.bukkit.entity.Entity) p).isOnGround() && !p.isInWater() && !p.isGliding() && p.getVehicle() == null) {
                Say.bad(p, "Stand still on the ground first.");
                return;
            }
        }
        Location to = toSurvival ? remembered(p) : Bukkit.getWorld(choice).getSpawnLocation().add(0.5, 0, 0.5);
        p.leaveVehicle();
        p.eject();
        p.teleportAsync(to, PlayerTeleportEvent.TeleportCause.PLUGIN).thenAccept(ok -> {
            if (!ok) Say.bad(p, "That did not work. Try again.");
            else if (!toSurvival) Say.good(p, "Your survival items are safe and wait for you. /world survival to go back.");
        });
    }

    private Location remembered(Player p) {
        String s = p.getPersistentDataContainer().get(placeKey, PersistentDataType.STRING);
        if (s != null) {
            String[] a = s.split(" ");
            World w = Bukkit.getWorld(a[0]);
            if (w != null) {
                return new Location(w, Double.parseDouble(a[1]), Double.parseDouble(a[2]), Double.parseDouble(a[3]),
                    Float.parseFloat(a[4]), Float.parseFloat(a[5]));
            }
        }
        return Bukkit.getWorlds().getFirst().getSpawnLocation().add(0.5, 0, 0.5);
    }

    // ---- remembering where people were, however they leave ----

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onTeleport(PlayerTeleportEvent event) {
        Location f = event.getFrom(), t = event.getTo();
        if (f.getWorld() == t.getWorld() || !isSurvival(f.getWorld()) || isSurvival(t.getWorld())) return;
        Player p = event.getPlayer();
        p.getPersistentDataContainer().set(placeKey, PersistentDataType.STRING, String.join(" ", f.getWorld().getName(),
            "" + f.getX(), "" + f.getY(), "" + f.getZ(), "" + f.getYaw(), "" + f.getPitch()));
        p.getPersistentDataContainer().set(modeKey, PersistentDataType.STRING, p.getGameMode().name());
    }

    @EventHandler(priority = EventPriority.HIGH)
    public void onChanged(PlayerChangedWorldEvent event) {
        Player p = event.getPlayer();
        boolean was = isSurvival(event.getFrom()), is = isSurvival(p.getWorld());
        p.setFallDistance(0);
        if (is && !was) {
            String mode = p.getPersistentDataContainer().get(modeKey, PersistentDataType.STRING);
            p.setGameMode(mode == null ? GameMode.SURVIVAL : GameMode.valueOf(mode));
        } else if (p.getWorld().getName().equals(LOBBY)) {
            p.setGameMode(GameMode.ADVENTURE);
        }
    }

    @EventHandler
    public void onRespawn(PlayerRespawnEvent event) {
        World w = event.getPlayer().getWorld();
        if (!isSurvival(w)) event.setRespawnLocation(w.getSpawnLocation().add(0.5, 0, 0.5));
    }

    /** Deaths in a minigame do not count on the survival death counter. */
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onDeath(org.bukkit.event.entity.PlayerDeathEvent event) {
        Player p = event.getEntity();
        if (isSurvival(p.getWorld())) return;
        Map<Objective, Integer> before = new HashMap<>();
        for (Objective o : Bukkit.getScoreboardManager().getMainScoreboard().getObjectives()) {
            if (o.getTrackedCriteria().equals(Criteria.DEATH_COUNT)) before.put(o, o.getScore(p.getName()).getScore());
        }
        // The game adds the death after this event, to the counter and to the statistics /score reads.
        int deaths = p.getStatistic(Statistic.DEATHS), alive = p.getStatistic(Statistic.TIME_SINCE_DEATH);
        Player killer = p.getKiller();
        int kills = killer == null ? 0 : killer.getStatistic(Statistic.PLAYER_KILLS);
        Bukkit.getScheduler().runTask(plugin, () -> {
            before.forEach((o, n) -> o.getScore(p.getName()).setScore(n));
            p.setStatistic(Statistic.DEATHS, deaths);
            p.setStatistic(Statistic.TIME_SINCE_DEATH, alive);
            if (killer != null) killer.setStatistic(Statistic.PLAYER_KILLS, kills);
        });
    }

    // ---- the lobby ----

    @EventHandler
    public void onLoad(WorldLoadEvent event) {
        if (event.getWorld().getName().equals(LOBBY)) Bukkit.getScheduler().runTask(plugin, () -> prepare(event.getWorld()));
    }

    private void prepare(World w) {
        if (Bukkit.getPluginManager().getPlugin("Arcade") == null) w.setSpawnLocation(0, 65, 0); // it has its own hall
        w.setTime(6000);
        w.setStorm(false);
        w.setPVP(false);
        if (Bukkit.getPluginManager().getPlugin("Arcade") != null || !w.getBlockAt(0, 64, 0).getType().isAir()) return; // built already, maybe changed by hand since
        for (int x = -12; x <= 12; x++) for (int z = -12; z <= 12; z++) {
            double far = Math.sqrt(x * x + z * z);
            if (far > 12.3) continue;
            w.getBlockAt(x, 64, z).setType(far > 11 ? Material.SEA_LANTERN : (x + z & 1) == 0 ? Material.POLISHED_ANDESITE : Material.SMOOTH_STONE, false);
            if (far > 11) for (int y = 65; y < 68; y++) w.getBlockAt(x, y, z).setType(Material.BARRIER, false);
        }
        w.spawn(new Location(w, 0.5, 67.5, 6.5), TextDisplay.class, t -> {
            t.text(Component.text("Minigames", NamedTextColor.GOLD).append(Component.newline())
                .append(Component.text("Type /world to go somewhere else", NamedTextColor.WHITE)));
            t.setBillboard(Display.Billboard.CENTER);
        });
    }

    @EventHandler(ignoreCancelled = true)
    public void onHurt(EntityDamageEvent event) {
        if (!(event.getEntity() instanceof Player p)) return;
        if (isSurvival(p.getWorld())) {
            if (event.getFinalDamage() > 0) hurt.put(p.getUniqueId(), System.currentTimeMillis());
        } else if (p.getWorld().getName().equals(LOBBY)) {
            if (event.getCause() == EntityDamageEvent.DamageCause.KILL) return;
            event.setCancelled(true);
            if (event.getCause() == EntityDamageEvent.DamageCause.VOID) {
                p.setFallDistance(0);
                p.teleport(p.getWorld().getSpawnLocation().add(0.5, 0, 0.5));
            }
        }
    }

    @EventHandler
    public void onQuit(PlayerQuitEvent event) {
        hurt.remove(event.getPlayer().getUniqueId());
    }

    @EventHandler
    public void onClick(InventoryClickEvent event) {
        if (!(event.getView().getTopInventory().getHolder(false) instanceof Menu m)) return;
        event.setCancelled(true);
        int slot = event.getRawSlot();
        if (slot < 0 || slot >= m.worlds().size() || !(event.getWhoClicked() instanceof Player p)) return;
        Bukkit.getScheduler().runTask(plugin, () -> {
            p.closeInventory();
            if (choices().contains(m.worlds().get(slot))) go(p, m.worlds().get(slot));
        });
    }

    @EventHandler
    public void onDrag(InventoryDragEvent event) {
        if (event.getView().getTopInventory().getHolder(false) instanceof Menu) event.setCancelled(true);
    }
}
