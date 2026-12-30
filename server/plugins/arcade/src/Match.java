import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import io.papermc.paper.scoreboard.numbers.NumberFormat;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.Color;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Sound;
import org.bukkit.block.Block;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.LeatherArmorMeta;
import org.bukkit.scoreboard.Criteria;
import org.bukkit.scoreboard.DisplaySlot;
import org.bukkit.scoreboard.Objective;
import org.bukkit.scoreboard.Scoreboard;
import org.bukkit.scoreboard.Team;

/** One round of one game: waiting room, making the map, playing, sending everyone back. */
abstract class Match {
    enum State { WAITING, BUILDING, READY, PLAYING, ENDED, CLEARING, GONE }

    static final int Y = 100;
    static final NamedTextColor[] COLORS = {NamedTextColor.RED, NamedTextColor.BLUE, NamedTextColor.GREEN, NamedTextColor.YELLOW};
    static final String[] COLOR_NAMES = {"Red", "Blue", "Green", "Yellow"};
    static final Color[] DYES = {Color.RED, Color.BLUE, Color.LIME, Color.YELLOW};

    final Arcade arcade;
    final Kind kind;
    final int slot;
    /** Anyone may walk in. Duels by invitation and forced games are closed. */
    final boolean open;
    final Maps maps, room;
    final Set<UUID> members = new LinkedHashSet<>(), alive = new LinkedHashSet<>();
    final Map<UUID, Integer> team = new HashMap<>();
    private final Map<UUID, UUID> lastHit = new HashMap<>();
    private final Map<UUID, Long> lastHitAt = new HashMap<>();
    private final Set<Block> placed = new java.util.HashSet<>();
    final BossBar bar;
    State state = State.WAITING;
    int seconds;      // since the state began
    int players;      // how many started
    private int ticks, wait = -1, waitFull;
    private Scoreboard board;
    private Objective side;

    Match(Arcade arcade, Kind kind, int slot, boolean open) {
        this.arcade = arcade;
        this.kind = kind;
        this.slot = slot;
        this.open = open;
        long seed = System.nanoTime();
        maps = new Maps(arcade.world, slot * 512, Y, 0, seed);
        room = new Maps(arcade.world, slot * 512, Y + 20, 200, seed);
        room.room();
        room.now();
        bar = BossBar.bossBar(Component.text(kind.title), 1, BossBar.Color.YELLOW, BossBar.Overlay.PROGRESS);
    }

    // ---- what each game fills in ----

    String title() {
        return kind.title;
    }

    /** Nobody may walk yet. */
    boolean frozen() {
        return state == State.READY;
    }

    /** Whether it begins with three, two, one. */
    boolean countdown() {
        return true;
    }

    void drawBar(int left) {
        bar.name(Component.text(kind.title + "  " + left / 60 + ":" + String.format("%02d", left % 60)));
        bar.progress(Math.clamp((float) left / limit(), 0, 1));
    }

    abstract void build();

    abstract Location spawn(Player p, int index);

    abstract void kit(Player p);

    void started() {}

    void everySecond() {}

    void everyTick() {}

    /** Seconds until the game is called off. */
    int limit() {
        return 480;
    }

    /** Below this, you fell out. */
    double floor() {
        return Y - 20;
    }

    boolean canBreak(Player p, Block b) {
        return placed.contains(b);
    }

    boolean canPlace(Player p, Block b) {
        return false;
    }

    boolean dropsBlocks() {
        return true;
    }

    /** May change or cancel the damage. attacker may be null. */
    void hit(EntityDamageEvent event, Player p, Player attacker) {}

    void died(Player p, Player killer) {
        out(p, killer);
    }

    List<Component> sidebar() {
        List<Component> l = new ArrayList<>();
        for (UUID id : members) {
            Player p = Bukkit.getPlayer(id);
            if (p == null || !team.containsKey(id)) continue;
            boolean in = alive.contains(id);
            l.add(Component.text(p.getName(), in ? NamedTextColor.GREEN : NamedTextColor.DARK_GRAY));
        }
        return l;
    }

    int teamCount() {
        return players;
    }

    // ---- coming and going ----

    boolean joinable() {
        return state == State.WAITING && members.size() < kind.max && !(wait >= 0 && wait <= 3);
    }

