import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.title.Title;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.Input;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Sound;
import org.bukkit.block.Block;
import org.bukkit.block.BlockState;
import org.bukkit.block.Chest;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Item;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.event.block.BlockMultiPlaceEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.inventory.ItemStack;

/** One player on one course, as often as they like. Every try is timed and written down 20 times a second. */
final class Trial extends Match {
    enum Phase { SETUP, COUNT, RUN, REST }

    private static final Title.Times SHORT = Title.Times.times(Duration.ZERO, Duration.ofMillis(900), Duration.ofMillis(200));

    final Trials trials;
    final Course course;
    boolean fair;
    Phase phase = Phase.SETUP;
    int attempt;
    String runId = "";
    private int clock, goal, tries;
    private long began;
    private Fair watch;
    private final Set<Long> changed = new HashSet<>();
    private final List<Mob> mobs = new ArrayList<>();
    private final List<Long> splits = new ArrayList<>();
    private final StringBuilder rows = new StringBuilder();
    private final StringBuilder put = new StringBuilder(), dug = new StringBuilder();
    private final List<Long> putAt = new ArrayList<>();
    private final List<Integer> putOnLeg = new ArrayList<>(), dugOnLeg = new ArrayList<>();
    private Location last, mobStart;
    private boolean lastGround;
    private int swings, count, still, sneak, swim, jumps, putCount, dugCount;
    private double far, mobFar;
    private String tip = "";

    Trial(Arcade a, Trials trials, int slot, Course course, boolean fair) {
        super(a, Kind.TRIAL, slot, false);
        this.trials = trials;
        this.course = course;
        this.fair = fair;
    }

    // ---- getting ready ----

    @Override
    String title() {
        return course.title;
    }

    @Override
    void add(Player p) {
        members.add(p.getUniqueId());
        p.leaveVehicle();
        p.eject();
        arcade.undisguise(p);
        p.teleport(room.facingMiddle(0.5, 1, 0.5));
        p.showBossBar(bar);
        // The inventory plugin swaps items around the world change; only then hand out anything.
        Bukkit.getScheduler().runTaskLater(arcade, this::startNow, 6);
    }

    @Override
    void build() {
        course.all().forEach(e -> maps.set(Block.getBlockKeyX(e.getKey()), Block.getBlockKeyY(e.getKey()), Block.getBlockKeyZ(e.getKey()), e.getValue()));
    }

    @Override
    boolean countdown() {
        return false;
    }

    @Override
    Location spawn(Player p, int index) {
        return start();
    }

    @Override
    void kit(Player p) {}

    private Location start() {
        Location l = maps.at(course.start[0], course.start[1], course.start[2]);
        l.setYaw(course.yaw);
        return l;
    }

    @Override
    void started() {
        Player p = player();
        if (p == null) return;
        p.sendMessage(Component.text(course.title + ": ", NamedTextColor.GOLD).append(Component.text(course.task, NamedTextColor.WHITE)));
        p.sendMessage(Component.text("Tries are recorded (movement, keys, blocks) so bots can learn from them. /trial again starts over, /leave stops.", NamedTextColor.GRAY));
        again(p);
    }

    Player player() {
        return online().stream().findFirst().orElse(null);
    }

    void again(Player p) {
        if (phase == Phase.RUN) finish("aborted", "started over");
        if (state != State.PLAYING) return;
        reset();
        attempt++;
        runId = trials.newId();
        phase = Phase.COUNT;
        clock = 60;
        p.leaveVehicle();
        p.teleport(start());
        fresh(p, GameMode.SURVIVAL);
        for (Course.Kit k : course.kit) give(p, k);
        p.getInventory().setHeldItemSlot(0);
        tip = course.tips.isEmpty() ? "" : course.tips.get((trials.tries(course, p.getName()) + tries++) % course.tips.size());
        if (!tip.isEmpty()) p.sendMessage(Component.text("Try " + attempt + ". Idea: " + tip, NamedTextColor.AQUA));
        name();
        drawSidebar();
    }

