import com.destroystokyo.paper.event.player.PlayerAdvancementCriterionGrantEvent;
import java.io.File;
import java.lang.reflect.Method;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Stream;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.GameRules;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.WorldCreator;
import org.bukkit.block.Block;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.entity.TNTPrimed;
import org.bukkit.entity.Villager;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.CreatureSpawnEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.entity.FoodLevelChangeEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.player.PlayerBedEnterEvent;
import org.bukkit.event.player.PlayerBucketEmptyEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerPortalEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.generator.ChunkGenerator;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;
import org.bukkit.plugin.java.JavaPlugin;

/** Minigames: a hall of portals, waiting rooms, and a freshly made map for every match. */
public class Arcade extends JavaPlugin implements Listener {
    static final String ARENA = "arena", LOBBY = "games";
    private static final long INVITE_MS = 60_000, COMBAT_MS = 10_000;

    private record Invite(UUID from, Kind kind, long at) {}

    private record Menu(Inventory[] box) implements InventoryHolder {
        @Override
        public Inventory getInventory() {
            return box[0];
        }
    }

    World world;
    private Hall hall;
    private Trials trials;
    private final List<Match> matches = new ArrayList<>();
    private final Map<UUID, List<Invite>> invites = new HashMap<>();
    private final Map<UUID, Long> hurt = new HashMap<>(), portalWait = new HashMap<>();
    private NamespacedKey originKey;
    private YamlConfiguration data;
    private int ticks;

    @Override
    public void onEnable() {
        originKey = new NamespacedKey(this, "origin");
        data = YamlConfiguration.loadConfiguration(new File(getDataFolder(), "data.yml"));
        World lobby = Bukkit.getWorld(LOBBY);
        if (lobby == null) {
            getLogger().severe("There is no world called \"" + LOBBY + "\", so there are no minigames.");
            getServer().getPluginManager().disablePlugin(this);
            return;
        }
        // Maps are made fresh for each match. Start empty, in case the server stopped in the middle of one.
        deleteOldArena(lobby.getWorldFolder().toPath().toAbsolutePath().normalize().resolveSibling(ARENA));
        world = new WorldCreator(ARENA).generator(new ChunkGenerator() {
            @Override
            public Location getFixedSpawnLocation(World w, java.util.Random r) {
                return new Location(w, 0.5, Match.Y + 1, 0.5);
            }
        }).generateStructures(false).createWorld();
        world.save(); // so that its id is on disk
        world.setAutoSave(false);
        world.setTime(6000);
        world.setGameRule(GameRules.ADVANCE_TIME, false);
        world.setGameRule(GameRules.ADVANCE_WEATHER, false);
        world.setGameRule(GameRules.SPAWN_MOBS, false);
        world.setGameRule(GameRules.LOCATOR_BAR, false); // it would point at the hiders
        world.setGameRule(GameRules.RANDOM_TICK_SPEED, 0);
        world.setGameRule(GameRules.SHOW_DEATH_MESSAGES, false);
        world.setGameRule(GameRules.KEEP_INVENTORY, true);
        world.setPVP(true);
        getServer().getPluginManager().registerEvents(this, this);
        Bukkit.getScheduler().runTaskTimer(this, this::tick, 1, 1);
        Bukkit.getScheduler().runTaskLater(this, () -> {
            hall = new Hall(lobby);
            trials = new Trials(this, lobby);
        }, 5); // after ServerTools has set up that world
    }

    /**
     * Only the blocks go. The rest has the world's id, which players who were in a game during a crash need: without it
     * they would log in at the survival spawn, still with the game's inventory, and never get their own things back.
     */
    private void deleteOldArena(Path folder) {
        if (!folder.getFileName().toString().equals(ARENA)) return;
        for (String part : List.of("region", "entities", "poi")) {
            Path dir = folder.resolve(part);
            if (!Files.isDirectory(dir)) continue;
            try (Stream<Path> all = Files.walk(dir)) {
                for (Path p : all.sorted(Comparator.reverseOrder()).toList()) Files.delete(p);
            } catch (Exception e) {
                getLogger().warning("Could not empty the old arena world: " + e);
            }
        }
    }

    /** Should not happen: someone who was in a game logged in to survival. Keep the copy of their own things that is still there. */
    private void keepCopy(Player p) {
        Path file = getDataFolder().toPath().resolveSibling("Multiverse-Inventories/groups/default/" + p.getName() + ".json");
        Path copy = getDataFolder().toPath().resolve("lost/" + p.getName() + "-" + System.currentTimeMillis() + ".json");
        try {
            Files.createDirectories(copy.getParent());
            Files.copy(file, copy);
            getLogger().severe(p.getName() + " was in a game when the server stopped and did not get their own things back. They are in " + copy);
        } catch (Exception e) {
            getLogger().severe(p.getName() + " was in a game when the server stopped, and their things could not be copied: " + e);
        }
        p.getPersistentDataContainer().remove(originKey);
    }

    @Override
    public void onDisable() {
        for (Match m : matches) for (Player p : m.online()) {
            undisguise(p);
            p.setScoreboard(Bukkit.getScoreboardManager().getMainScoreboard());
            if (p.isOnline()) sendBack(p);
        }
        if (trials != null) trials.close();
    }