    void add(Player p) {
        members.add(p.getUniqueId());
        p.leaveVehicle();
        p.eject();
        arcade.undisguise(p);
        p.teleport(room.facingMiddle(Math.random() * 8 - 3.5, 1, Math.random() * 8 - 3.5));
        // The inventory plugin swaps items around the world change; tidy up once it is done.
        Bukkit.getScheduler().runTaskLater(arcade, () -> {
            if (!members.contains(p.getUniqueId()) || state != State.WAITING || !arcade.inArena(p)) return;
            fresh(p, GameMode.ADVENTURE);
            p.getInventory().setItem(8, Arcade.item(Material.SLIME_BALL, "Leave", 1));
        }, 5);
        p.showBossBar(bar);
        p.sendMessage(Component.text(kind.title + ": ", NamedTextColor.GOLD).append(Component.text(kind.about, NamedTextColor.WHITE)));
        say(Component.text(p.getName() + " is in (" + members.size() + "/" + kind.max + ")", NamedTextColor.GRAY));
    }

    /** Gone for good: left, quit, or was teleported away. */
    void remove(Player p, boolean sendBack) {
        UUID id = p.getUniqueId();
        if (!members.contains(id)) return;
        if ((state == State.PLAYING || state == State.READY) && alive.contains(id)) {
            say(Component.text(p.getName() + " left the game", NamedTextColor.GRAY));
            alive.remove(id);
            left(p);
        }
        members.remove(id);
        p.hideBossBar(bar);
        p.setScoreboard(Bukkit.getScoreboardManager().getMainScoreboard());
        arcade.undisguise(p);
        if (sendBack) arcade.sendBack(p);
        if (state == State.PLAYING || state == State.READY) checkWinner();
        if (members.isEmpty() && state.ordinal() < State.CLEARING.ordinal()) enter(State.CLEARING);
    }

    void left(Player p) {}

    /** Empty hands, full health. Only ever in the arena world. */
    void fresh(Player p, GameMode mode) {
        if (!arcade.inArena(p)) return;
        p.closeInventory();
        p.getInventory().clear();
        p.setItemOnCursor(null);
        for (var e : p.getActivePotionEffects()) p.removePotionEffect(e.getType());
        p.setGameMode(mode);
        p.setHealth(p.getAttribute(org.bukkit.attribute.Attribute.MAX_HEALTH).getValue());
        p.setFoodLevel(20);
        p.setSaturation(20);
        p.setFireTicks(0);
        p.setFreezeTicks(0);
        p.setFallDistance(0);
        p.setArrowsInBody(0);
        p.setLevel(0);
        p.setExp(0);
        p.setVelocity(new org.bukkit.util.Vector());
    }

    void spectate(Player p) {
        arcade.undisguise(p);
        fresh(p, GameMode.SPECTATOR);
        if (p.getLocation().getY() < Y || !near(p)) p.teleport(maps.facingMiddle(0.5, 14, 8.5));
    }

    private boolean near(Player p) {
        Location l = p.getLocation(), m = maps.at(0, 0, 0);
        return inside(l) && Math.abs(l.getX() - m.getX()) < 100;
    }

    boolean inside(Location l) {
        return l.getWorld() == arcade.world && Math.abs(l.getX() - maps.cx) < 200 && Math.abs(l.getZ()) < 150;
    }

    /** Out of the game, watching until it ends. */
    void out(Player p, Player killer) {
        if (!alive.remove(p.getUniqueId())) return;
        say(Component.text(p.getName(), NamedTextColor.RED).append(Component.text(killer != null && killer != p ? " was taken out by " + killer.getName() : " is out", NamedTextColor.GRAY)));
        p.getWorld().strikeLightningEffect(p.getLocation());
        spectate(p);
        checkWinner();
    }

    void checkWinner() {
        if (state != State.PLAYING && state != State.READY) return;
        Set<Integer> left = alive.stream().map(team::get).collect(Collectors.toSet());
        if (left.size() <= 1) win(List.copyOf(alive));
    }

