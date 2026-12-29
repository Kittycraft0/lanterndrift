import com.destroystokyo.paper.event.entity.ProjectileCollideEvent;
import io.papermc.paper.event.player.AsyncChatEvent;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Container;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.entity.EntityPickupItemEvent;
import org.bukkit.event.entity.EntityTargetLivingEntityEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.player.PlayerAdvancementDoneEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.metadata.FixedMetadataValue;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;
import org.bukkit.plugin.java.JavaPlugin;

/** /vanish: admins disappear as if they had left. */
final class Vanish implements Listener {
    private record Look(Inventory[] box) implements InventoryHolder {
        @Override
        public Inventory getInventory() {
            return box[0];
        }
    }

    private final JavaPlugin plugin;
    private final NamespacedKey key;
    private final Set<UUID> hidden = ConcurrentHashMap.newKeySet();
    /** Read by the proxy, which answers the server list. */
    private final Path forProxy = Path.of("velocity", "plugins", "offlineprefix", "vanished.txt");

    Vanish(JavaPlugin plugin) {
        this.plugin = plugin;
        key = new NamespacedKey(plugin, "vanished");
        for (Player p : Bukkit.getOnlinePlayers()) if (isSaved(p)) hide(p);
        write();
        Bukkit.getScheduler().runTaskTimer(plugin, () -> {
            for (UUID id : hidden) {
                Player p = Bukkit.getPlayer(id);
                if (p != null) p.sendActionBar(Component.text("You are vanished", NamedTextColor.GRAY));
            }
        }, 40, 40);
    }

    boolean is(Player p) {
        return hidden.contains(p.getUniqueId());
    }

    private boolean isSaved(Player p) {
        return p.getPersistentDataContainer().has(key, PersistentDataType.BYTE);
    }

    private static boolean canSeeHidden(Player viewer) {
        return Ranks.atLeast(viewer, "admin");
    }

    boolean toggle(Player p) {
        if (!Ranks.atLeast(p, "admin")) return Say.bad(p, "Only admins and owners can vanish.");
        if (is(p)) {
            p.getPersistentDataContainer().remove(key);
            show(p);
            announce(p, "multiplayer.player.joined");
            discord("sendJoinMessage", p, p.getName() + " joined the server");
            write();
            return Say.good(p, "Everyone can see you again.");
        }
        p.leaveVehicle();
        p.eject();
        discord("sendLeaveMessage", p, p.getName() + " left the server");
        announce(p, "multiplayer.player.left");
        p.getPersistentDataContainer().set(key, PersistentDataType.BYTE, (byte) 1);
        hide(p);
        write();
        return Say.good(p, "You are vanished. Only admins and owners can see you. /vanish again to come back.");
    }

    private void announce(Player p, String what) {
        Component line = Component.translatable(what, NamedTextColor.YELLOW, p.displayName());
        for (Player v : Bukkit.getOnlinePlayers()) if (v != p) v.sendMessage(line);
    }

    /** DiscordSRV has no compile-time copy here, and must not be required. */
    private void discord(String method, Player p, String text) {
        Plugin d = Bukkit.getPluginManager().getPlugin("DiscordSRV");
        if (d == null || !d.isEnabled()) return;
        try {
            d.getClass().getMethod(method, Player.class, String.class).invoke(d, p, text);
        } catch (ReflectiveOperationException | RuntimeException e) {
            plugin.getLogger().warning("Discord was not told: " + e);
        }
    }

    private void hide(Player p) {
        hidden.add(p.getUniqueId());
        p.setMetadata("vanished", new FixedMetadataValue(plugin, true)); // read by the map, Discord and disguises
        p.setSleepingIgnored(true);
        p.setCollidable(false);
        for (Player v : Bukkit.getOnlinePlayers()) if (v != p && !canSeeHidden(v)) v.hidePlayer(plugin, p);
    }

