import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.stream.Stream;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.OfflinePlayer;
import org.bukkit.World;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.plugin.java.JavaPlugin;

/** This server's own commands, bot rules, and pausing world saves while tools/backup.sh copies the world. */
public class ServerTools extends JavaPlugin implements Listener {
    private static final long MAX_PAUSE_MS = 20 * 60_000L;

    private record Entry(String name, Score score) {}

    private final Path signal = Path.of("backups", ".signal");
    private volatile Path players;
    private long pausedAt;
    private final Help help = new Help();
    private Vanish vanish;
    private Deaths deaths;
    private Worlds worlds;
    private BotZones zones;
    private boolean[] autosave;

    @Override
    public void onEnable() {
        RemoteConsole.start(this);
        vanish = new Vanish(this);
        deaths = new Deaths(this);
        worlds = new Worlds(this);
        zones = new BotZones(this);
        for (Listener l : List.of(this, help, vanish, deaths, worlds, zones, new Heads(this))) {
            getServer().getPluginManager().registerEvents(l, this);
        }
        new Dashboard(this, vanish);
        Ranks.setUpGroups();
        getServer().getScheduler().runTaskTimer(this, this::backupSignal, 20, 20);
    }

    /** Lets Multiverse make empty worlds: "-g ServerTools". */
    @Override
    public org.bukkit.generator.ChunkGenerator getDefaultWorldGenerator(String world, String id) {
        return new Worlds.Empty();
    }

    /** The world's "players" folder. Looked up when needed: on a new world it does not exist at startup. */
    static Path playersFolder() {
        Path p = Bukkit.getWorlds().getFirst().getWorldFolder().toPath().toAbsolutePath();
        while (p != null && !Files.exists(p.resolve("level.dat"))) p = p.getParent();
        return p == null ? null : p.resolve("players");
    }

    // ---- fake players ----

    /** Bots get their items back when they respawn, so dropping them too would duplicate them. */
    @EventHandler(priority = EventPriority.LOWEST)
    public void onBotDeath(PlayerDeathEvent event) {
        if (!isBot(event.getEntity())) return;
        event.setKeepInventory(true);
        event.getDrops().clear();
    }

    /** Carpet Fake Players has no public way to ask, and does not always set its "NPC" tag. */
    /** Used by the minigames for "/game force duel bots". */
    public boolean isMarkedBot(Player p) {
        return zones.isBot(p);
    }

    static boolean isBot(Player p) {
        if (p.hasMetadata("NPC")) return true;
        try {
            return p.getClass().getMethod("getHandle").invoke(p).getClass().getName().contains("FakePlayerFactory");
        } catch (ReflectiveOperationException e) {
            return false;
        }
    }

    /** No bots named after a real or dotted player. */
    @EventHandler(ignoreCancelled = true)
    public void onBotCommand(PlayerCommandPreprocessEvent event) {
        String[] a = event.getMessage().trim().split("\\s+");
        if (!a[0].toLowerCase(Locale.ROOT).matches("/([a-z0-9_-]+:)?bot")) return;
        for (int i = 2; i < a.length; i++) {
            if (!a[1].toLowerCase(Locale.ROOT).matches("spawn|original|rejoin")) return;
            OfflinePlayer real = Bukkit.getOfflinePlayerIfCached(a[i]);
            OfflinePlayer dotted = Bukkit.getOfflinePlayerIfCached("." + a[i]);
            if (a[i].matches("[.*+].*") || dotted != null || real != null && real.getUniqueId().version() == 4) {
                event.setCancelled(true);
                event.getPlayer().sendMessage(Component.text("A player already uses that name. Pick another one for your bot.", NamedTextColor.RED));
                return;
            }
        }
    }

    @Override
    public void onDisable() {
        if (pausedAt != 0) resume();
    }

    // ---- backups: the script creates "request"; we save, pause saving, and answer with "ready" ----

    private void backupSignal() {
        Path request = signal.resolve("request");
        Path ready = signal.resolve("ready");
        try {
            boolean wanted = Files.exists(request);
            if (pausedAt == 0 && wanted) {
                List<World> worlds = Bukkit.getWorlds();
                autosave = new boolean[worlds.size()];
                Bukkit.savePlayers();
                for (int i = 0; i < worlds.size(); i++) {
                    autosave[i] = worlds.get(i).isAutoSave();
                    worlds.get(i).save(true);
                    worlds.get(i).setAutoSave(false);
                }
                pausedAt = System.currentTimeMillis();
                Files.createFile(ready);
                getLogger().info("Saving is paused for a backup");
            } else if (pausedAt != 0 && (!wanted || System.currentTimeMillis() - pausedAt > MAX_PAUSE_MS)) {
                resume();
                Files.deleteIfExists(request);
                Files.deleteIfExists(ready);
            }
        } catch (Exception e) {
            getLogger().warning("Backup signal failed: " + e);
        }
    }