    private static void give(Player p, Course.Kit k) {
        for (int left = k.count(); left > 0; left -= k.what().getMaxStackSize()) p.getInventory().addItem(new ItemStack(k.what(), Math.min(left, k.what().getMaxStackSize())));
    }

    /** Puts back only what this try changed, so the next one starts at once. */
    private void reset() {
        for (Entity e : arcade.world.getEntities()) if (!(e instanceof Player) && inside(e.getLocation())) e.remove();
        for (long k : changed) {
            int x = Block.getBlockKeyX(k), y = Block.getBlockKeyY(k), z = Block.getBlockKeyZ(k);
            BlockData d = course.blocks.get(Course.key(x - maps.cx, y - maps.cy, z - maps.cz));
            arcade.world.getBlockAt(x, y, z).setBlockData(d == null ? Material.AIR.createBlockData() : d, false);
        }
        changed.clear();
        mobs.clear();
        for (Course.Thing t : course.things) {
            Location l = maps.at(t.x(), t.y(), t.z());
            switch (t.kind()) {
                case "mob" -> {
                    for (int i = 0; i < Math.min(t.count(), 12); i++) mobs.add((Mob) arcade.world.spawn(l, Course.mob(t.what()).getEntityClass(), e -> {
                        ((Mob) e).setRemoveWhenFarAway(false);
                        ((Mob) e).setCanPickupItems(false);
                    }));
                }
                case "item" -> arcade.world.dropItem(l, new ItemStack(Course.material(t.what(), true), t.count()), e -> e.setUnlimitedLifetime(true)).setVelocity(new org.bukkit.util.Vector());
                default -> {
                    if (l.getBlock().getState() instanceof Chest c) {
                        c.getBlockInventory().clear();
                        t.inside().forEach((m, n) -> {
                            for (int left = n; left > 0; left -= m.getMaxStackSize()) c.getBlockInventory().addItem(new ItemStack(m, Math.min(left, m.getMaxStackSize())));
                        });
                        note(l.getBlock());
                    }
                }
            }
        }
        mobStart = mobs.isEmpty() ? null : mobs.getFirst().getLocation();
    }

    private void go(Player p) {
        phase = Phase.RUN;
        clock = 0;
        goal = 0;
        began = System.nanoTime();
        watch = new Fair();
        splits.clear();
        rows.setLength(0);
        put.setLength(0);
        dug.setLength(0);
        putAt.clear();
        putOnLeg.clear();
        dugOnLeg.clear();
        last = p.getLocation();
        lastGround = p.isOnGround();
        swings = count = still = sneak = swim = jumps = putCount = dugCount = 0;
        far = mobFar = 0;
        p.showTitle(Title.title(Component.text("Go!", NamedTextColor.GREEN), Component.empty(), SHORT));
        p.playSound(p, Sound.BLOCK_NOTE_BLOCK_PLING, 1, 2);
        p.sendMessage(Component.text("Go! ", NamedTextColor.GREEN).append(Component.text(words(goal), NamedTextColor.WHITE)));
    }

    private int goals() {
        return course.goals.size() * course.laps;
    }

    private String words(int i) {
        Course.Goal g = course.goals.get(i % course.goals.size());
        String lap = course.laps > 1 ? " (round " + (i / course.goals.size() + 1) + " of " + course.laps + ")" : "";
        return (g.text().isEmpty() ? course.task : g.text()) + lap;
    }

    // ---- every tick ----

    @Override
    boolean frozen() {
        return phase == Phase.COUNT;
    }