    private void tick() {
        ticks++;
        for (Match m : List.copyOf(matches)) {
            try {
                m.tick();
            } catch (RuntimeException e) {
                getLogger().log(java.util.logging.Level.SEVERE, "A " + m.kind.title + " match broke and was stopped", e);
                m.enter(m.state.ordinal() < Match.State.CLEARING.ordinal() ? Match.State.CLEARING : Match.State.GONE);
            }
        }
        matches.removeIf(m -> m.state == Match.State.GONE);
        if (hall != null && ticks % 20 == 0) for (Kind k : Kind.GAMES) {
            int waiting = 0, playing = 0;
            for (Match m : matches) if (m.kind == k) {
                if (m.state == Match.State.WAITING) waiting += m.members.size();
                else playing += m.alive.size();
            }
            hall.show(k, waiting, playing);
        }
        if (trials != null && ticks % 40 == 0) trials.everySecond();
        for (Player p : world.getPlayers()) { // nobody should be left standing in an empty arena
            if (ticks % 40 == 0 && matchOf(p) == null && !p.isOp()) sendBack(p);
        }
    }

    // ---- small things the matches use ----

    static ItemStack item(Material m, String name, int n) {
        ItemStack i = new ItemStack(m, n);
        i.editMeta(x -> x.displayName(Component.text(name, NamedTextColor.GREEN).decoration(TextDecoration.ITALIC, false)));
        return i;
    }

    boolean inArena(Player p) {
        return p.getWorld() == world;
    }

    Match matchOf(Player p) {
        for (Match m : matches) if (m.members.contains(p.getUniqueId())) return m;
        return null;
    }

    boolean huntSize() {
        return data.getBoolean("hunt-size", false);
    }

    /** FunKit does the disguises. */
    void disguise(Player p, Material m, boolean resize) {
        call("FunKit", "disguise", new Class<?>[] {Player.class, org.bukkit.block.data.BlockData.class, boolean.class}, p, m.createBlockData(), resize);
    }

    void undisguise(Player p) {
        call("FunKit", "undisguise", new Class<?>[] {Player.class}, p);
    }

    boolean isBot(Player p) {
        return Boolean.TRUE.equals(call("ServerTools", "isMarkedBot", new Class<?>[] {Player.class}, p));
    }

    private Object call(String plugin, String method, Class<?>[] types, Object... args) {
        Plugin x = Bukkit.getPluginManager().getPlugin(plugin);
        if (x == null || !x.isEnabled()) return null;
        try {
            Method m = x.getClass().getMethod(method, types);
            return m.invoke(x, args);
        } catch (ReflectiveOperationException e) {
            getLogger().warning(plugin + "." + method + " did not work: " + e);
            return null;
        }
    }

    void won(Kind k, List<String> names) {
        for (String n : names) {
            String path = "wins." + n.replace('.', '~') + "." + k.id(); // dots would split the path
            data.set(path, data.getInt(path) + 1);
        }
        save();
    }

    private void save() {
        try {
            data.save(new File(getDataFolder(), "data.yml"));
        } catch (Exception e) {
            getLogger().warning("Could not save data.yml: " + e);
        }
    }

    // ---- getting in and out ----

    private static boolean isSurvival(World w) {
        String main = Bukkit.getWorlds().getFirst().getName();
        return w.getName().equals(main) || w.getName().equals(main + "_nether") || w.getName().equals(main + "_the_end");
    }

    /** Null if they can come, otherwise why not. */
    private String cannotJoin(Player p, boolean forced) {
        if (matchOf(p) != null) return "is already in a game";
        if (p.hasMetadata("vanished")) return "is not online";
        if (p.isDead()) return "is dead right now";
        if (forced || !isSurvival(p.getWorld()) || p.getGameMode() == GameMode.CREATIVE || p.getGameMode() == GameMode.SPECTATOR) return null;
        if (System.currentTimeMillis() - hurt.getOrDefault(p.getUniqueId(), 0L) < COMBAT_MS) return "was just hurt, so wait 10 seconds";
        if (p.getFallDistance() > 1 || !((Entity) p).isOnGround() && !p.isInWater() && p.getVehicle() == null) return "has to stand on the ground first";
        return null;
    }

    private static String you(String why) {
        return "You can't join: " + why.replaceFirst("^is ", "you are ").replaceFirst("^was ", "you were ").replaceFirst("^has ", "you have ") + ".";
    }

    private void enter(Match m, Player p) {
        if (p.getWorld() != world) {
            Location l = p.getLocation();
            // Kept on the player, so it also works after a crash or a disconnect.
            p.getPersistentDataContainer().set(originKey, PersistentDataType.STRING, isSurvival(l.getWorld())
                ? String.join(" ", l.getWorld().getName(), "" + l.getX(), "" + l.getY(), "" + l.getZ(), "" + l.getYaw(), "" + l.getPitch()) : LOBBY);
        }
        m.add(p);
        if (p.getWorld() != world) p.getPersistentDataContainer().remove(originKey); // something stopped the teleport
    }