    private void resume() {
        List<World> worlds = Bukkit.getWorlds();
        for (int i = 0; i < worlds.size(); i++) worlds.get(i).setAutoSave(i >= autosave.length || autosave[i]);
        pausedAt = 0;
    }

    // ---- /score ----

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        switch (command.getName()) {
            case "world": return worlds.command(sender, args);
            case "deaths": return deaths.command(sender, args);
            case "nobots": return zones.command(sender, args);
            case "rank": return help.rank(sender, args);
            case "vanish": return sender instanceof Player p ? vanish.toggle(p) : Say.bad(sender, "Only players can do that.");
            default: break;
        }
        if (args.length > 1 || (args.length == 0 && !(sender instanceof Player))) return false;
        players = playersFolder();
        if (players == null) return true;
        Bukkit.savePlayers(); // so the files are up to date
        String who = args.length == 0 ? sender.getName() : args[0];
        Bukkit.getScheduler().runTaskAsynchronously(this, () -> {
            if (who.equalsIgnoreCase("top")) top(sender);
            else one(sender, who);
        });
        return true;
    }

    private void one(CommandSender to, String who) {
        Player online = Bukkit.getPlayerExact(who);
        if (online == null) online = Bukkit.getPlayerExact("." + who);
        if (online == null) online = Bukkit.getPlayerExact("+" + who); // Roblox
        OfflinePlayer p = online != null ? online : Bukkit.getOfflinePlayerIfCached(who);
        if (p == null) p = Bukkit.getOfflinePlayerIfCached("." + who);
        if (p == null) p = Bukkit.getOfflinePlayerIfCached("+" + who);
        Score s = p == null ? null : Score.load(players, p.getUniqueId());
        if (s == null) {
            to.sendMessage(Component.text("No score for " + who + " yet.", NamedTextColor.RED));
            return;
        }
        to.sendMessage(Component.text(p.getName() + "'s score: ", NamedTextColor.GOLD)
            .append(Component.text(s.total(), NamedTextColor.YELLOW)));
        line(to, "Staying alive", s.alive());
        line(to, "Time played", s.played());
        line(to, "Advancements", s.advancements());
        line(to, "Mobs killed", s.mobs());
        line(to, "Distance travelled", s.explored());
        line(to, "Mining and crafting", s.work());
        line(to, "Farming, trading, fishing", s.kind());
        line(to, "Deaths", -s.deaths());
        line(to, "Players killed", -s.murders());
    }

    private static void line(CommandSender to, String what, int points) {
        if (points == 0) return;
        to.sendMessage(Component.text("  " + what + ": ", NamedTextColor.GRAY)
            .append(Component.text((points > 0 ? "+" : "") + points, points > 0 ? NamedTextColor.GREEN : NamedTextColor.RED)));
    }

    private void top(CommandSender to) {
        List<Entry> all = new ArrayList<>();
        try (Stream<Path> files = Files.list(players.resolve("stats"))) {
            for (Path f : files.toList()) {
                String id = f.getFileName().toString().replace(".json", "");
                UUID uuid;
                try {
                    uuid = UUID.fromString(id);
                } catch (IllegalArgumentException e) {
                    continue;
                }
                Score s = Score.load(players, uuid);
                String name = s == null ? null : Bukkit.getOfflinePlayer(uuid).getName();
                if (name != null) all.add(new Entry(name, s));
            }
        } catch (Exception e) {
            getLogger().warning("Could not read statistics: " + e);
        }
        all.sort(Comparator.comparingInt((Entry e) -> e.score().total()).reversed());
        to.sendMessage(Component.text("Top scores", NamedTextColor.GOLD));
        for (int i = 0; i < Math.min(10, all.size()); i++) {
            to.sendMessage(Component.text("  " + (i + 1) + ". ", NamedTextColor.GRAY)
                .append(Component.text(all.get(i).name() + " ", NamedTextColor.WHITE))
                .append(Component.text(all.get(i).score().total(), NamedTextColor.YELLOW)));
        }
    }

    @Override
    public List<String> onTabComplete(CommandSender sender, Command command, String label, String[] args) {
        switch (command.getName()) {
            case "world": return args.length == 1 ? Worlds.choices().stream().filter(w -> w.startsWith(args[0].toLowerCase(Locale.ROOT))).toList() : List.of();
            case "deaths": return args.length == 1 && Ranks.atLeast(sender, "admin") ? Say.names(sender, args[0]) : List.of();
            case "nobots": return zones.complete(sender, args);
            case "rank": return Help.completeRank(sender, args);
            case "vanish": return List.of();
            default: break;
        }
        if (args.length != 1) return List.of();
        String typed = args[0].toLowerCase(Locale.ROOT);
        return Stream.concat(Stream.of("top"), Say.names(sender, "").stream())
            .filter(s -> s.toLowerCase(Locale.ROOT).startsWith(typed)).toList();
    }
}