    @Override
    void everyTick() {
        Player p = player();
        if (p == null) return;
        switch (phase) {
            case COUNT -> {
                if (clock % 20 == 0 && clock > 0) {
                    p.showTitle(Title.title(Component.text(clock / 20, NamedTextColor.YELLOW), Component.text(course.title, NamedTextColor.WHITE), SHORT));
                    p.playSound(p, Sound.BLOCK_NOTE_BLOCK_PLING, 1, 1);
                }
                if (clock-- <= 0) go(p);
            }
            case RUN -> run(p);
            case REST -> {
                if (--clock == 0) rest(p);
            }
            default -> { }
        }
    }

    long ms() {
        return (System.nanoTime() - began) / 1_000_000;
    }

    private void run(Player p) {
        clock++;
        long t = ms();
        sample(p, t);
        watch.tick(p);
        if (clock % 2 == 0) p.sendActionBar(Component.text(time(t), NamedTextColor.YELLOW));
        if (reached(p)) {
            goal++;
            splits.add(t);
            putOnLeg.add(putCount);
            dugOnLeg.add(dugCount);
            if (goal >= goals()) {
                finish("win", "finished");
                return;
            }
            p.playSound(p, Sound.ENTITY_EXPERIENCE_ORB_PICKUP, 1, 1.4f);
            p.sendMessage(Component.text(time(t) + "  ", NamedTextColor.YELLOW).append(Component.text(words(goal), NamedTextColor.WHITE)));
            drawSidebar();
        }
        double y = p.getLocation().getY() - maps.cy;
        if (y < course.below) finish("fall", "you fell");
        else if (t > course.max * 1000L) finish("timeout", "over " + course.max + " seconds");
        else lost();
    }

    private boolean reached(Player p) {
        Course.Goal g = course.goals.get(goal % course.goals.size());
        return switch (g.type()) {
            case "reach" -> within(g.box(), p.getLocation()) && (!g.ground() || ((Entity) p).isOnGround());
            case "have" -> {
                int n = 0;
                for (ItemStack i : p.getInventory().getContents()) if (i != null && i.getType().getKey().getKey().equals(g.what())) n += i.getAmount();
                yield n >= g.count();
            }
            default -> mobs.stream().filter(m -> m.isValid() && m.getType().getKey().getKey().equals(g.what()) && within(g.box(), m.getLocation())).count() >= g.count();
        };
    }

    private boolean within(double[] box, Location l) {
        return Course.in(box, l.getX() - maps.cx, l.getY() - maps.cy, l.getZ() - maps.cz);
    }

    /** Things that make it impossible to finish. */
    private void lost() {
        if (!mobs.isEmpty()) mobFar = Math.max(mobFar, mobs.getFirst().getLocation().distance(mobStart));
        if (course.mobsIn != null) for (Mob m : mobs) {
            String name = m.getType().getKey().getKey().replace('_', ' ');
            if (!m.isValid()) {
                finish("lost", "the " + name + " is gone");
                return;
            }
            if (!within(course.mobsIn, m.getLocation())) {
                finish("lost", "the " + name + " got away");
                return;
            }
        }
        if (clock % 5 != 0) return;
        for (Item i : arcade.world.getEntitiesByClass(Item.class)) {
            if (!inside(i.getLocation()) || i.getLocation().getY() - maps.cy > course.below) continue;
            String what = i.getItemStack().getType().getKey().getKey();
            for (Course.Goal g : course.goals) if (g.type().equals("have") && g.what().equals(what)) {
                finish("lost", "the " + what.replace('_', ' ') + " fell into the void");
                return;
            }
        }
    }

    // ---- writing it down ----