    /** Back to where they came from. Survival items come back with the world change. */
    void sendBack(Player p) {
        Location to = Bukkit.getWorld(LOBBY).getSpawnLocation();
        String s = p.getPersistentDataContainer().get(originKey, PersistentDataType.STRING);
        if (s != null && !s.equals(LOBBY)) {
            String[] a = s.split(" ");
            World w = Bukkit.getWorld(a[0]);
            if (w != null) to = new Location(w, Double.parseDouble(a[1]), Double.parseDouble(a[2]), Double.parseDouble(a[3]), Float.parseFloat(a[4]), Float.parseFloat(a[5]));
        }
        if (p.getWorld() != world) return;
        p.closeInventory();
        p.getInventory().clear();
        p.setItemOnCursor(null);
        for (var e : p.getActivePotionEffects()) p.removePotionEffect(e.getType());
        p.setHealth(p.getAttribute(org.bukkit.attribute.Attribute.MAX_HEALTH).getValue());
        p.setFireTicks(0);
        p.setFallDistance(0);
        p.setGameMode(GameMode.ADVENTURE); // ServerTools puts the survival game mode back
        p.teleport(to);
        p.getPersistentDataContainer().remove(originKey);
    }

    private Match create(Kind k, boolean open) {
        int slot = 0;
        while (taken(slot)) slot++;
        Match m = k.create(this, slot, open);
        matches.add(m);
        return m;
    }

    void startTrial(Player p, Course c, boolean fair) {
        String why = cannotJoin(p, false);
        if (why != null) {
            bad(p, you(why));
            return;
        }
        int slot = 0;
        while (taken(slot)) slot++;
        Trial t = new Trial(this, trials, slot, c, fair);
        matches.add(t);
        enter(t, p);
        // Back to the trials' own corner, rather than to the portals.
        if (LOBBY.equals(p.getPersistentDataContainer().get(originKey, PersistentDataType.STRING))) {
            p.getPersistentDataContainer().set(originKey, PersistentDataType.STRING, trials.lobbyPlace());
        }
    }

    private boolean taken(int slot) {
        return matches.stream().anyMatch(m -> m.slot == slot);
    }

    List<Match> matches() {
        return matches;
    }

    private void join(Player p, Kind k) {
        String why = cannotJoin(p, false);
        if (why != null) {
            bad(p, you(why));
            return;
        }
        Match m = matches.stream().filter(x -> x.kind == k && x.open && x.joinable()).findFirst().orElseGet(() -> create(k, true));
        boolean first = m.members.isEmpty();
        enter(m, p);
        if (first) for (Player o : Bukkit.getOnlinePlayers()) if (o.getWorld().getName().equals(LOBBY)) {
            o.sendMessage(link(p.getName() + " is waiting for " + k.title + ". ", "[Join]", "/game join " + k.id()));
        }
    }

    private static Component link(String text, String button, String command) {
        return Component.text(text, NamedTextColor.YELLOW).append(Component.text(button, NamedTextColor.GREEN)
            .clickEvent(ClickEvent.runCommand(command)).hoverEvent(HoverEvent.showText(Component.text(command))));
    }

    // ---- commands ----

    @Override
    public boolean onCommand(CommandSender s, Command command, String label, String[] a) {
        switch (command.getName()) {
            case "leave" -> {
                return s instanceof Player p ? leave(p) : bad(s, "Only players can do that.");
            }
            case "shop" -> {
                if (!(s instanceof Player p)) return bad(s, "Only players can do that.");
                if (!(matchOf(p) instanceof BedWars b)) return bad(p, "The shop is only for BedWars.");
                if (a.length == 0) b.openShop(p);
                else b.buy(p, a[0]);
                return true;
            }
            case "duel" -> {
                return duel(s, a);
            }
            case "trial" -> {
                return trials == null ? bad(s, "Not ready yet.") : trials.command(s, a);
            }
            default -> { }
        }
        if (a.length == 0) {
            if (!(s instanceof Player p)) return false;
            menu(p);
            return true;
        }
        switch (a[0].toLowerCase(Locale.ROOT)) {
            case "join" -> {
                if (!(s instanceof Player p) || a.length != 2) return false;
                Kind k = Kind.of(a[1]);
                if (k == null) return bad(s, "Games: " + names());
                join(p, k);
                return true;
            }
            case "leave" -> {
                return s instanceof Player p ? leave(p) : false;
            }
            case "invite" -> {
                if (!(s instanceof Player p) || a.length != 3) return bad(s, "/game invite PLAYER GAME");
                Kind k = Kind.of(a[2]);
                return k == null ? bad(s, "Games: " + names()) : invite(p, a[1], k);
            }
            case "accept" -> {
                return s instanceof Player p ? accept(p, a.length > 1 ? a[1] : null) : false;
            }
            case "deny" -> {
                return s instanceof Player p ? deny(p, a.length > 1 ? a[1] : null) : false;
            }
            case "list" -> {
                if (matches.isEmpty()) return good(s, "No games are running. Games: " + names());
                for (Match m : matches) good(s, m.title() + ": " + m.members.size() + (m.members.size() == 1 ? " player, " : " players, ") + (m.state == Match.State.WAITING ? "waiting" : "playing"));
                return true;
            }
            case "top" -> {
                return top(s, a.length > 1 ? Kind.of(a[1]) : null);
            }
            case "block" -> {
                if (!(s instanceof Player p) || !(matchOf(p) instanceof Hunt h)) return bad(s, "That is only for Block Hunt.");
                if (a.length == 1) h.openPicker(p);
                else h.choose(p, Material.matchMaterial(a[1]));
                return true;
            }
            case "start" -> {
                if (!s.hasPermission("arcade.force")) return bad(s, "Only operators and up can do that.");
                Match m = s instanceof Player p ? matchOf(p) : null;
                if (m == null) return bad(s, "You are not waiting for a game.");
                return m.startNow() ? true : bad(s, "It needs at least " + m.kind.min + " players.");
            }
            case "force" -> {
                return force(s, a);
            }
            case "stop" -> {
                if (!s.hasPermission("arcade.force")) return bad(s, "Only operators and up can do that.");
                Kind k = a.length > 1 ? Kind.of(a[1]) : null;
                int n = 0;
                for (Match m : matches) if ((k == null ? a.length == 1 || a[1].equalsIgnoreCase("all") : m.kind == k) && m.state.ordinal() < Match.State.CLEARING.ordinal()) {
                    m.sayPlain("The game was stopped");
                    m.enter(Match.State.CLEARING);
                    n++;
                }
                return good(s, "Stopped " + n + (n == 1 ? " game." : " games."));
            }
            case "huntsize" -> {
                if (!s.hasPermission("arcade.force")) return bad(s, "Only operators and up can do that.");
                if (a.length != 2 || !a[1].matches("(?i)on|off")) return bad(s, "/game huntsize on|off: whether hiders shrink to the size of their block. It is " + (huntSize() ? "on" : "off") + ".");
                data.set("hunt-size", a[1].equalsIgnoreCase("on"));
                save();
                return good(s, huntSize() ? "Hiders now shrink to the size of their block." : "Hiders now keep their normal size.");
            }
            default -> {
                Kind k = Kind.of(a[0]); // "/game duel" is short for join
                if (k == null || !(s instanceof Player p) || a.length != 1) return false;
                join(p, k);
                return true;
            }
        }
    }

