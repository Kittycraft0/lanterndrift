import java.util.ArrayDeque;
import java.util.Random;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.Chest;
import org.bukkit.entity.Player;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;

/** The short games. */
final class Games {
    private Games() {}

    static final class Duel extends Match {
        Duel(Arcade a, int slot, boolean open) {
            super(a, Kind.DUEL, slot, open);
        }

        @Override
        void build() {
            maps.arena(16);
        }

        @Override
        Location spawn(Player p, int i) {
            return maps.facingMiddle(i == 0 ? 13.5 : -12.5, 1, 0.5);
        }

        @Override
        void kit(Player p) {
            PlayerInventory v = p.getInventory();
            v.addItem(new ItemStack(Material.IRON_SWORD), new ItemStack(Material.BOW), new ItemStack(Material.GOLDEN_APPLE, 3), new ItemStack(Material.COOKED_BEEF, 8));
            v.setItem(9, new ItemStack(Material.ARROW, 16));
            v.setHelmet(new ItemStack(Material.IRON_HELMET));
            v.setChestplate(new ItemStack(Material.IRON_CHESTPLATE));
            v.setLeggings(new ItemStack(Material.IRON_LEGGINGS));
            v.setBoots(new ItemStack(Material.IRON_BOOTS));
            v.setItemInOffHand(new ItemStack(Material.SHIELD));
        }
    }

    static final class Sumo extends Match {
        Sumo(Arcade a, int slot, boolean open) {
            super(a, Kind.SUMO, slot, open);
        }

        private double size() {
            return 4.5 + players;
        }

        @Override
        void build() {
            maps.sumo(size());
        }

        @Override
        Location spawn(Player p, int i) {
            double a = 2 * Math.PI * i / players;
            return maps.facingMiddle(0.5 + Math.cos(a) * (size() - 2.5), 1, 0.5 + Math.sin(a) * (size() - 2.5));
        }

        @Override
        void kit(Player p) {}

        @Override
        int limit() {
            return 180;
        }

        @Override
        double floor() {
            return Y - 3;
        }

        @Override
        void hit(EntityDamageEvent e, Player p, Player attacker) {
            if (attacker == null) e.setCancelled(true);
            else e.setDamage(0); // only the push counts
        }
    }

    static final class Spleef extends Match {
        Spleef(Arcade a, int slot, boolean open) {
            super(a, Kind.SPLEEF, slot, open);
        }

        private double size() {
            return 9 + players;
        }

        @Override
        void build() {
            maps.layers(3, size(), 7, new Material[] {Material.SNOW_BLOCK, Material.WHITE_WOOL, Material.SNOW_BLOCK});
        }

        @Override
        Location spawn(Player p, int i) {
            double a = 2 * Math.PI * i / players;
            return maps.facingMiddle(0.5 + Math.cos(a) * (size() - 3), 1, 0.5 + Math.sin(a) * (size() - 3));
        }

        @Override
        void kit(Player p) {
            ItemStack s = new ItemStack(Material.DIAMOND_SHOVEL);
            s.editMeta(m -> m.setUnbreakable(true));
            p.getInventory().addItem(s);
        }

        @Override
        boolean canBreak(Player p, Block b) {
            return true;
        }

        @Override
        boolean dropsBlocks() {
            return false;
        }

        @Override
        double floor() {
            return Y - 18;
        }

        @Override
        void hit(EntityDamageEvent e, Player p, Player attacker) {
            e.setCancelled(true);
        }
    }

    static final class TntRun extends Match {
        private record Falling(Block block, int at) {}

        private final ArrayDeque<Falling> falling = new ArrayDeque<>();
        private final java.util.Set<Block> marked = new java.util.HashSet<>();
        private int now;

        TntRun(Arcade a, int slot, boolean open) {
            super(a, Kind.TNTRUN, slot, open);
        }

        private double size() {
            return 11 + players;
        }

        @Override
        void build() {
            maps.layers(3, size(), 8, new Material[] {Material.SMOOTH_SANDSTONE, Material.SMOOTH_RED_SANDSTONE, Material.CUT_SANDSTONE});
            for (int i = 0; i < 3; i++) {
                int y = -i * 8 - 1;
                Maps.disc(size(), (x, z) -> maps.set(x, y, z, Material.TNT));
            }
        }

        @Override
        Location spawn(Player p, int i) {
            double a = 2 * Math.PI * i / players;
            return maps.facingMiddle(0.5 + Math.cos(a) * (size() - 4), 1, 0.5 + Math.sin(a) * (size() - 4));
        }

        @Override
        void kit(Player p) {
            p.addPotionEffect(new PotionEffect(PotionEffectType.SPEED, PotionEffect.INFINITE_DURATION, 0, true, false, false));
        }

        @Override
        double floor() {
            return Y - 21;
        }

