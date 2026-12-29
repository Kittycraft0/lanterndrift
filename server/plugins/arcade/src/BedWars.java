import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Sound;
import org.bukkit.block.Block;
import org.bukkit.entity.Item;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.util.Vector;

/** Up to four teams with an island and a bed each. */
final class BedWars extends Match {
    private static final int RING = 34;

    /** One thing in the shop. "armor" and "wool" are handled specially. */
    record Offer(String id, Material icon, int amount, Material money, int price) {}

    static final List<Offer> SHOP = List.of(
        new Offer("wool", Material.WHITE_WOOL, 16, Material.IRON_INGOT, 4),
        new Offer("planks", Material.OAK_PLANKS, 16, Material.GOLD_INGOT, 4),
        new Offer("endstone", Material.END_STONE, 12, Material.IRON_INGOT, 24),
        new Offer("obsidian", Material.OBSIDIAN, 4, Material.EMERALD, 3),
        new Offer("stonesword", Material.STONE_SWORD, 1, Material.IRON_INGOT, 10),
        new Offer("ironsword", Material.IRON_SWORD, 1, Material.GOLD_INGOT, 7),
        new Offer("diamondsword", Material.DIAMOND_SWORD, 1, Material.EMERALD, 4),
        new Offer("bow", Material.BOW, 1, Material.GOLD_INGOT, 10),
        new Offer("arrows", Material.ARROW, 8, Material.GOLD_INGOT, 2),
        new Offer("shears", Material.SHEARS, 1, Material.IRON_INGOT, 20),
        new Offer("pickaxe", Material.IRON_PICKAXE, 1, Material.GOLD_INGOT, 5),
        new Offer("axe", Material.IRON_AXE, 1, Material.GOLD_INGOT, 5),
        new Offer("chainarmor", Material.CHAINMAIL_CHESTPLATE, 1, Material.IRON_INGOT, 30),
        new Offer("ironarmor", Material.IRON_CHESTPLATE, 1, Material.GOLD_INGOT, 12),
        new Offer("diamondarmor", Material.DIAMOND_CHESTPLATE, 1, Material.EMERALD, 6),
        new Offer("apple", Material.GOLDEN_APPLE, 1, Material.GOLD_INGOT, 3),
        new Offer("tnt", Material.TNT, 1, Material.GOLD_INGOT, 6),
        new Offer("pearl", Material.ENDER_PEARL, 1, Material.EMERALD, 4));

    record Shop(Inventory[] box, BedWars match) implements InventoryHolder {
        @Override
        public Inventory getInventory() {
            return box[0];
        }
    }

    private final Set<Integer> beds = new HashSet<>();
    private final Map<UUID, Integer> back = new HashMap<>();   // seconds until respawn
    private final Map<UUID, Integer> armor = new HashMap<>();  // 0 none, 1 chain, 2 iron, 3 diamond

    BedWars(Arcade a, int slot, boolean open) {
        super(a, Kind.BEDWARS, slot, open);
    }

    @Override
    int teamCount() {
        return Math.min(4, players);
    }

    @Override
    int limit() {
        return 900;
    }

    @Override
    void build() {
        maps.bedwars(teamCount(), RING);
        for (int t = 0; t < teamCount(); t++) beds.add(t);
        maps.later(() -> {
            for (int t = 0; t < teamCount(); t++) {
                Location l = island(t, 2, 4);
                arcade.world.spawn(l, Villager.class, v -> {
                    v.setAI(false);
                    v.setInvulnerable(true);
                    v.setSilent(true);
                    v.setPersistent(false);
                    v.customName(Component.text("Shop", NamedTextColor.GREEN));
                    v.setCustomNameVisible(true);
                });
            }
        });
    }

    /** A spot on a team's island: out = away from the middle, side = along the edge. */
    private Location island(int t, double out, double side) {
        double[] p = Maps.around(t, teamCount(), RING);
        double ox = Math.signum(p[0]), oz = Math.signum(p[1]);
        return maps.facingMiddle(p[0] + 0.5 + ox * out + oz * side, 1, p[1] + 0.5 + oz * out + ox * side);
    }

    @Override
    Location spawn(Player p, int i) {
        return island(team.get(p.getUniqueId()), 1, 0);
    }

    @Override
    void nameColors() {
        for (int t = 0; t < teamCount(); t++) colorTeam(t, COLORS[t]);
    }

    @Override
    void kit(Player p) {
        int t = team.get(p.getUniqueId());
        PlayerInventory v = p.getInventory();
        v.addItem(new ItemStack(Material.WOODEN_SWORD));
        v.setHelmet(dyed(Material.LEATHER_HELMET, t));
        v.setChestplate(dyed(Material.LEATHER_CHESTPLATE, t));
        wear(p);
    }