    private static String names() {
        return String.join(", ", Arrays.stream(Kind.GAMES).map(Kind::id).toList());
    }

    private boolean leave(Player p) {
        Match m = matchOf(p);
        if (m == null) return bad(p, "You are not in a game. Use /world to change worlds.");
        m.remove(p, true);
        return good(p, "You left " + m.title() + ".");
    }

    private Player find(CommandSender by, String name) {
        Player p = Bukkit.getPlayerExact(name);
        if (p == null) p = Bukkit.getPlayerExact("." + name);
        if (p == null) p = Bukkit.getPlayerExact("+" + name); // Roblox
        return p != null && by instanceof Player b && !b.canSee(p) ? null : p;
    }

    private boolean duel(CommandSender s, String[] a) {
        if (!(s instanceof Player p)) return bad(s, "Only players can do that. Try /game force duel NAME NAME");
        if (a.length < 1 || a.length > 2) return false;
        if (a[0].equalsIgnoreCase("accept")) return accept(p, a.length > 1 ? a[1] : null);
        if (a[0].equalsIgnoreCase("deny")) return deny(p, a.length > 1 ? a[1] : null);
        Kind k = a.length == 2 ? Kind.of(a[1]) : Kind.DUEL;
        return k == null ? bad(p, "Games: " + names()) : invite(p, a[0], k);
    }

    private boolean invite(Player from, String name, Kind k) {
        Player to = find(from, name);
        if (to == null) return bad(from, name + " is not online.");
        if (to == from) return bad(from, "You can't invite yourself.");
        List<Invite> l = invites.computeIfAbsent(to.getUniqueId(), x -> new ArrayList<>());
        l.removeIf(i -> i.from().equals(from.getUniqueId()) || System.currentTimeMillis() - i.at() > INVITE_MS);
        if (l.size() >= 5) return bad(from, to.getName() + " has too many invitations right now.");
        l.add(new Invite(from.getUniqueId(), k, System.currentTimeMillis()));
        String cmd = "/duel accept " + from.getName();
        to.sendMessage(link(from.getName() + (k == Kind.DUEL ? " challenges you to a duel. " : " invites you to " + k.title + ". "), "[Accept]", cmd)
            .append(Component.text(" or type " + cmd, NamedTextColor.GRAY)));
        return good(from, "Invited " + to.getName() + " to " + k.title + ". They have a minute to accept.");
    }

    private Invite take(Player p, String from) {
        List<Invite> l = invites.getOrDefault(p.getUniqueId(), new ArrayList<>());
        l.removeIf(i -> System.currentTimeMillis() - i.at() > INVITE_MS || Bukkit.getPlayer(i.from()) == null);
        for (int i = l.size() - 1; i >= 0; i--) {
            String n = Bukkit.getPlayer(l.get(i).from()).getName();
            if (from == null || n.equalsIgnoreCase(from) || n.equalsIgnoreCase("." + from) || n.equalsIgnoreCase("+" + from)) return l.remove(i);
        }
        return null;
    }

    private boolean accept(Player p, String from) {
        String why = cannotJoin(p, false); // before using up the invitation
        if (why != null) return bad(p, you(why));
        Invite i = take(p, from);
        if (i == null) return bad(p, "Nobody has invited you, or it is too late.");
        Player host = Bukkit.getPlayer(i.from());
        // Someone the host already plays with? Then join them, if there is room.
        Match m = matchOf(host);
        if (m == null || m.kind != i.kind() || !m.joinable()) {
            String theirs = cannotJoin(host, false);
            if (theirs != null) {
                bad(host, p.getName() + " accepted, but " + you(theirs).toLowerCase(Locale.ROOT));
                return bad(p, host.getName() + " " + theirs + ".");
            }
            m = create(i.kind(), false);
            enter(m, host);
        }
        enter(m, p);
        return true;
    }