    /** The same fields as the bot's own recorder: angles in radians the way mineflayer counts them, speed in blocks per tick. */
    private void sample(Player p, long t) {
        Location l = p.getLocation();
        boolean ground = ((Entity) p).isOnGround();
        double vx = l.getX() - last.getX(), vy = l.getY() - last.getY(), vz = l.getZ() - last.getZ(), d = Math.hypot(vx, vz);
        double yaw = Math.PI - Math.toRadians(l.getYaw());
        yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
        Material held = p.getInventory().getItemInMainHand().getType();
        count++;
        far += d;
        if (d < 0.015 && Math.abs(vy) < 0.015) still++;
        if (p.isSneaking()) sneak++;
        if (p.isInWater()) swim++;
        if (lastGround && !ground && vy > 0.1) jumps++;
        rows.append(String.format(Locale.ROOT, "{\"t\":%d,\"pos\":[%.3f,%.3f,%.3f],\"vel\":[%.4f,%.4f,%.4f],\"look\":{\"yaw\":%.4f,\"pitch\":%.4f},\"sneaking\":%b,\"sprinting\":%b,\"onGround\":%b,\"inWater\":%b,\"heldItem\":%s,\"armSwings\":%d,\"keys\":\"%s\",\"blocksPlaced\":[%s],\"blocksBroken\":[%s]",
            t, l.getX() - maps.cx, l.getY() - maps.cy, l.getZ() - maps.cz, vx, vy, vz, yaw, -Math.toRadians(l.getPitch()), p.isSneaking(), p.isSprinting(), ground, p.isInWater(),
            held.isAir() ? "null" : "\"" + held.getKey().getKey() + "\"", swings, keys(p.getCurrentInput()), put, dug));
        if (p.getVehicle() != null) rows.append(",\"vehicle\":\"").append(p.getVehicle().getType().getKey().getKey()).append('"');
        if (!mobs.isEmpty()) {
            Location m = mobs.getFirst().getLocation();
            rows.append(String.format(Locale.ROOT, ",\"mob\":[%.3f,%.3f,%.3f]", m.getX() - maps.cx, m.getY() - maps.cy, m.getZ() - maps.cz));
        }
        rows.append("}\n");
        put.setLength(0);
        dug.setLength(0);
        swings = 0;
        last = l;
        lastGround = ground;
    }

    /** W A S D, J jump, C sneak, R sprint. */
    private static String keys(Input i) {
        return (i.isForward() ? "W" : "") + (i.isLeft() ? "A" : "") + (i.isBackward() ? "S" : "") + (i.isRight() ? "D" : "") + (i.isJump() ? "J" : "") + (i.isSneak() ? "C" : "") + (i.isSprint() ? "R" : "");
    }

    private void block(StringBuilder to, Material m, Block b, String extra) {
        if (!to.isEmpty()) to.append(',');
        to.append("{\"t\":").append(ms()).append(",\"name\":\"").append(m.getKey().getKey()).append("\",\"pos\":[").append(b.getX() - maps.cx).append(',').append(b.getY() - maps.cy).append(',').append(b.getZ() - maps.cz).append(']').append(extra).append('}');
    }

    void swing() {
        swings++;
    }

    void putBlock(BlockPlaceEvent e) {
        note(e.getBlock());
        if (e instanceof BlockMultiPlaceEvent m) for (BlockState s : m.getReplacedBlockStates()) note(s.getBlock());
        if (phase != Phase.RUN) return;
        Block a = e.getBlockAgainst();
        block(put, e.getBlock().getType(), e.getBlock(), ",\"against\":[" + (a.getX() - maps.cx) + "," + (a.getY() - maps.cy) + "," + (a.getZ() - maps.cz) + "]");
        putCount++;
        putAt.add(ms());
        watch.placed(e.getPlayer(), a);
    }

    void dugBlock(Player p, Block b) {
        note(b);
        if (phase != Phase.RUN) return;
        block(dug, b.getType(), b, "");
        dugCount++;
        watch.broke(p, b);
    }

    /** This block may differ from the course now. */
    void note(Block b) {
        changed.add(Course.key(b.getX(), b.getY(), b.getZ()));
        maps.remember(b.getLocation());
    }

    @Override
    void placed(Block b) {
        super.placed(b);
        note(b);
    }

