import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Sound;
import org.bukkit.entity.Player;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;

/** Block Hunt: hiders look like blocks in a small town, seekers try to find them. */
final class Hunt extends Match {
    private static final int HIDE = 30, HINT = 45;
    private static final int HIDERS = 0, SEEKERS = 1;

    record Picker(Inventory[] box, Hunt match) implements InventoryHolder {
        @Override
        public Inventory getInventory() {
            return box[0];
        }
    }

    private final Map<UUID, Material> looks = new HashMap<>();
    private final Set<UUID> found = new HashSet<>();
    private boolean loose; // seekers are out

    Hunt(Arcade a, int slot, boolean open) {
        super(a, Kind.HUNT, slot, open);
    }

    @Override
    int limit() {
        return HIDE + 240;
    }

    @Override
    void build() {
        maps.town();
        int seekers = Math.max(1, players / 4), i = 0;
        for (UUID id : List.copyOf(team.keySet())) team.put(id, i++ < seekers ? SEEKERS : HIDERS);
    }

    private boolean seeker(Player p) {
        return team.getOrDefault(p.getUniqueId(), HIDERS) == SEEKERS;
    }

    @Override
    Location spawn(Player p, int i) {
        if (seeker(p)) return room.facingMiddle(0.5, 1, 0.5);
        double a = Math.random() * 2 * Math.PI;
        return maps.facingMiddle(0.5 + Math.cos(a) * 5, 1, 0.5 + Math.sin(a) * 5);
    }

    @Override
    void kit(Player p) {
        if (seeker(p)) {
            armSeeker(p);
            return;
        }
        looks.computeIfAbsent(p.getUniqueId(), k -> maps.pick(Maps.PROPS));
        p.getInventory().setItem(0, Arcade.item(Material.CHEST, "Pick your block", 1));
        disguise(p);
    }

    private void armSeeker(Player p) {
        p.getInventory().addItem(new ItemStack(Material.IRON_SWORD));
        p.getInventory().setHelmet(new ItemStack(Material.IRON_HELMET));
        p.addPotionEffect(new PotionEffect(PotionEffectType.SPEED, PotionEffect.INFINITE_DURATION, 0, true, false, false));
    }

    private void disguise(Player p) {
        Bukkit.getScheduler().runTaskLater(arcade, () -> {
            if (alive.contains(p.getUniqueId()) && !seeker(p) && state.ordinal() < State.ENDED.ordinal()) {
                // Everyone keeps their normal size unless switched on, or small blocks could hide where seekers cannot go.
                arcade.disguise(p, looks.get(p.getUniqueId()), arcade.huntSize());
            }
        }, 3);
    }

    @Override
    void started() {
        for (Player p : online()) {
            if (seeker(p)) p.sendMessage(Component.text("You are a seeker. You get to look for the others in " + HIDE + " seconds.", NamedTextColor.RED));
            else p.sendMessage(Component.text("You are " + name(looks.get(p.getUniqueId())) + ". Hide! Stand still for 2 seconds to lock into place. Other block: use the chest, or /game block NAME", NamedTextColor.GREEN));
        }
    }

    private static String name(Material m) {
        return "a " + m.getKey().getKey().replace('_', ' ');
    }

    @Override
    void everySecond() {
        if (seconds == HIDE) {
            loose = true;
            sayPlain("The seekers are coming!");
            for (Player p : online()) {
                if (playing(p) && seeker(p)) p.teleport(maps.facingMiddle(0.5, 1, 0.5));
                p.playSound(p, Sound.EVENT_RAID_HORN, 1, 1);
            }
        }
        if (loose && (seconds - HIDE) % HINT == HINT - 1) {
            sayPlain("Listen: the hiders make a sound");
            for (Player p : online()) if (playing(p) && !seeker(p)) p.getWorld().playSound(p.getLocation(), Sound.ENTITY_CAT_AMBIENT, 1.6f, 1);
        }
    }

    /** Blocks may only be changed while hiding, so nobody turns into something else mid-chase. */
    void choose(Player p, Material m) {
        if (!alive.contains(p.getUniqueId()) || seeker(p)) return;
        if (loose) {
            p.sendMessage(Component.text("Too late, the seekers are out.", NamedTextColor.RED));
            return;
        }
        if (m == null || !List.of(Maps.PROPS).contains(m)) {
            p.sendMessage(Component.text("Blocks: " + String.join(", ", List.of(Maps.PROPS).stream().map(x -> x.getKey().getKey()).toList()), NamedTextColor.RED));
            return;
        }
        looks.put(p.getUniqueId(), m);
        disguise(p);
        p.sendMessage(Component.text("You are " + name(m) + " now.", NamedTextColor.GREEN));
    }

    void openPicker(Player p) {
        Inventory[] box = new Inventory[1];
        box[0] = Bukkit.createInventory(new Picker(box, this), 18, Component.text("Pick your block"));
        for (Material m : Maps.PROPS) box[0].addItem(new ItemStack(m));
        p.openInventory(box[0]);
    }

    @Override
    void hit(EntityDamageEvent e, Player p, Player attacker) {
        if (attacker == null || seeker(p) || !seeker(attacker) || !loose) e.setCancelled(true);
    }

    /** A found hider helps to look for the rest. */
    @Override
    void died(Player p, Player killer) {
        if (seeker(p)) {
            p.teleport(maps.facingMiddle(0.5, 1, 0.5)); // fell out somehow
            return;
        }
        arcade.undisguise(p);
        found.add(p.getUniqueId());
        team.put(p.getUniqueId(), SEEKERS);
        say(Component.text(p.getName(), NamedTextColor.RED).append(Component.text((killer == null ? " was found" : " was found by " + killer.getName()) + " and is a seeker now", NamedTextColor.GRAY)));
        p.teleport(maps.facingMiddle(0.5, 1, 0.5));
        fresh(p, GameMode.SURVIVAL);
        armSeeker(p);
        checkWinner();
    }

    private List<UUID> side(int t) {
        return alive.stream().filter(id -> team.get(id) == t).toList();
    }

    @Override
    void checkWinner() {
        if (state != State.PLAYING && state != State.READY) return;
        if (side(HIDERS).isEmpty()) win(side(SEEKERS).stream().filter(id -> !found.contains(id)).toList());
        else if (side(SEEKERS).isEmpty()) win(side(HIDERS));
    }

    @Override
    void timeUp() {
        win(side(HIDERS));
    }

    @Override
    void win(List<UUID> winners) {
        if (state != State.ENDED) for (Player p : online()) arcade.undisguise(p);
        super.win(winners);
    }

    @Override
    List<Component> sidebar() {
        List<Component> l = new ArrayList<>();
        l.add(Component.text("Hiding: ", NamedTextColor.GREEN).append(Component.text(side(HIDERS).size(), NamedTextColor.WHITE)));
        l.add(Component.text("Seeking: ", NamedTextColor.RED).append(Component.text(side(SEEKERS).size(), NamedTextColor.WHITE)));
        return l;
    }
}