    private boolean deny(Player p, String from) {
        Invite i = take(p, from);
        if (i == null) return bad(p, "Nobody has invited you.");
        bad(Bukkit.getPlayer(i.from()), p.getName() + " does not want to play.");
        return good(p, "Declined.");
    }

    /** /game force GAME name name ... | bots | all */
    private boolean force(CommandSender s, String[] a) {
        if (!s.hasPermission("arcade.force")) return bad(s, "Only operators and up can do that.");
        Kind k = a.length > 1 ? Kind.of(a[1]) : null;
        if (k == null || a.length < 3) return bad(s, "/game force GAME PLAYER PLAYER... Instead of names you can say bots or all. Games: " + names());
        Set<Player> who = new LinkedHashSet<>();
        for (int i = 2; i < a.length; i++) {
            String n = a[i];
            if (n.equalsIgnoreCase("all") || n.equalsIgnoreCase("bots")) {
                for (Player p : Bukkit.getOnlinePlayers()) if (n.equalsIgnoreCase("all") || isBot(p)) who.add(p);
            } else if (n.equalsIgnoreCase("me") && s instanceof Player p) {
                who.add(p);
            } else {
                Player p = find(s, n);
                if (p == null) return bad(s, n + " is not online.");
                who.add(p);
            }
        }
        List<Player> ready = new ArrayList<>();
        for (Player p : who) {
            String why = cannotJoin(p, true);
            if (why == null) ready.add(p);
            else bad(s, "Skipped " + p.getName() + ": " + why + ".");
        }
        if (ready.size() < k.min) {
            return bad(s, k.title + " needs at least " + k.min + " players, and that is only " + ready.size() + "."
                + (Arrays.asList(a).contains("bots") ? " Mark bots with /nobots mark NAME." : ""));
        }
        // More people than fit: several matches at once, so "duel bots" pairs them all up.
        java.util.Collections.shuffle(ready);
        int games = 0;
        while (ready.size() >= k.min) {
            int n = Math.min(k.max, ready.size());
            if (ready.size() - n > 0 && ready.size() - n < k.min && n - (k.min - (ready.size() - n)) >= k.min) n -= k.min - (ready.size() - n);
            Match m = create(k, false);
            for (Player p : List.copyOf(ready.subList(0, n))) enter(m, p);
            ready = new ArrayList<>(ready.subList(n, ready.size()));
            games++;
        }
        for (Player p : ready) good(s, p.getName() + " is left over and sits this one out.");
        return good(s, "Started " + (games == 1 ? "a " + k.title + " game." : games + " " + k.title + " games."));
    }

    private boolean top(CommandSender s, Kind k) {
        ConfigurationSection w = data.getConfigurationSection("wins");
        Map<String, Integer> all = new HashMap<>();
        if (w != null) for (String n : w.getKeys(false)) {
            int sum = 0;
            for (Kind x : Kind.GAMES) if (k == null || x == k) sum += w.getInt(n + "." + x.id());
            if (sum > 0) all.put(n.replace('~', '.'), sum);
        }
        s.sendMessage(Component.text("Most wins" + (k == null ? "" : " in " + k.title), NamedTextColor.GOLD));
        if (all.isEmpty()) return good(s, "  nobody yet");
        all.entrySet().stream().sorted(Map.Entry.<String, Integer>comparingByValue().reversed()).limit(10)
            .forEach(e -> s.sendMessage(Component.text("  " + e.getKey() + ": ", NamedTextColor.WHITE).append(Component.text(e.getValue(), NamedTextColor.YELLOW))));
        return true;
    }

    private static boolean good(CommandSender to, String text) {
        to.sendMessage(Component.text(text, NamedTextColor.GREEN));
        return true;
    }

    static boolean bad(CommandSender to, String text) {
        to.sendMessage(Component.text(text, NamedTextColor.RED));
        return true;
    }