    private void wear(Player p) {
        int t = team.get(p.getUniqueId());
        Material[][] sets = {{Material.LEATHER_LEGGINGS, Material.LEATHER_BOOTS}, {Material.CHAINMAIL_LEGGINGS, Material.CHAINMAIL_BOOTS},
            {Material.IRON_LEGGINGS, Material.IRON_BOOTS}, {Material.DIAMOND_LEGGINGS, Material.DIAMOND_BOOTS}};
        int a = armor.getOrDefault(p.getUniqueId(), 0);
        p.getInventory().setLeggings(a == 0 ? dyed(sets[0][0], t) : new ItemStack(sets[a][0]));
        p.getInventory().setBoots(a == 0 ? dyed(sets[0][1], t) : new ItemStack(sets[a][1]));
    }

    @Override
    void started() {
        sayPlain("Collect iron and gold at your island and spend it at the shop (or /shop). Emeralds are in the middle.");
        for (Player p : online()) if (team.containsKey(p.getUniqueId())) {
            int t = team.get(p.getUniqueId());
            p.sendMessage(Component.text("You are on the " + COLOR_NAMES[t] + " team", COLORS[t]));
        }
    }

    @Override
    void everySecond() {
        for (int t = 0; t < teamCount(); t++) {
            int team = t;
            if (alive.stream().noneMatch(id -> this.team.get(id) == team)) continue;
            Location gen = island(t, 4, 0);
            drop(gen, Material.IRON_INGOT, 48);
            if (seconds % 6 == 0) drop(gen, Material.GOLD_INGOT, 16);
        }
        if (seconds % 20 == 0) {
            drop(maps.at(-1.5, 1, 0.5), Material.EMERALD, 4);
            drop(maps.at(2.5, 1, 0.5), Material.EMERALD, 4);
        }
        for (UUID id : List.copyOf(back.keySet())) {
            Player p = Bukkit.getPlayer(id);
            int s = back.merge(id, -1, Integer::sum);
            if (p == null || !alive.contains(id)) back.remove(id);
            else if (s > 0) p.sendActionBar(Component.text("Back in " + s, NamedTextColor.YELLOW));
            else {
                back.remove(id);
                p.teleport(spawn(p, 0));
                fresh(p, GameMode.SURVIVAL);
                kit(p);
            }
        }
        if (seconds == 600 && !beds.isEmpty()) {
            sayPlain("10 minutes are up: every bed is gone");
            for (int t : List.copyOf(beds)) breakBed(t, null);
        }
    }

    private void drop(Location at, Material m, int most) {
        int there = 0;
        for (Item i : at.getNearbyEntitiesByType(Item.class, 2)) if (i.getItemStack().getType() == m) there += i.getItemStack().getAmount();
        if (there >= most) return;
        Item i = at.getWorld().dropItem(at.clone().add(0, 0.3, 0), new ItemStack(m));
        i.setVelocity(new Vector());
    }

    // ---- beds ----

    /** The team whose bed this is, or -1. */
    private static int bedOf(Block b) {
        for (int t = 0; t < 4; t++) if (b.getType() == Maps.BED[t]) return t;
        return -1;
    }

    @Override
    boolean canBreak(Player p, Block b) {
        int t = bedOf(b);
        if (t < 0) return wasPlaced(b);
        if (t == team.get(p.getUniqueId())) {
            p.sendMessage(Component.text("That is your own bed.", NamedTextColor.RED));
            return false;
        }
        breakBed(t, p);
        return false; // already gone
    }

    private void breakBed(int t, Player by) {
        if (!beds.remove(t)) return;
        double[] at = Maps.around(t, teamCount(), RING);
        int ox = (int) Math.signum(at[0]), oz = (int) Math.signum(at[1]);
        for (int d = 4; d <= 5; d++) maps.at(at[0] - ox * d, 1, at[1] - oz * d).getBlock().setType(Material.AIR, false);
        if (by != null) say(Component.text(COLOR_NAMES[t] + "'s bed was broken by " + by.getName(), COLORS[t]));
        for (Player p : online()) {
            p.playSound(p, Sound.ENTITY_ENDER_DRAGON_GROWL, 0.4f, 1);
            if (team.getOrDefault(p.getUniqueId(), -1) == t) p.sendMessage(Component.text("Your bed is gone. You will not come back if you die!", NamedTextColor.RED));
        }
        drawSidebar();
    }