    /** The course and a bit around it. */
    boolean owns(Block b) {
        int x = b.getX() - maps.cx, y = b.getY() - maps.cy, z = b.getZ() - maps.cz;
        return b.getWorld() == arcade.world && x >= course.x1 - 12 && x <= course.x2 + 12 && z >= course.z1 - 12 && z <= course.z2 + 12 && y >= Math.min(course.y1, course.below) - 8 && y <= course.y2 + 40;
    }

    /** Water may only move within the course itself, or it would run off the edges. */
    boolean mayFlow(Block b) {
        int x = b.getX() - maps.cx, y = b.getY() - maps.cy, z = b.getZ() - maps.cz;
        return x >= course.x1 && x <= course.x2 && z >= course.z1 && z <= course.z2 && y >= course.y1;
    }

    // ---- the end of a try ----

    void finish(String status, String why) {
        if (phase != Phase.RUN) return;
        phase = Phase.REST;
        clock = 30;
        long t = ms();
        Player p = player();
        List<String> flags = watch.flags();
        if (status.equals("win") && fair && !flags.isEmpty()) {
            status = "flagged";
            why = String.join("; ", flags);
        }
        String who = p == null ? "" : p.getName();
        JsonObject m = new JsonObject();
        m.addProperty("id", runId);
        m.addProperty("course", course.id);
        m.addProperty("version", course.version);
        m.addProperty("player", who);
        m.addProperty("bot", p != null && trials.isBot(p));
        m.addProperty("mode", fair ? "fair" : "open");
        m.addProperty("status", status);
        m.addProperty("reason", why);
        m.addProperty("ms", t);
        m.addProperty("ticks", clock == 30 ? count : 0);
        m.addProperty("at", System.currentTimeMillis());
        m.addProperty("attempt", attempt);
        m.addProperty("idea", tip);
        m.addProperty("ping", p == null ? 0 : p.getPing());
        m.addProperty("tps", Math.round(Bukkit.getTPS()[0] * 10) / 10.0);
        JsonArray s = new JsonArray(), f = new JsonArray(), pl = new JsonArray(), dl = new JsonArray();
        splits.forEach(s::add);
        flags.forEach(f::add);
        for (int i = 0; i < putOnLeg.size(); i++) {
            pl.add(putOnLeg.get(i) - (i == 0 ? 0 : putOnLeg.get(i - 1)));
            dl.add(dugOnLeg.get(i) - (i == 0 ? 0 : dugOnLeg.get(i - 1)));
        }
        m.add("splits", s);
        m.add("flags", f);
        JsonObject x = new JsonObject();
        double secs = Math.max(0.05, t / 1000.0);
        x.addProperty("speed", round(far / secs));
        x.addProperty("distance", round(far));
        x.addProperty("stillSec", round(still * 0.05));
        x.addProperty("sneakPct", Math.round(100f * sneak / Math.max(1, count)));
        x.addProperty("swimPct", Math.round(100f * swim / Math.max(1, count)));
        x.addProperty("jumps", jumps);
        x.addProperty("placed", putCount);
        x.addProperty("broken", dugCount);
        x.add("placedPerGoal", pl);
        x.add("brokenPerGoal", dl);
        x.addProperty("placeGapMs", gap());
        if (mobStart != null) x.addProperty("mobMoved", round(mobFar));
        m.add("stats", x);
        // Read the records before this run joins them.
        Trials.Best mine = trials.best(course, fair, b -> b.player().equals(who)), all = trials.best(course, fair, b -> true);
        trials.keep(m, rows.toString());
        if (p == null || !p.isOnline()) return;
        tell(p, status, why, t, mine, all, x);
        drawSidebar();
    }

    /** The usual time between two blocks while building without a pause. */
    private long gap() {
        List<Long> g = new ArrayList<>();
        for (int i = 1; i < putAt.size(); i++) if (putAt.get(i) - putAt.get(i - 1) < 3000) g.add(putAt.get(i) - putAt.get(i - 1));
        g.sort(null);
        return g.isEmpty() ? 0 : g.get(g.size() / 2);
    }