    private void show(Player p) {
        hidden.remove(p.getUniqueId());
        p.removeMetadata("vanished", plugin);
        p.setSleepingIgnored(false);
        p.setCollidable(true);
        for (Player v : Bukkit.getOnlinePlayers()) if (v != p) v.showPlayer(plugin, p);
    }

    private void write() {
        try {
            Files.createDirectories(forProxy.getParent());
            String names = hidden.stream().map(Bukkit::getPlayer).filter(p -> p != null).map(Player::getName).collect(Collectors.joining("\n"));
            Files.writeString(forProxy, names);
        } catch (Exception e) {
            plugin.getLogger().warning("The server list may still show vanished players: " + e);
        }
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onJoin(PlayerJoinEvent event) {
        Player p = event.getPlayer();
        if (isSaved(p)) {
            if (canSeeHidden(p)) {
                hide(p);
                write();
                event.joinMessage(null);
                Say.good(p, "You are still vanished. /vanish to come back.");
            } else {
                p.getPersistentDataContainer().remove(key); // no longer an admin
                p.setSleepingIgnored(false);
                p.setCollidable(true);
            }
        }
        if (canSeeHidden(p)) return;
        for (UUID id : hidden) {
            Player v = Bukkit.getPlayer(id);
            if (v != null && v != p) p.hidePlayer(plugin, v);
        }
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onQuit(PlayerQuitEvent event) {
        if (!is(event.getPlayer())) return;
        event.quitMessage(null);
        Bukkit.getScheduler().runTask(plugin, () -> {
            hidden.remove(event.getPlayer().getUniqueId());
            write();
        });
    }

    @EventHandler(priority = EventPriority.HIGHEST)
    public void onDeath(PlayerDeathEvent event) {
        if (is(event.getEntity())) event.deathMessage(null);
    }

    @EventHandler(priority = EventPriority.HIGHEST)
    public void onAdvancement(PlayerAdvancementDoneEvent event) {
        if (is(event.getPlayer())) event.message(null);
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onChat(AsyncChatEvent event) {
        if (!is(event.getPlayer())) return;
        event.setCancelled(true);
        Say.bad(event.getPlayer(), "Not sent: you are vanished. /vanish to come back first.");
    }

    @EventHandler(ignoreCancelled = true)
    public void onTarget(EntityTargetLivingEntityEvent event) {
        if (event.getTarget() instanceof Player p && is(p)) event.setCancelled(true);
    }

    @EventHandler(ignoreCancelled = true)
    public void onPickup(EntityPickupItemEvent event) {
        if (event.getEntity() instanceof Player p && is(p)) event.setCancelled(true);
    }

    @EventHandler(ignoreCancelled = true)
    public void onProjectile(ProjectileCollideEvent event) {
        if (event.getCollidedWith() instanceof Player p && is(p)) event.setCancelled(true);
    }

    /** No pressure plates, and chests open as a silent look-only copy. */
    @EventHandler(ignoreCancelled = true)
    public void onInteract(PlayerInteractEvent event) {
        Player p = event.getPlayer();
        if (!is(p)) return;
        if (event.getAction() == Action.PHYSICAL) {
            event.setCancelled(true);
        } else if (event.getAction() == Action.RIGHT_CLICK_BLOCK && !p.isSneaking() && p.getGameMode() != GameMode.SPECTATOR
                && event.getClickedBlock().getState() instanceof Container c && c.getInventory().getSize() % 9 == 0) {
            event.setCancelled(true);
            Inventory[] box = new Inventory[1];
            box[0] = Bukkit.createInventory(new Look(box), c.getInventory().getSize(), Component.text("Looking only"));
            box[0].setContents(c.getInventory().getContents());
            p.openInventory(box[0]);
        }
    }

    @EventHandler
    public void onClick(InventoryClickEvent event) {
        if (event.getView().getTopInventory().getHolder(false) instanceof Look) event.setCancelled(true);
    }

    @EventHandler
    public void onDrag(InventoryDragEvent event) {
        if (event.getView().getTopInventory().getHolder(false) instanceof Look) event.setCancelled(true);
    }
}