        @Override
        void hit(EntityDamageEvent e, Player p, Player attacker) {
            e.setCancelled(true);
        }

        @Override
        void everyTick() {
            now++;
            if (now > 20) for (Player p : online()) {
                if (!playing(p)) continue;
                Location l = p.getLocation();
                if (Math.abs(l.getY() - Math.rint(l.getY())) > 0.01) continue; // in the air
                for (double dx : new double[] {-0.3, 0.3}) for (double dz : new double[] {-0.3, 0.3}) {
                    Block b = l.clone().add(dx, -0.5, dz).getBlock();
                    if (!b.getType().isAir() && marked.add(b)) falling.add(new Falling(b, now + 8));
                }
            }
            while (!falling.isEmpty() && falling.peek().at() <= now) {
                Block b = falling.poll().block();
                b.setType(Material.AIR, false);
                b.getRelative(0, -1, 0).setType(Material.AIR, false);
            }
        }
    }

    static final class SkyWars extends Match {
        SkyWars(Arcade a, int slot, boolean open) {
            super(a, Kind.SKYWARS, slot, open);
        }

        private double ring() {
            return Math.max(24, players * 3.6);
        }

        @Override
        void build() {
            maps.skywars(players, ring());
            maps.later(() -> {
                for (int[] c : new int[][] {{5, 0}, {-5, 0}, {0, 5}, {0, -5}}) fill(maps.at(c[0], 1, c[1]).getBlock(), true, 6);
                for (int i = 0; i < players; i++) {
                    double[] p = Maps.around(i, players, ring());
                    fill(maps.at(p[0] + 2, 1, p[1] + 2).getBlock(), false, 5);
                    Inventory second = fill(maps.at(p[0] - 2, 1, p[1] - 2).getBlock(), false, 3);
                    // Nobody is stuck or empty-handed.
                    second.addItem(new ItemStack(Material.OAK_PLANKS, 48), new ItemStack(Material.STONE_SWORD), new ItemStack(Material.STONE_PICKAXE), new ItemStack(Material.BREAD, 4));
                }
            });
        }

        private static final Material[] GOOD = {Material.DIAMOND_SWORD, Material.DIAMOND_CHESTPLATE, Material.DIAMOND_LEGGINGS, Material.GOLDEN_APPLE, Material.ENDER_PEARL,
            Material.TNT, Material.DIAMOND_BOOTS, Material.DIAMOND_HELMET, Material.CROSSBOW, Material.ARROW, Material.WATER_BUCKET};
        private static final Material[] PLAIN = {Material.IRON_SWORD, Material.IRON_CHESTPLATE, Material.CHAINMAIL_LEGGINGS, Material.IRON_BOOTS, Material.IRON_HELMET, Material.BOW,
            Material.ARROW, Material.SNOWBALL, Material.COOKED_BEEF, Material.SHIELD, Material.STONE_AXE, Material.COBBLESTONE, Material.FISHING_ROD, Material.LADDER, Material.GOLDEN_APPLE};

        private Inventory fill(Block b, boolean good, int items) {
            Random r = maps.random;
            Inventory v = ((Chest) b.getState()).getBlockInventory();
            for (int i = 0; i < items; i++) {
                Material m = good ? GOOD[r.nextInt(GOOD.length)] : PLAIN[r.nextInt(PLAIN.length)];
                int n = switch (m) {
                    case ARROW -> 8 + r.nextInt(9);
                    case COBBLESTONE, LADDER -> 16 + r.nextInt(17);
                    case SNOWBALL -> 16;
                    case COOKED_BEEF, TNT -> 2 + r.nextInt(4);
                    case GOLDEN_APPLE, ENDER_PEARL -> 1 + r.nextInt(2);
                    default -> 1;
                };
                v.setItem(r.nextInt(27), new ItemStack(m, n));
            }
            return v;
        }

        @Override
        Location spawn(Player p, int i) {
            double[] at = Maps.around(i, players, ring());
            return maps.facingMiddle(at[0] + 0.5, 1, at[1] + 0.5);
        }

        @Override
        void kit(Player p) {}

        @Override
        boolean canBreak(Player p, Block b) {
            return true;
        }

        @Override
        boolean canPlace(Player p, Block b) {
            return true;
        }

        @Override
        int limit() {
            return 600;
        }

        @Override
        void hit(EntityDamageEvent e, Player p, Player attacker) {
            if (seconds < 5) e.setCancelled(true);
        }

        @Override
        void everySecond() {
            if (seconds == 420) sayPlain("The end is near: everyone glows now");
            if (seconds >= 420) for (Player p : online()) if (playing(p)) p.addPotionEffect(new PotionEffect(PotionEffectType.GLOWING, 60, 0, true, false, false));
        }
    }
}
