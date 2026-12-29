import com.destroystokyo.paper.profile.PlayerProfile;
import com.destroystokyo.paper.profile.ProfileProperty;
import com.google.gson.JsonElement;
import com.google.gson.JsonParser;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import net.kyori.adventure.text.Component;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.enchantments.Enchantment;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.SkullMeta;
import org.bukkit.plugin.java.JavaPlugin;

/** Mobs rarely drop their head when a player kills them, and a player's head goes in their death chest. */
final class Heads implements Listener {
    private static final double CHANCE = 0.02, PER_LOOTING = 0.005, BOSS_CHANCE = 0.1;
    private static final Map<String, Material> VANILLA = Map.of("skeleton", Material.SKELETON_SKULL,
        "wither_skeleton", Material.WITHER_SKELETON_SKULL, "zombie", Material.ZOMBIE_HEAD, "creeper", Material.CREEPER_HEAD,
        "piglin", Material.PIGLIN_HEAD, "ender_dragon", Material.DRAGON_HEAD);

    private final Map<String, String> textures = new HashMap<>();
    double chance = CHANCE;

    Heads(JavaPlugin plugin) {
        try (var in = new InputStreamReader(plugin.getResource("heads.json"), StandardCharsets.UTF_8)) {
            for (Map.Entry<String, JsonElement> e : JsonParser.parseReader(in).getAsJsonObject().entrySet()) {
                textures.put(e.getKey(), e.getValue().getAsString());
            }
        } catch (Exception e) {
            plugin.getLogger().warning("No mob heads: " + e);
        }
        chance = Double.parseDouble(System.getProperty("servertools.headchance", "" + CHANCE));
    }

    @EventHandler(ignoreCancelled = true)
    public void onMobDeath(EntityDeathEvent event) {
        LivingEntity mob = event.getEntity();
        Player killer = mob.getKiller();
        if (mob instanceof Player || killer == null || !Worlds.isSurvival(mob.getWorld())) return;
        String type = mob.getType().getKey().getKey();
        boolean boss = type.equals("wither") || type.equals("warden") || type.equals("elder_guardian") || type.equals("ender_dragon");
        double odds = boss ? Math.max(chance, BOSS_CHANCE)
            : chance + PER_LOOTING * killer.getInventory().getItemInMainHand().getEnchantmentLevel(Enchantment.LOOTING);
        if (ThreadLocalRandom.current().nextDouble() >= odds) return;
        ItemStack head = mobHead(mob, type);
        if (head != null) event.getDrops().add(head);
    }

    private ItemStack mobHead(LivingEntity mob, String type) {
        if (VANILLA.containsKey(type)) return new ItemStack(VANILLA.get(type));
        String texture = textures.get(type);
        if (texture == null) return null;
        ItemStack head = new ItemStack(Material.PLAYER_HEAD);
        head.editMeta(SkullMeta.class, meta -> {
            // The same id every time, so heads of one kind stack.
            PlayerProfile profile = Bukkit.createProfile(UUID.nameUUIDFromBytes(("mobhead:" + type).getBytes(StandardCharsets.UTF_8)));
            profile.setProperty(new ProfileProperty("textures", texture));
            meta.setPlayerProfile(profile);
            meta.itemName(Component.translatable(mob.getType().translationKey()).append(Component.text(" Head")));
            NamespacedKey sound = NamespacedKey.minecraft("entity." + type + ".ambient");
            if (Registry.SOUNDS.get(sound) != null) meta.setNoteBlockSound(sound); // plays on a note block
        });
        return head;
    }

    /** Runs before the death chest is placed. Dying with nothing leaves nothing, so no chests pile up. */
    @EventHandler(priority = EventPriority.NORMAL, ignoreCancelled = true)
    public void onPlayerDeath(PlayerDeathEvent event) {
        if (event.getKeepInventory() || event.getDrops().isEmpty() || !Worlds.isSurvival(event.getEntity().getWorld())) return;
        ItemStack head = new ItemStack(Material.PLAYER_HEAD);
        head.editMeta(SkullMeta.class, meta -> meta.setPlayerProfile(event.getEntity().getPlayerProfile()));
        event.getDrops().add(head);
    }
}