    @Override
    public List<String> onTabComplete(CommandSender s, Command command, String label, String[] a) {
        String typed = a[a.length - 1].toLowerCase(Locale.ROOT);
        Stream<String> games = Arrays.stream(Kind.GAMES).map(Kind::id);
        Stream<String> people = Bukkit.getOnlinePlayers().stream().filter(p -> !(s instanceof Player b) || b.canSee(p)).map(Player::getName);
        boolean op = s.hasPermission("arcade.force");
        Stream<String> out = switch (command.getName()) {
            case "shop" -> a.length == 1 ? BedWars.SHOP.stream().map(BedWars.Offer::id) : Stream.<String>empty();
            case "trial" -> trials == null ? Stream.<String>empty() : a.length == 1 ? trials.words().stream() : a.length != 2 ? Stream.<String>empty()
                : a[0].equalsIgnoreCase("top") ? trials.courses.keySet().stream() : Stream.of("fair", "open");
            case "duel" -> a.length == 1 ? Stream.concat(Stream.of("accept", "deny"), people) : a.length == 2 ? games : Stream.<String>empty();
            case "game" -> {
                if (a.length == 1) yield Stream.concat(Stream.of("join", "leave", "invite", "accept", "deny", "list", "top", "block"), op ? Stream.of("force", "start", "stop", "huntsize") : Stream.empty());
                yield switch (a[0].toLowerCase(Locale.ROOT)) {
                    case "join", "top", "stop" -> a.length == 2 ? games : Stream.<String>empty();
                    case "invite" -> a.length == 2 ? people : a.length == 3 ? games : Stream.<String>empty();
                    case "force" -> a.length == 2 ? games : Stream.concat(Stream.of("bots", "all", "me"), people);
                    case "huntsize" -> Stream.of("on", "off");
                    case "block" -> Arrays.stream(Maps.PROPS).map(m -> m.getKey().getKey());
                    default -> Stream.<String>empty();
                };
            }
            default -> Stream.<String>empty();
        };
        return out.filter(x -> x.toLowerCase(Locale.ROOT).startsWith(typed)).toList();
    }

    private void menu(Player p) {
        Inventory[] box = new Inventory[1];
        box[0] = Bukkit.createInventory(new Menu(box), 9, Component.text("Pick a game"));
        for (Kind k : Kind.GAMES) {
            ItemStack i = item(k.icon, k.title, 1);
            i.editMeta(m -> m.lore(List.of(Component.text(k.about, NamedTextColor.GRAY).decoration(TextDecoration.ITALIC, false))));
            box[0].setItem(k.ordinal(), i);
        }
        p.openInventory(box[0]);
    }

    // ---- events ----

    @EventHandler(priority = EventPriority.HIGH)
    public void onClick(InventoryClickEvent e) {
        InventoryHolder h = e.getView().getTopInventory().getHolder(false);
        if (!(e.getWhoClicked() instanceof Player p)) return;
        int slot = e.getRawSlot();
        if (h instanceof Trials.Menu t) {
            e.setCancelled(true);
            trials.click(p, t, slot);
        } else if (h instanceof Menu) {
            e.setCancelled(true);
            if (slot >= 0 && slot < Kind.GAMES.length) later(p, () -> join(p, Kind.GAMES[slot]));
        } else if (h instanceof BedWars.Shop s) {
            e.setCancelled(true);
            if (slot >= 0 && slot < BedWars.SHOP.size()) s.match().buy(p, BedWars.SHOP.get(slot).id());
        } else if (h instanceof Hunt.Picker x) {
            e.setCancelled(true);
            if (slot >= 0 && slot < Maps.PROPS.length) later(p, () -> x.match().choose(p, Maps.PROPS[slot]));
        } else {
            Match m = matchOf(p);
            if (m != null && m.state == Match.State.WAITING) e.setCancelled(true);
        }
    }

    private void later(Player p, Runnable r) {
        Bukkit.getScheduler().runTask(this, () -> {
            p.closeInventory();
            r.run();
        });
    }

    @EventHandler
    public void onDrag(InventoryDragEvent e) {
        InventoryHolder h = e.getView().getTopInventory().getHolder(false);
        if (h instanceof Menu || h instanceof Trials.Menu || h instanceof BedWars.Shop || h instanceof Hunt.Picker) e.setCancelled(true);
    }

    @EventHandler
    public void onInteract(PlayerInteractEvent e) {
        Player p = e.getPlayer();
        Match m = matchOf(p);
        if (m == null || e.getItem() == null || e.getHand() != EquipmentSlot.HAND || !e.getAction().isRightClick()) return;
        if (m.state == Match.State.WAITING && e.getItem().getType() == Material.SLIME_BALL) later(p, () -> leave(p));
        if (m instanceof Trial t && t.resting()) {
            e.setCancelled(true);
            switch (e.getItem().getType()) {
                case LIME_DYE -> Bukkit.getScheduler().runTask(this, () -> t.again(p));
                case CLOCK -> Bukkit.getScheduler().runTask(this, () -> trials.command(p, new String[0]));
                case SLIME_BALL -> later(p, () -> leave(p));
                default -> { }
            }
            return;
        }
        if (m instanceof Hunt h && e.getItem().getType() == Material.CHEST) {
            e.setCancelled(true);
            h.openPicker(p);
        }
    }

    @EventHandler
    public void onShopkeeper(PlayerInteractEntityEvent e) {
        if (e.getRightClicked().getWorld() != world || !(e.getRightClicked() instanceof Villager)) return;
        e.setCancelled(true);
        if (matchOf(e.getPlayer()) instanceof BedWars b && b.playing(e.getPlayer())) b.openShop(e.getPlayer());
    }

    @EventHandler(ignoreCancelled = true)
    public void onMove(PlayerMoveEvent e) {
        Player p = e.getPlayer();
        Location f = e.getFrom(), t = e.getTo();
        if (p.getWorld() == world) {
            Match m = matchOf(p);
            if (m != null && m.frozen() && (f.getX() != t.getX() || f.getZ() != t.getZ())) {
                Location stay = f.clone();
                stay.setY(t.getY());
                stay.setYaw(t.getYaw());
                stay.setPitch(t.getPitch());
                e.setTo(stay);
            }
        } else if (hall != null && (f.getBlockX() != t.getBlockX() || f.getBlockZ() != t.getBlockZ())) {
            if (trials != null) trials.plate(p, t);
            Kind k = hall.portal(t);
            if (k == null || System.currentTimeMillis() - portalWait.getOrDefault(p.getUniqueId(), 0L) < 2000) return;
            portalWait.put(p.getUniqueId(), System.currentTimeMillis());
            Bukkit.getScheduler().runTask(this, () -> {
                if (p.isOnline() && matchOf(p) == null) join(p, k);
            });
        }
    }