    private static double round(double d) {
        return Math.round(d * 100) / 100.0;
    }

    private void tell(Player p, String status, String why, long t, Trials.Best mine, Trials.Best all, JsonObject x) {
        boolean win = status.equals("win"), record = win && (all == null || t < all.ms()), own = win && (mine == null || t < mine.ms());
        p.showTitle(Title.title(Component.text(win ? time(t) : status.equals("flagged") ? "Does not count" : "Not this time", win ? NamedTextColor.GREEN : NamedTextColor.RED),
            Component.text(record ? "New record!" : own ? "Your best so far" : win ? "" : why, NamedTextColor.WHITE), Title.Times.times(Duration.ZERO, Duration.ofMillis(1800), Duration.ofMillis(300))));
        p.playSound(p, record ? Sound.UI_TOAST_CHALLENGE_COMPLETE : win ? Sound.ENTITY_PLAYER_LEVELUP : Sound.BLOCK_NOTE_BLOCK_BASS, 1, 1);
        String than = win && mine != null ? String.format(Locale.ROOT, " (%+.2f s to your best)", (t - mine.ms()) / 1000.0) : "";
        p.sendMessage(Component.text(course.title + ": ", NamedTextColor.GOLD).append(Component.text(win ? time(t) + than : why + " after " + time(t), win ? NamedTextColor.GREEN : NamedTextColor.RED)));
        if (status.equals("flagged")) p.sendMessage(Component.text("Fair mode saw something a normal player can't do. If that is wrong, use /trial mode open.", NamedTextColor.GRAY));
        p.sendMessage(Component.text(x.get("speed").getAsDouble() + " blocks/s, stood still " + x.get("stillSec").getAsDouble() + " s, " + jumps + " jumps, placed " + putCount + ", dug " + dugCount
            + (gap() > 0 ? ", one block every " + round(gap() / 1000.0) + " s" : "") + (mobStart != null ? ", moved it " + round(mobFar) + " blocks" : ""), NamedTextColor.GRAY));
        p.sendMessage(button("[Again]", "/trial again").append(Component.text("  ")).append(button("[Other courses]", "/trial")).append(Component.text("  ")).append(button("[Records]", "/trial top " + course.id))
            .append(Component.text("  ")).append(button("[Leave]", "/leave")));
        p.sendMessage(Component.text("Run " + runId + " " + status + " " + t + " ms " + (fair ? "fair" : "open"), NamedTextColor.DARK_GRAY)); // bots read this line
        if (record && all != null) trials.shout(Component.text(p.getName() + " holds the record on " + course.title + " now: " + time(t), NamedTextColor.GOLD), p);
    }

    static Component button(String text, String command) {
        return Component.text(text, NamedTextColor.GREEN).clickEvent(ClickEvent.runCommand(command)).hoverEvent(HoverEvent.showText(Component.text(command)));
    }

    private void rest(Player p) {
        p.leaveVehicle();
        p.teleport(start());
        fresh(p, GameMode.ADVENTURE);
        p.getInventory().setItem(0, Arcade.item(Material.LIME_DYE, "Again (right-click)", 1));
        p.getInventory().setItem(4, Arcade.item(Material.CLOCK, "Other courses", 1));
        p.getInventory().setItem(8, Arcade.item(Material.SLIME_BALL, "Leave", 1));
    }

    boolean resting() {
        return phase == Phase.REST && clock <= 0;
    }

    static String time(long ms) {
        return ms < 60_000 ? String.format(Locale.ROOT, "%.2f s", ms / 1000.0) : String.format(Locale.ROOT, "%d:%05.2f", ms / 60_000, ms % 60_000 / 1000.0);
    }

    // ---- what the rest of the minigames ask ----

    @Override
    void everySecond() {
        Player p = player();
        if (p != null && phase == Phase.REST && p.getLocation().getY() - maps.cy < course.below) p.teleport(start());
    }