    void win(List<UUID> winners) {
        if (state == State.ENDED) return;
        List<String> names = winners.stream().map(Bukkit::getPlayer).filter(x -> x != null).map(Player::getName).toList();
        Component text = names.isEmpty() ? Component.text("Nobody won " + kind.title, NamedTextColor.GOLD)
            : Component.text(String.join(", ", names) + " won " + kind.title + "!", NamedTextColor.GOLD);
        say(text);
        for (Player p : online()) {
            boolean won = winners.contains(p.getUniqueId());
            p.showTitle(net.kyori.adventure.title.Title.title(won ? Component.text("You won!", NamedTextColor.GOLD) : Component.text("Game over", NamedTextColor.GRAY), Component.empty()));
            p.playSound(p, won ? Sound.UI_TOAST_CHALLENGE_COMPLETE : Sound.BLOCK_NOTE_BLOCK_BASS, 1, 1);
            p.sendMessage(Component.text("[Play again]", NamedTextColor.GREEN).clickEvent(ClickEvent.runCommand("/game join " + kind.id()))
                .hoverEvent(HoverEvent.showText(Component.text("/game join " + kind.id()))));
        }
        arcade.won(kind, names);
        enter(State.ENDED);
    }

    // ---- the clock ----

    void enter(State s) {
        state = s;
        seconds = 0;
        ticks = 0;
        if (s == State.CLEARING) {
            for (Player p : online()) remove(p, true);
            for (Entity e : arcade.world.getEntities()) if (!(e instanceof Player) && (inside(e.getLocation()) || nearRoom(e.getLocation()))) e.remove();
            placed.forEach(b -> maps.remember(b.getLocation()));
            maps.clear();
            room.clear();
        }
    }

    private boolean nearRoom(Location l) {
        return Math.abs(l.getX() - room.cx) < 30 && Math.abs(l.getZ() - room.cz) < 30;
    }

    void tick() {
        ticks++;
        boolean second = ticks % 20 == 0;
        if (second) seconds++;
        switch (state) {
            case WAITING -> {
                if (second) waiting();
                for (Player p : online()) if (p.getLocation().getY() < room.cy - 5) p.teleport(room.facingMiddle(0.5, 1, 0.5));
            }
            case BUILDING -> {
                if (maps.work()) begin();
            }
            case READY -> {
                if (second && seconds <= 3) for (Player p : online()) {
                    p.showTitle(net.kyori.adventure.title.Title.title(Component.text(seconds == 3 ? "Go!" : "" + (3 - seconds), NamedTextColor.GOLD), Component.empty(),
                        net.kyori.adventure.title.Title.Times.times(java.time.Duration.ZERO, java.time.Duration.ofMillis(900), java.time.Duration.ofMillis(200))));
                    p.playSound(p, Sound.BLOCK_NOTE_BLOCK_PLING, 1, seconds == 3 ? 2 : 1);
                }
                if (seconds >= 3) {
                    enter(State.PLAYING);
                    started();
                }
            }
            case PLAYING -> {
                for (UUID id : List.copyOf(alive)) {
                    Player p = Bukkit.getPlayer(id);
                    if (p != null && state == State.PLAYING && p.getLocation().getY() < floor()) died(p, killerOf(p));
                }
                if (state != State.PLAYING) return;
                everyTick();
                if (second && state == State.PLAYING) {
                    everySecond();
                    if (state != State.PLAYING) return;
                    int left = limit() - seconds;
                    drawBar(left);
                    drawSidebar();
                    if (left <= 0) timeUp();
                    for (Player p : online()) if (p.getGameMode() == GameMode.SPECTATOR && !near(p)) p.teleport(maps.facingMiddle(0.5, 14, 8.5));
                }
            }
            case ENDED -> {
                if (seconds >= 6) enter(State.CLEARING);
            }
            case CLEARING -> {
                boolean a = maps.work();
                if (room.work() && a) state = State.GONE;
            }
            default -> { }
        }
    }

    void timeUp() {
        // Whoever has the most health left; a tie is nobody's.
        double best = online().stream().filter(p -> alive.contains(p.getUniqueId())).mapToDouble(Player::getHealth).max().orElse(0);
        List<UUID> top = online().stream().filter(p -> alive.contains(p.getUniqueId()) && p.getHealth() == best).map(Player::getUniqueId).toList();
        say(Component.text("Time is up", NamedTextColor.GRAY));
        win(top.size() == 1 ? top : List.of());
    }

