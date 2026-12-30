import com.destroystokyo.paper.profile.PlayerProfile;
import com.destroystokyo.paper.profile.ProfileProperty;
import com.google.gson.JsonElement;
import com.google.gson.JsonParser;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.WeakHashMap;
import net.kyori.adventure.text.Component;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.entity.Creeper;
import org.bukkit.entity.Entity;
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

/** Mobs drop their head only when a charged creeper blows them up, and a player's head goes in their death chest. */
final class Heads implements Listener {
    /** Minecraft itself drops these from a charged creeper. Adding ours would give two. */
    private static final Set<String> VANILLA = Set.of("skeleton", "wither_skeleton", "zombie", "creeper", "piglin");

    private final Map<String, String> textures = new HashMap<>();
    /** One head per creeper, like in Minecraft. */
    private final Set<Entity> used = Collections.newSetFromMap(new WeakHashMap<>());

    Heads(JavaPlugin plugin) {
        try (var in = new InputStreamReader(plugin.getResource("heads.json"), StandardCharsets.UTF_8)) {
            for (Map.Entry<String, JsonElement> e : JsonParser.parseReader(in).getAsJsonObject().entrySet()) {
                textures.put(e.getKey(), e.getValue().getAsString());
            }
        } catch (Exception e) {
            plugin.getLogger().warning("No mob heads: " + e);
        }
    }

    @EventHandler(ignoreCancelled = true)
    public void onMobDeath(EntityDeathEvent event) {
        LivingEntity mob = event.getEntity();
        if (mob instanceof Player || !Worlds.isSurvival(mob.getWorld())) return;
        if (!(event.getDamageSource().getCausingEntity() instanceof Creeper creeper) || !creeper.isPowered() || used.contains(creeper)) return;
        String type = mob.getType().getKey().getKey();
        if (VANILLA.contains(type)) {
            used.add(creeper);
            return;
        }
        ItemStack head = mobHead(mob, type);
        if (head == null) return;
        used.add(creeper);
        event.getDrops().add(head);
    }

    private ItemStack mobHead(LivingEntity mob, String type) {
        if (type.equals("ender_dragon")) return new ItemStack(Material.DRAGON_HEAD);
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