    void name() {
        bar.name(Component.text(course.title + (fair ? "  (fair)" : "  (open)") + "  try " + attempt));
        bar.color(fair ? BossBar.Color.GREEN : BossBar.Color.YELLOW);
        bar.progress(1);
    }

    @Override
    void drawBar(int left) {}

    @Override
    int limit() {
        return 3600; // also ends it for someone who walked away from the keyboard
    }

    @Override
    void timeUp() {
        sayPlain("An hour is enough for one visit");
        enter(State.CLEARING);
    }

    @Override
    double floor() {
        return -200; // the course says itself how far down is too far
    }

    @Override
    boolean canPlace(Player p, Block b) {
        return phase == Phase.RUN && owns(b);
    }

    @Override
    boolean canBreak(Player p, Block b) {
        return phase == Phase.RUN && owns(b) && (course.breakAll || wasPlaced(b));
    }

    @Override
    void hit(EntityDamageEvent e, Player p, Player attacker) {
        if (phase != Phase.RUN) e.setCancelled(true);
    }

    @Override
    void died(Player p, Player killer) {
        if (phase == Phase.RUN) finish("died", "you died");
        fresh(p, GameMode.ADVENTURE);
        p.teleport(start());
    }

    @Override
    void left(Player p) {
        finish("aborted", "left");
    }

    @Override
    void checkWinner() {}

    @Override
    List<Component> sidebar() {
        Player p = player();
        List<Component> l = new ArrayList<>();
        if (p == null) return l;
        Trials.Best mine = trials.best(course, fair, b -> b.player().equals(p.getName())), human = trials.best(course, fair, b -> !b.bot()), bot = trials.best(course, fair, Trials.Best::bot);
        l.add(Component.text(fair ? "Fair mode" : "Open mode", fair ? NamedTextColor.GREEN : NamedTextColor.YELLOW));
        l.add(Component.text("Par  ", NamedTextColor.GRAY).append(Component.text(course.par + " s", NamedTextColor.WHITE)));
        l.add(Component.text("You  ", NamedTextColor.GRAY).append(Component.text(mine == null ? "-" : time(mine.ms()), NamedTextColor.WHITE)));
        l.add(Component.text("Best player  ", NamedTextColor.GRAY).append(Component.text(human == null ? "-" : time(human.ms()) + " " + human.player(), NamedTextColor.AQUA)));
        l.add(Component.text("Best bot  ", NamedTextColor.GRAY).append(Component.text(bot == null ? "-" : time(bot.ms()) + " " + bot.player(), NamedTextColor.LIGHT_PURPLE)));
        if (goals() > 1) l.add(Component.text("Goal  ", NamedTextColor.GRAY).append(Component.text(Math.min(goal + 1, goals()) + " of " + goals(), NamedTextColor.WHITE)));
        for (Trials.Best b : trials.last(course, fair, p.getName(), 3)) l.add(Component.text("  " + (b.ms() < 0 ? "no finish" : time(b.ms())), NamedTextColor.DARK_GRAY));
        return l;
    }

    JsonObject live() {
        Player p = player();
        JsonObject o = new JsonObject();
        o.addProperty("player", p == null ? "" : p.getName());
        o.addProperty("course", course.id);
        o.addProperty("mode", fair ? "fair" : "open");
        o.addProperty("phase", state == State.PLAYING ? phase.name().toLowerCase(Locale.ROOT) : "setup");
        o.addProperty("run", runId);
        o.addProperty("attempt", attempt);
        o.addProperty("ms", phase == Phase.RUN ? ms() : 0);
        o.addProperty("goal", goal);
        o.addProperty("goals", goals());
        JsonArray at = new JsonArray();
        at.add(maps.cx);
        at.add(maps.cy);
        at.add(maps.cz);
        o.add("origin", at);
        return o;
    }
}