    private void waiting() {
        int n = members.size();
        if (n < kind.min) {
            wait = -1;
            bar.name(Component.text(kind.title + ": waiting for players (" + n + "/" + kind.min + ")"));
            bar.progress(1);
            return;
        }
        int full = !open ? 5 : n >= kind.max ? 5 : 20;
        if (wait < 0) wait = waitFull = full;
        else if (full < wait) wait = waitFull = full;
        else wait--;
        bar.name(Component.text(kind.title + " starts in " + wait));
        bar.progress(Math.clamp((float) wait / waitFull, 0, 1));
        if (wait <= 5 && wait > 0) for (Player p : online()) p.playSound(p, Sound.BLOCK_NOTE_BLOCK_HAT, 1, 1);
        if (wait <= 0) startNow();
    }

    /** False if there are not enough players. */
    boolean startNow() {
        if (state != State.WAITING || members.size() < kind.min) return false;
        players = members.size();
        int i = 0;
        List<UUID> order = new ArrayList<>(members);
        java.util.Collections.shuffle(order);
        for (UUID id : order) team.put(id, i++ % teamCount());
        enter(State.BUILDING);
        build();
        bar.name(Component.text(kind.title + ": making a map..."));
        return true;
    }

    private void begin() {
        board = Bukkit.getScoreboardManager().getNewScoreboard();
        side = board.registerNewObjective("arcade", Criteria.DUMMY, Component.text(title(), NamedTextColor.GOLD));
        side.setDisplaySlot(DisplaySlot.SIDEBAR);
        side.numberFormat(NumberFormat.blank());
        enter(State.READY);
        int i = 0;
        for (UUID id : team.keySet()) {
            Player p = Bukkit.getPlayer(id);
            if (p == null || !members.contains(id)) continue;
            alive.add(id);
            p.teleport(spawn(p, i++));
            fresh(p, GameMode.SURVIVAL);
            kit(p);
            p.setScoreboard(board);
        }
        nameColors();
        drawSidebar();
        checkWinner(); // everyone else may have left while the map was made
        if (!countdown() && state == State.READY) {
            enter(State.PLAYING);
            started();
        }
    }

    void nameColors() {}

    void colorTeam(int t, NamedTextColor color) {
        Team x = board.getTeam("t" + t);
        if (x == null) {
            x = board.registerNewTeam("t" + t);
            x.color(color);
        }
        for (Player p : online()) if (team.getOrDefault(p.getUniqueId(), -1) == t) x.addEntry(p.getName());
    }

    void drawSidebar() {
        List<Component> lines = sidebar();
        for (int i = 0; i < 15; i++) {
            String entry = "line" + i;
            if (i < lines.size()) {
                side.getScore(entry).setScore(15 - i);
                side.getScore(entry).customName(lines.get(i));
            } else board.resetScores(entry);
        }
    }

    // ---- helpers ----

    List<Player> online() {
        return members.stream().map(Bukkit::getPlayer).filter(p -> p != null).toList();
    }

    void say(Component c) {
        for (Player p : online()) p.sendMessage(c);
    }

    void sayPlain(String s) {
        say(Component.text(s, NamedTextColor.YELLOW));
    }

    boolean playing(Player p) {
        return state == State.PLAYING && alive.contains(p.getUniqueId());
    }

    boolean sameTeam(Player a, Player b) {
        return a != b && team.getOrDefault(a.getUniqueId(), -1).equals(team.getOrDefault(b.getUniqueId(), -2));
    }

    void wasHit(Player p, Player by) {
        lastHit.put(p.getUniqueId(), by.getUniqueId());
        lastHitAt.put(p.getUniqueId(), System.currentTimeMillis());
    }

    /** Whoever hit them in the last 8 seconds, so a push into the void counts. */
    Player killerOf(Player p) {
        if (System.currentTimeMillis() - lastHitAt.getOrDefault(p.getUniqueId(), 0L) > 8000) return null;
        return Bukkit.getPlayer(lastHit.get(p.getUniqueId()));
    }

    void placed(Block b) {
        placed.add(b);
        maps.remember(b.getLocation());
    }

    boolean wasPlaced(Block b) {
        return placed.contains(b);
    }

    void unplaced(Block b) {
        placed.remove(b);
    }

    static ItemStack dyed(Material m, int t) {
        ItemStack i = new ItemStack(m);
        i.editMeta(LeatherArmorMeta.class, x -> x.setColor(DYES[t]));
        return i;
    }
}