    /** The hall's portals never lead to the nether. */
    @EventHandler
    public void onPortal(PlayerPortalEvent e) {
        if (!isSurvival(e.getFrom().getWorld())) e.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onDamage(EntityDamageEvent e) {
        if (!(e.getEntity() instanceof Player p)) return;
        if (p.getWorld() != world) {
            if (e.getFinalDamage() > 0 && isSurvival(p.getWorld())) hurt.put(p.getUniqueId(), System.currentTimeMillis());
            return;
        }
        Match m = matchOf(p);
        if (m == null) return;
        if (!m.playing(p)) {
            e.setCancelled(true);
            return;
        }
        if (e.getCause() == EntityDamageEvent.DamageCause.VOID) {
            e.setCancelled(true);
            m.died(p, m.killerOf(p));
            return;
        }
        Player by = null;
        if (e instanceof EntityDamageByEntityEvent x) {
            Entity d = x.getDamager();
            if (d instanceof Projectile pr && pr.getShooter() instanceof Player s) by = s;
            else if (d instanceof TNTPrimed t && t.getSource() instanceof Player s) by = s;
            else if (d instanceof Player s) by = s;
        }
        if (by != null && by != p && (!m.playing(by) || m.sameTeam(p, by))) {
            e.setCancelled(true);
            return;
        }
        m.hit(e, p, by == p ? null : by);
        if (e.isCancelled()) return;
        if (by != null && by != p) m.wasHit(p, by);
        boolean totem = p.getInventory().getItemInMainHand().getType() == Material.TOTEM_OF_UNDYING || p.getInventory().getItemInOffHand().getType() == Material.TOTEM_OF_UNDYING;
        if (e.getFinalDamage() >= p.getHealth() && !totem) { // never a real death: no counter, no death chest
            e.setCancelled(true);
            m.died(p, by != null && by != p ? by : m.killerOf(p));
        }
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onBreak(BlockBreakEvent e) {
        if (e.getBlock().getWorld() != world) return;
        Match m = matchOf(e.getPlayer());
        if (m == null) {
            e.setCancelled(!e.getPlayer().isOp());
            return;
        }
        if (!m.playing(e.getPlayer()) || !m.canBreak(e.getPlayer(), e.getBlock())) {
            e.setCancelled(true);
            return;
        }
        if (m instanceof Trial t) t.dugBlock(e.getPlayer(), e.getBlock());
        m.unplaced(e.getBlock());
        if (!m.dropsBlocks()) e.setDropItems(false);
        e.setExpToDrop(0);
    }

    /** One hit per block in Spleef. */
    @EventHandler(ignoreCancelled = true)
    public void onStartBreak(org.bukkit.event.block.BlockDamageEvent e) {
        if (e.getBlock().getWorld() == world && matchOf(e.getPlayer()) instanceof Games.Spleef s && s.playing(e.getPlayer())) e.setInstaBreak(true);
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onPlace(BlockPlaceEvent e) {
        if (e.getBlock().getWorld() != world) return;
        Match m = matchOf(e.getPlayer());
        if (m == null) {
            e.setCancelled(!e.getPlayer().isOp());
            return;
        }
        if (!m.playing(e.getPlayer()) || !m.canPlace(e.getPlayer(), e.getBlock())) {
            e.setCancelled(true);
            return;
        }
        m.placed(e.getBlock());
        if (m instanceof Trial t) t.putBlock(e);
        if (e.getBlock().getType() == Material.TNT) { // lights itself
            Block b = e.getBlock();
            Bukkit.getScheduler().runTask(this, () -> {
                if (b.getType() != Material.TNT) return;
                b.setType(Material.AIR);
                world.spawn(b.getLocation().add(0.5, 0, 0.5), TNTPrimed.class, t -> {
                    t.setFuseTicks(50);
                    t.setSource(e.getPlayer());
                });
            });
        }
    }

    @EventHandler(ignoreCancelled = true)
    public void onBucket(PlayerBucketEmptyEvent e) {
        if (e.getBlock().getWorld() != world) return;
        Match m = matchOf(e.getPlayer());
        if (m == null || !m.playing(e.getPlayer()) || !m.canPlace(e.getPlayer(), e.getBlock())) e.setCancelled(true);
        else m.placed(e.getBlock());
    }

    /** Water would run off the islands and never be cleaned up. */
    @EventHandler(ignoreCancelled = true)
    public void onFlow(org.bukkit.event.block.BlockFromToEvent e) {
        if (e.getBlock().getWorld() != world) return;
        for (Match m : matches) if (m instanceof Trial t && t.owns(e.getBlock())) {
            if (t.mayFlow(e.getToBlock())) t.note(e.getToBlock());
            else e.setCancelled(true);
            return;
        }
        for (Match m : matches) if (m.wasPlaced(e.getBlock())) {
            if (e.getToBlock().getY() < Match.Y - 12) e.setCancelled(true);
            else m.placed(e.getToBlock());
            return;
        }
        e.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onExplode(EntityExplodeEvent e) {
        if (e.getLocation().getWorld() == world) blast(e.blockList());
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onExplode(BlockExplodeEvent e) {
        if (e.getBlock().getWorld() == world) blast(e.blockList());
    }

    /** Explosions only take what players built, except in SkyWars where everything goes. */
    private void blast(List<Block> blocks) {
        blocks.removeIf(b -> {
            for (Match m : matches) if (m.inside(b.getLocation())) return !(m instanceof Games.SkyWars) && !m.wasPlaced(b);
            return true;
        });
    }

    /** Swings are how a recording shows clicking. */
    @EventHandler
    public void onSwing(org.bukkit.event.player.PlayerAnimationEvent e) {
        if (e.getPlayer().getWorld() == world && matchOf(e.getPlayer()) instanceof Trial t) t.swing();
    }

    /** Endermen take no blocks from the courses. Sand and gravel may fall. */
    @EventHandler(ignoreCancelled = true)
    public void onChange(org.bukkit.event.entity.EntityChangeBlockEvent e) {
        if (e.getBlock().getWorld() != world) return;
        if (e.getEntity() instanceof org.bukkit.entity.Enderman) e.setCancelled(true);
        else for (Match m : matches) if (m instanceof Trial t && t.owns(e.getBlock())) t.note(e.getBlock());
    }

    /** Ice, snow and fire: the maps stay as they were made. */
    @EventHandler(ignoreCancelled = true)
    public void onSpread(org.bukkit.event.block.BlockSpreadEvent e) {
        if (e.getBlock().getWorld() == world) e.setCancelled(true);
    }

    @EventHandler(ignoreCancelled = true)
    public void onFood(FoodLevelChangeEvent e) {
        if (e.getEntity() instanceof Player p && p.getWorld() == world && e.getFoodLevel() < p.getFoodLevel()
            && !(matchOf(p) instanceof Games.SkyWars)) e.setCancelled(true);
    }

    @EventHandler(ignoreCancelled = true)
    public void onDrop(PlayerDropItemEvent e) {
        Match m = matchOf(e.getPlayer());
        if (m != null && (!m.playing(e.getPlayer()) || m instanceof Hunt || m instanceof Games.Spleef)) e.setCancelled(true);
    }

    @EventHandler(ignoreCancelled = true)
    public void onBed(PlayerBedEnterEvent e) {
        if (e.getBed().getWorld() == world) e.setCancelled(true);
    }

    @EventHandler(ignoreCancelled = true)
    public void onSpawn(CreatureSpawnEvent e) {
        if (e.getEntity().getWorld() == world && e.getSpawnReason() != CreatureSpawnEvent.SpawnReason.CUSTOM) e.setCancelled(true);
    }

    /** Advancements belong to survival, and count towards /score there. */
    @EventHandler(ignoreCancelled = true)
    public void onAdvancement(PlayerAdvancementCriterionGrantEvent e) {
        if (!isSurvival(e.getPlayer().getWorld())) e.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onCommandInGame(PlayerCommandPreprocessEvent e) {
        Match m = matchOf(e.getPlayer());
        if (m == null) return;
        String c = e.getMessage().toLowerCase(Locale.ROOT).split("\\s+")[0].replaceFirst("^/([a-z0-9_-]+:)?", "");
        if (List.of("game", "duel", "trial", "trials", "leave", "shop", "help", "msg", "tell", "w", "r", "me", "list", "score", "voicechat", "dvc", "discord", "kick", "ban", "stop").contains(c)) return;
        e.setCancelled(true);
        bad(e.getPlayer(), "Not during a game. /leave to stop playing.");
    }

    /** Someone teleported them out, or they left some other way. */
    @EventHandler(priority = EventPriority.MONITOR)
    public void onWorld(PlayerChangedWorldEvent e) {
        if (e.getFrom() != world) return;
        Match m = matchOf(e.getPlayer());
        if (m != null) m.remove(e.getPlayer(), false);
    }

    @EventHandler
    public void onQuit(PlayerQuitEvent e) {
        Match m = matchOf(e.getPlayer());
        if (m != null) m.remove(e.getPlayer(), false);
        invites.remove(e.getPlayer().getUniqueId());
        hurt.remove(e.getPlayer().getUniqueId());
        portalWait.remove(e.getPlayer().getUniqueId());
        if (trials != null) trials.quit(e.getPlayer());
    }

    /** They disconnected during a game: the match is over for them, so put them back where they came from. */
    @EventHandler
    public void onJoin(PlayerJoinEvent e) {
        Player p = e.getPlayer();
        if (p.getWorld() != world && isSurvival(p.getWorld()) && p.getPersistentDataContainer().has(originKey, PersistentDataType.STRING)) {
            keepCopy(p);
            return;
        }
        if (p.getWorld() == world || p.getPersistentDataContainer().has(originKey, PersistentDataType.STRING)) {
            Bukkit.getScheduler().runTaskLater(this, () -> {
                if (p.isOnline() && matchOf(p) == null) sendBack(p);
            }, 5);
        }
    }
}