    @Override
    boolean canPlace(Player p, Block b) {
        if (b.getY() > Y + 30 || Math.abs(b.getX() - maps.cx) > 60 || Math.abs(b.getZ()) > 60) return false;
        for (int t = 0; t < teamCount(); t++) if (b.getLocation().add(0.5, 0, 0.5).distanceSquared(island(t, 1, 0)) < 5) {
            p.sendMessage(Component.text("Not on a starting spot.", NamedTextColor.RED));
            return false;
        }
        return true;
    }

    // ---- dying ----

    @Override
    void died(Player p, Player killer) {
        if (back.containsKey(p.getUniqueId())) return;
        if (killer != null && killer != p && playing(killer)) {
            for (ItemStack i : p.getInventory().getContents()) {
                if (i != null && (i.getType() == Material.IRON_INGOT || i.getType() == Material.GOLD_INGOT || i.getType() == Material.EMERALD)) killer.getInventory().addItem(i);
            }
        }
        if (!beds.contains(team.get(p.getUniqueId()))) {
            out(p, killer);
            return;
        }
        say(Component.text(p.getName(), COLORS[team.get(p.getUniqueId())]).append(Component.text(killer == null ? " died" : " was killed by " + killer.getName(), NamedTextColor.GRAY)));
        spectate(p);
        back.put(p.getUniqueId(), 5);
    }

    boolean isBack(Player p) {
        return !back.containsKey(p.getUniqueId());
    }

    @Override
    void timeUp() {
        sayPlain("Time is up");
        win(List.of());
    }

    @Override
    List<Component> sidebar() {
        List<Component> l = new ArrayList<>();
        for (int t = 0; t < teamCount(); t++) {
            int team = t;
            long n = alive.stream().filter(id -> this.team.get(id) == team).count();
            l.add(Component.text(COLOR_NAMES[t] + ": ", COLORS[t]).append(Component.text(n == 0 ? "out" : beds.contains(t) ? "bed safe" : n + " left", NamedTextColor.WHITE)));
        }
        return l;
    }

    // ---- shop ----

    void openShop(Player p) {
        Inventory[] box = new Inventory[1];
        box[0] = Bukkit.createInventory(new Shop(box, this), 27, Component.text("Shop"));
        for (int i = 0; i < SHOP.size(); i++) {
            Offer o = SHOP.get(i);
            ItemStack icon = new ItemStack(o.icon(), o.amount());
            String money = o.money().getKey().getKey().replace("_ingot", "");
            icon.editMeta(m -> m.lore(List.of(Component.text(o.price() + " " + money, NamedTextColor.YELLOW).decoration(TextDecoration.ITALIC, false))));
            box[0].setItem(i, icon);
        }
        p.openInventory(box[0]);
    }

    /** Works by clicking and by "/shop wool", which is easier for bots. */
    void buy(Player p, String id) {
        Offer o = SHOP.stream().filter(x -> x.id().equalsIgnoreCase(id)).findFirst().orElse(null);
        if (o == null) {
            p.sendMessage(Component.text("The shop has: " + String.join(", ", SHOP.stream().map(Offer::id).toList()), NamedTextColor.RED));
            return;
        }
        if (!playing(p) || !isBack(p) || p.getLocation().distanceSquared(island(team.get(p.getUniqueId()), 0, 0)) > 15 * 15) {
            p.sendMessage(Component.text("Go to your own island to buy things.", NamedTextColor.RED));
            return;
        }
        int level = switch (o.id()) {
            case "chainarmor" -> 1;
            case "ironarmor" -> 2;
            case "diamondarmor" -> 3;
            default -> 0;
        };
        if (level > 0 && armor.getOrDefault(p.getUniqueId(), 0) >= level) {
            p.sendMessage(Component.text("You already have that or better.", NamedTextColor.RED));
            return;
        }
        String money = o.money().getKey().getKey().replace("_ingot", "");
        if (!p.getInventory().containsAtLeast(new ItemStack(o.money()), o.price())) {
            p.sendMessage(Component.text("That costs " + o.price() + " " + money + ".", NamedTextColor.RED));
            return;
        }
        p.getInventory().removeItem(new ItemStack(o.money(), o.price()));
        if (level > 0) {
            armor.put(p.getUniqueId(), level);
            wear(p);
        } else {
            Material m = o.id().equals("wool") ? Maps.WOOL[team.get(p.getUniqueId())] : o.icon();
            if (m.name().endsWith("_SWORD")) p.getInventory().remove(Material.WOODEN_SWORD);
            for (ItemStack rest : p.getInventory().addItem(new ItemStack(m, o.amount())).values()) p.getWorld().dropItem(p.getLocation(), rest);
        }
        p.playSound(p, Sound.ENTITY_ITEM_PICKUP, 1, 1);
    }
}
