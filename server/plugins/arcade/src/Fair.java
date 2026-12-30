import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.bukkit.Location;
import org.bukkit.block.Block;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Vehicle;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.util.BoundingBox;
import org.bukkit.util.Vector;

/**
 * Looks for things a person with a normal game cannot do. It only watches: the server lets bots move as they like, so
 * without this a bot's time and a person's time would not mean the same. Made to let laggy people pass rather than to
 * catch every trick.
 */
final class Fair {
    private static final int WINDOW = 60;          // ticks
    private static final double RUN = 8.2 / 20;    // sprint jumping is 7.1 blocks a second
    private static final double SLIDE = 17.0 / 20; // the same on ice
    private static final double REACH = 5.2;       // 4.5, and some for lag
    private static final int PLACES = 12;          // in a second; holding the button gives 5

    private record Used(BoundingBox box, Vector eye, int at, boolean placed) {}

    private final Map<String, Integer> seen = new TreeMap<>();
    private final ArrayDeque<double[]> moves = new ArrayDeque<>(); // distance, allowed
    private final ArrayDeque<Vector> looks = new ArrayDeque<>();
    private final ArrayDeque<Integer> places = new ArrayDeque<>();
    private final List<Used> waiting = new ArrayList<>();
    private final ArrayDeque<Double> heights = new ArrayDeque<>();
    private Location last;
    private int tick, still;

    /** What was seen often enough to count. */
    List<String> flags() {
        List<String> out = new ArrayList<>();
        seen.forEach((k, n) -> {
            if (n >= (k.startsWith("look") ? 3 : 1)) out.add(k);
        });
        return out;
    }

    private void see(String what) {
        seen.merge(what, 1, Integer::sum);
    }

    void tick(Player p) {
        tick++;
        Location l = p.getLocation();
        looks.addLast(l.getDirection());
        if (looks.size() > 5) looks.removeFirst();
        aimed();
        if (last != null) moved(p, l);
        last = l;
    }

    private void moved(Player p, Location l) {
        boolean carried = p.isInsideVehicle() || p.isGliding() || p.isRiptiding() || p.hasPotionEffect(PotionEffectType.SPEED);
        if (carried) {
            moves.clear();
            heights.clear();
            still = 0;
            return;
        }
        double d = Math.hypot(l.getX() - last.getX(), l.getZ() - last.getZ());
        boolean any = d > 0 || l.getY() != last.getY();
        float slip = l.clone().subtract(0, 0.6, 0).getBlock().getType().getSlipperiness();
        // A connection that hangs and then catches up moves far in one tick. That is allowed for as long as it hung.
        double catchUp = d > 1.2 ? Math.min(still, 20) * RUN : 0;
        still = any ? 0 : still + 1;
        moves.addLast(new double[] {d, (slip > 0.61 ? SLIDE : RUN) + catchUp});
        if (moves.size() > WINDOW) moves.removeFirst();
        double far = 0, may = 0;
        for (double[] m : moves) {
            far += m[0];
            may += m[1];
        }
        if (far > may + (WINDOW - moves.size()) * RUN) {
            see("speed: " + Math.round(far / moves.size() * 200) / 10.0 + " blocks a second");
            moves.clear();
        }
        if (!any) return;
        if (held(p, l)) {
            heights.clear();
            return;
        }
        heights.addLast(l.getY());
        if (heights.size() > 20) heights.removeFirst();
        if (heights.size() == 20 && heights.getLast() - heights.getFirst() > -1.2) {
            see("flying");
            heights.clear();
        }
    }

    /** Something keeps them up. */
    private static boolean held(Player p, Location l) {
        if (p.isInWater() || p.isInLava() || p.isClimbing() || p.hasPotionEffect(PotionEffectType.SLOW_FALLING) || p.hasPotionEffect(PotionEffectType.LEVITATION)) return true;
        BoundingBox b = p.getBoundingBox();
        if (l.getWorld().hasCollisionsIn(new BoundingBox(b.getMinX() - 0.05, b.getMinY() - 0.3, b.getMinZ() - 0.05, b.getMaxX() + 0.05, b.getMinY(), b.getMaxZ() + 0.05))) return true;
        for (Entity e : p.getNearbyEntities(1, 1, 1)) if (e instanceof Vehicle) return true;
        return false;
    }

    void placed(Player p, Block against) {
        places.addLast(tick);
        while (tick - places.getFirst() >= 20) places.removeFirst();
        if (places.size() > PLACES) {
            see("placing: over " + PLACES + " blocks in a second");
            places.clear();
        }
        used(p, against, true);
    }

    void broke(Player p, Block b) {
        used(p, b, false);
    }

    private void used(Player p, Block b, boolean placed) {
        BoundingBox box = BoundingBox.of(b);
        Vector eye = p.getEyeLocation().toVector();
        double dx = Math.max(0, Math.max(box.getMinX() - eye.getX(), eye.getX() - box.getMaxX()));
        double dy = Math.max(0, Math.max(box.getMinY() - eye.getY(), eye.getY() - box.getMaxY()));
        double dz = Math.max(0, Math.max(box.getMinZ() - eye.getZ(), eye.getZ() - box.getMaxZ()));
        if (dx * dx + dy * dy + dz * dz > REACH * REACH) see("reach: over " + REACH + " blocks");
        String brand = p.getClientBrandName();
        if (brand != null && brand.toLowerCase(java.util.Locale.ROOT).contains("geyser")) return; // Bedrock can build in front of itself without looking
        waiting.add(new Used(box.expand(0.35), eye, tick, placed));
    }

    /** The turn of the head may arrive a tick before or after the click, so wait for it. */
    private void aimed() {
        waiting.removeIf(u -> {
            if (tick - u.at() < 2) return false;
            if (u.box().contains(u.eye())) return true;
            for (Vector v : looks) if (u.box().rayTrace(u.eye(), v, 7) != null) return true;
            see(u.placed() ? "look: placed without looking there" : "look: broke without looking there");
            return true;
        });
    }
}
