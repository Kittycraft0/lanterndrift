import com.github.retrooper.packetevents.PacketEvents;
import com.github.retrooper.packetevents.event.PacketListenerAbstract;
import com.github.retrooper.packetevents.event.PacketReceiveEvent;
import com.github.retrooper.packetevents.event.PacketSendEvent;
import com.github.retrooper.packetevents.protocol.item.ItemStack;
import com.github.retrooper.packetevents.protocol.packettype.PacketType;
import com.github.retrooper.packetevents.protocol.player.DiggingAction;
import com.github.retrooper.packetevents.wrapper.play.client.WrapperPlayClientPlayerDigging;
import com.github.retrooper.packetevents.wrapper.play.server.WrapperPlayServerEntityEquipment;
import com.github.retrooper.packetevents.wrapper.play.server.WrapperPlayServerSetPassengers;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Stream;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeInstance;
import org.bukkit.attribute.AttributeModifier;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.data.FaceAttachable;
import org.bukkit.craftbukkit.block.data.CraftBlockData;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.level.EmptyBlockGetter;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.BlockDisplay;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.util.Transformation;
import org.joml.Quaternionf;
import org.joml.Vector3f;

/** /ride a player, and /blockmorph: look like a block and snap into the grid when standing still. */
public class FunKit extends JavaPlugin implements Listener {
    private static final int SNAP_TICKS = 40;    // stand still this long to become a real-looking block
    private static final double SEE_RANGE = 96;

    private static final class Morph {
        BlockData data;
        BlockDisplay display;   // what everyone else sees
        BlockDisplay mirror;    // what the player sees of themselves, null when switched off
        double height;
        boolean resize = true;
        Location last;
        int still;
        volatile Block snapped;
    }

    private final Map<UUID, Morph> morphs = new ConcurrentHashMap<>();
    private MobSelf mobs; // null without AdvancedMorph
    private final NamespacedKey sizeKey = new NamespacedKey(this, "size");
    private final NamespacedKey viewKey = new NamespacedKey(this, "morphview"); // 0 off, 1 full, 2 flat
    private final NamespacedKey ownSizeKey = new NamespacedKey(this, "morphsize"); // blocks tall, chosen by the player
    private final Set<Integer> hiddenGear = ConcurrentHashMap.newKeySet(); // entity ids, read off-thread

    @Override
    public void onEnable() {
        getServer().getPluginManager().registerEvents(this, this);
        getServer().getScheduler().runTaskTimer(this, this::tick, 1, 1);
        if (getServer().getPluginManager().isPluginEnabled("AdvancedMorph")) {
            mobs = new MobSelf(this);
            getServer().getScheduler().runTaskTimer(this, mobs::tick, 1, 1);
        }
        PacketEvents.getAPI().getEventManager().registerListener(new PacketListenerAbstract() {
            @Override
            public void onPacketSend(PacketSendEvent event) {
                if (hiddenGear.isEmpty() || event.getPacketType() != PacketType.Play.Server.ENTITY_EQUIPMENT) return;
                WrapperPlayServerEntityEquipment w = new WrapperPlayServerEntityEquipment(event);
                if (!hiddenGear.contains(w.getEntityId())) return;
                w.getEquipment().forEach(e -> e.setItem(ItemStack.EMPTY));
                event.markForReEncode(true);
            }

            @Override
            public void onPacketReceive(PacketReceiveEvent event) {
                if (morphs.isEmpty() || event.getPacketType() != PacketType.Play.Client.PLAYER_DIGGING) return;
                WrapperPlayClientPlayerDigging w = new WrapperPlayClientPlayerDigging(event);
                if (w.getAction() != DiggingAction.START_DIGGING) return;
                var p = w.getBlockPosition();
                for (Map.Entry<UUID, Morph> e : morphs.entrySet()) {
                    Block b = e.getValue().snapped;
                    if (b != null && b.getX() == p.getX() && b.getY() == p.getY() && b.getZ() == p.getZ()) {
                        event.setCancelled(true);
                        UUID attacker = event.getUser().getUUID();
                        Bukkit.getScheduler().runTask(FunKit.this, () -> hit(attacker, e.getKey(), b));
                        return;
                    }
                }
            }
        });
    }

    @Override
    public void onDisable() {
        for (UUID id : List.copyOf(morphs.keySet())) {
            Player p = Bukkit.getPlayer(id);
            if (p != null) unmorph(p);
        }
        if (mobs != null) mobs.clear();
    }

    // ---- shared by block and mob disguises ----

    /** Makes the player as tall as what they look like. */
    void resize(Player p, double height) {
        AttributeInstance scale = p.getAttribute(Attribute.SCALE);
        if (scale == null) return;
        scale.removeModifier(sizeKey);
        if (height > 0) {
            Double own = p.getPersistentDataContainer().get(ownSizeKey, PersistentDataType.DOUBLE);
            double factor = Math.clamp((own == null ? height : own) / 1.8, 0.0625, 4); // the game's own limits: 0.11 to 7.2 blocks
            // Transient: never saved, so nobody can be stuck tiny after a crash.
            scale.addTransientModifier(new AttributeModifier(sizeKey, factor - 1, AttributeModifier.Operation.ADD_SCALAR));
        }
    }

    /** Whether the player wants to see their own disguise. */
    boolean seesSelf(Player p, boolean normally) {
        Byte set = p.getPersistentDataContainer().get(viewKey, PersistentDataType.BYTE);
        return set == null ? normally : set != 0;
    }

    private boolean flat(Player p) {
        Byte set = p.getPersistentDataContainer().get(viewKey, PersistentDataType.BYTE);
        return set != null && set == 2;
    }

    private boolean size(CommandSender sender, String[] args) {
        if (!(sender instanceof Player p)) return say(sender, "Only players can do that.", false);
        if (args.length != 1) return false;
        if (args[0].equalsIgnoreCase("auto")) {
            p.getPersistentDataContainer().remove(ownSizeKey);
        } else {
            double blocks;
            try {
                blocks = Double.parseDouble(args[0]);
            } catch (NumberFormatException e) {
                return false;
            }
            if (!(blocks >= 0.12 && blocks <= 7.2)) return say(p, "Pick a height from 0.12 to 7.2 blocks, or auto.", false);
            p.getPersistentDataContainer().set(ownSizeKey, PersistentDataType.DOUBLE, blocks);
        }
        Morph m = morphs.get(p.getUniqueId());
        if (m != null) {
            if (m.resize) resize(p, m.height);
            remirror(p, m);
        } else if (mobs != null) {
            mobs.resizeAgain(p);
        }
        return say(p, args[0].equalsIgnoreCase("auto") ? "You are now as tall as whatever you are disguised as."
            : "You are now " + args[0] + " blocks tall while disguised. /morphsize auto to undo.", true);
    }

    private boolean view(CommandSender sender, String[] args) {
        if (!(sender instanceof Player p)) return say(sender, "Only players can do that.", false);
        if (args.length != 1) return false;
        String mode = args[0].toLowerCase(Locale.ROOT);
        if (!List.of("on", "off", "full", "flat").contains(mode)) return false;
        p.getPersistentDataContainer().set(viewKey, PersistentDataType.BYTE, (byte) (mode.equals("off") ? 0 : mode.equals("flat") ? 2 : 1));
        Morph m = morphs.get(p.getUniqueId());
        if (m != null) remirror(p, m);
        return say(p, switch (mode) {
            case "off" -> "You no longer see your own disguise.";
            case "flat" -> "You see your own block a little flatter, so it shows when you look down. Others still see it full size.";
            default -> "You see your own disguise exactly as others do. As a mob, turn this off again to click on things.";
        }, true);
    }

    // ---- commands ----

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (command.getName().equals("ride")) return ride(sender, args);
        if (command.getName().equals("morphview")) return view(sender, args);
        if (command.getName().equals("morphsize")) return size(sender, args);
        if (!(sender instanceof Player p)) return say(sender, "Only players can do that.", false);
        if (args.length != 1) return false;
        if (args[0].equalsIgnoreCase("off")) {
            if (!morphs.containsKey(p.getUniqueId())) return say(p, "You are not a block.", false);
            unmorph(p);
            return say(p, "You are yourself again.", true);
        }
        BlockData data;
        try {
            data = Bukkit.createBlockData(args[0].toLowerCase(Locale.ROOT)); // also takes oak_slab[type=top]
        } catch (IllegalArgumentException e) {
            return say(p, "That is not a block you can turn into.", false);
        }
        Material m = data.getMaterial();
        if (m.isAir() || m == Material.WATER || m == Material.LAVA) return say(p, "That is not a block you can turn into.", false);
        if (p.hasMetadata("vanished")) return say(p, "You are vanished. Use /vanish first.", false);
        // Buttons and levers start out on a wall; sit them on the floor unless asked otherwise.
        if (!args[0].contains("[") && data instanceof FaceAttachable f) f.setAttachedFace(FaceAttachable.AttachedFace.FLOOR);
        morph(p, data);
        return say(p, "You are now " + pretty(m) + ". Stand still for 2 seconds to lock into place. /blockmorph off to stop.", true);
    }

    private boolean ride(CommandSender sender, String[] args) {
        Player target = args.length == 1 ? Bukkit.getPlayerExact(args[0]) : null;
        if (target == null && args.length == 1) target = Bukkit.getPlayerExact("." + args[0]);
        if (target == null && args.length == 1) target = Bukkit.getPlayerExact("+" + args[0]); // Roblox
        if (args.length > 1) { // the vanilla form: /ride <who> mount|dismount ...
            if (!sender.hasPermission("minecraft.command.ride")) return say(sender, "Usage: /ride <player>", false);
            return Bukkit.dispatchCommand(sender, "minecraft:ride " + String.join(" ", args));
        }
        if (!(sender instanceof Player p)) return say(sender, "Only players can do that.", false);
        if (args.length == 0) {
            if (!p.leaveVehicle()) return say(p, "Usage: /ride <player>", false);
            return true;
        }
        if (target == null || !p.canSee(target)) return say(p, "That player is not online.", false);
        if (target == p) return say(p, "You cannot ride yourself.", false);
        for (Entity e = target; e != null; e = e.getVehicle()) {
            if (e == p) return say(p, target.getName() + " is already riding you.", false);
        }
        if (target.getWorld() != p.getWorld() || target.getLocation().distanceSquared(p.getLocation()) > 100) {
            return say(p, "Get within 10 blocks of " + target.getName() + " first.", false);
        }
        p.leaveVehicle();
        Entity seat = target; // sit on top of whoever is already up there
        while (!seat.getPassengers().isEmpty()) seat = seat.getPassengers().getFirst();
        if (!seat.addPassenger(p)) return say(p, "You cannot ride them right now.", false);
        if (seat instanceof Player s) syncPassengers(s);
        return say(p, "Riding " + target.getName() + ". Sneak to get off.", true);
    }

    /** The game does not always tell a player who is sitting on them, so say it directly. */
    private void syncPassengers(Player vehicle) {
        int[] ids = vehicle.getPassengers().stream().mapToInt(Entity::getEntityId).toArray();
        PacketEvents.getAPI().getPlayerManager()
            .sendPacket(vehicle, new WrapperPlayServerSetPassengers(vehicle.getEntityId(), ids));
    }

    @EventHandler
    public void onDismount(org.bukkit.event.entity.EntityDismountEvent event) {
        if (event.getDismounted() instanceof Player v && event.getEntity() instanceof Player) {
            Bukkit.getScheduler().runTask(this, () -> { if (v.isOnline()) syncPassengers(v); });
        }
    }

    @Override
    public List<String> onTabComplete(CommandSender sender, Command command, String label, String[] args) {
        if (args.length != 1) return List.of();
        String typed = args[0].toLowerCase(Locale.ROOT);
        if (command.getName().equals("morphview")) return Stream.of("full", "flat", "off").filter(s -> s.startsWith(typed)).toList();
        if (command.getName().equals("morphsize")) return Stream.of("auto", "0.5", "1", "1.8").filter(s -> s.startsWith(typed)).toList();
        Stream<String> all = command.getName().equals("ride")
            ? Bukkit.getOnlinePlayers().stream().filter(o -> o != sender && (!(sender instanceof Player s) || s.canSee(o))).map(Player::getName)
            : Stream.concat(Stream.of("off"), Stream.of(Material.values())
                .filter(m -> !m.isLegacy() && m.isBlock() && !m.isAir()).map(m -> m.getKey().getKey()));
        return all.filter(s -> s.toLowerCase(Locale.ROOT).startsWith(typed)).limit(60).toList();
    }

    // ---- block disguise ----

    private void morph(Player p, BlockData data) {
        morph(p, data, true);
    }

    /** For minigames: look like this block, with or without changing size. */
    public void disguise(Player p, BlockData data, boolean resize) {
        morph(p, data, resize);
    }

    /** For minigames: back to normal, whatever they were. */
    public void undisguise(Player p) {
        unmorph(p);
        if (mobs != null) mobs.unmorph(p);
    }

    private void morph(Player p, BlockData data, boolean resize) {
        unmorph(p);
        if (mobs != null) mobs.unmorph(p); // one disguise at a time
        Morph morph = new Morph();
        morph.data = data;
        morph.height = heightOf(data);
        morph.last = p.getLocation();
        morph.display = spawnDisplay(p, morph.data);
        morph.resize = resize;
        if (resize) resize(p, morph.height);
        if (seesSelf(p, true)) morph.mirror = spawnMirror(p, morph);
        morphs.put(p.getUniqueId(), morph);
        hiddenGear.add(p.getEntityId());
        gear(p, true);
        hide(p);
    }

    /** How tall the block's outline is: a slab is 0.5, a floor button 0.125. */
    private static double heightOf(BlockData data) {
        var shape = ((CraftBlockData) data).getState().getShape(EmptyBlockGetter.INSTANCE, BlockPos.ZERO);
        return shape.isEmpty() ? 1 : Math.min(shape.max(Direction.Axis.Y), 1);
    }

    private void remirror(Player p, Morph m) {
        if (m.mirror != null) m.mirror.remove();
        m.mirror = seesSelf(p, true) ? spawnMirror(p, m) : null;
    }

    /**
     * The player's own copy: the real size, so F5 shows what everyone else sees. In "flat" mode its top
     * is kept just below their eyes instead, so they also see it when looking down.
     */
    private BlockDisplay spawnMirror(Player p, Morph m) {
        float flat = flat(p) ? 0.8f : 1; // eyes are at 0.9 of the height
        BlockDisplay d = p.getWorld().spawn(upright(p.getLocation()), BlockDisplay.class, e -> {
            e.setVisibleByDefault(false);
            e.setBlock(m.data);
            e.setPersistent(false);
            e.setInvisible(true);
            e.setTeleportDuration(1);
            e.setTransformation(new Transformation(new Vector3f(-0.5f, 0, -0.5f), new Quaternionf(),
                new Vector3f(1, flat, 1), new Quaternionf()));
        });
        p.showEntity(this, d);
        return d;
    }

    private static Location upright(Location at) {
        at.setYaw(0);
        at.setPitch(0);
        return at;
    }

    private BlockDisplay spawnDisplay(Player p, BlockData data) {
        Location at = upright(p.getLocation());
        BlockDisplay d = p.getWorld().spawn(at, BlockDisplay.class, e -> {
            e.setBlock(data);
            e.setPersistent(false);
            e.setInvisible(true); // the block still shows, but F3+B no longer marks it
            e.setTeleportDuration(2);
            e.setTransformation(new Transformation(new Vector3f(-0.5f, 0, -0.5f), new Quaternionf(),
                new Vector3f(1, 1, 1), new Quaternionf()));
        });
        p.hideEntity(this, d); // it would sit right in their own view
        return d;
    }

    private void hide(Player p) {
        p.addPotionEffect(new PotionEffect(PotionEffectType.INVISIBILITY, PotionEffect.INFINITE_DURATION, 0, true, false, false));
    }

    private void unmorph(Player p) {
        Morph m = morphs.remove(p.getUniqueId());
        if (m == null) return;
        unsnap(p, m);
        m.display.remove();
        if (m.mirror != null) m.mirror.remove();
        resize(p, 0);
        hiddenGear.remove(p.getEntityId());
        PotionEffect e = p.getPotionEffect(PotionEffectType.INVISIBILITY);
        if (e != null && e.isInfinite()) p.removePotionEffect(PotionEffectType.INVISIBILITY);
        gear(p, false);
    }

    private void gear(Player p, boolean hidden) {
        for (Player v : viewers(p.getLocation(), p)) {
            for (EquipmentSlot s : List.of(EquipmentSlot.HAND, EquipmentSlot.OFF_HAND, EquipmentSlot.HEAD,
                    EquipmentSlot.CHEST, EquipmentSlot.LEGS, EquipmentSlot.FEET)) {
                v.sendEquipmentChange(p, s, hidden ? null : p.getInventory().getItem(s));
            }
        }
    }

    private List<Player> viewers(Location at, Player except) {
        List<Player> out = new ArrayList<>();
        for (Player v : at.getWorld().getPlayers()) {
            if (v != except && v.getLocation().distanceSquared(at) < SEE_RANGE * SEE_RANGE) out.add(v);
        }
        return out;
    }

    private void tick() {
        for (Map.Entry<UUID, Morph> e : morphs.entrySet()) {
            Player p = Bukkit.getPlayer(e.getKey());
            if (p == null) continue;
            if (p.hasMetadata("vanished")) {
                unmorph(p); // the block would give them away
                continue;
            }
            Morph m = e.getValue();
            Location now = p.getLocation();
            if (!m.display.isValid() || m.display.getWorld() != now.getWorld()) {
                m.display.remove();
                m.display = spawnDisplay(p, m.data);
                if (m.mirror != null) {
                    m.mirror.remove();
                    m.mirror = spawnMirror(p, m);
                }
            }
            boolean moved = m.last.getWorld() != now.getWorld() || m.last.distanceSquared(now) > 0.0004;
            m.last = now;
            if (moved) {
                m.still = 0;
                unsnap(p, m);
            } else {
                m.still++;
            }
            if (m.mirror != null) { // locked in: show it on the grid, exactly where others see it
                m.mirror.teleport(m.snapped == null ? upright(now.clone()) : m.snapped.getLocation().add(0.5, 0, 0.5));
            }
            if (m.snapped == null) {
                m.display.teleport(upright(now.clone()));
                if (m.still >= SNAP_TICKS && p.getVehicle() == null) snap(p, m);
            } else if (m.still % 20 == 0) { // for people who just came into view
                for (Player v : viewers(now, p)) v.sendBlockChange(m.snapped.getLocation(), m.data);
            }
            if (m.still % 20 == 0) {
                if (!p.hasPotionEffect(PotionEffectType.INVISIBILITY)) hide(p);
                p.sendActionBar(Component.text(m.snapped != null ? "Locked in as " + pretty(m.data.getMaterial())
                    : "Disguised as " + pretty(m.data.getMaterial()), m.snapped != null ? NamedTextColor.GREEN : NamedTextColor.GRAY));
            }
        }
    }

    private void snap(Player p, Morph m) {
        Block b = p.getLocation().add(0, 0.01, 0).getBlock();
        if (!b.getType().isAir()) return;
        m.snapped = b;
        m.display.setBlock(Material.AIR.createBlockData());
        for (Player v : viewers(b.getLocation(), p)) v.sendBlockChange(b.getLocation(), m.data);
    }

    private void unsnap(Player p, Morph m) {
        Block b = m.snapped;
        if (b == null) return;
        m.snapped = null;
        m.still = 0;
        m.display.setBlock(m.data);
        for (Player v : viewers(b.getLocation(), p)) v.sendBlockChange(b.getLocation(), b.getBlockData());
    }

    /** Punching the fake block hits the player inside it. */
    private void hit(UUID attackerId, UUID hiderId, Block b) {
        Player attacker = Bukkit.getPlayer(attackerId);
        Player hider = Bukkit.getPlayer(hiderId);
        Morph m = morphs.get(hiderId);
        if (attacker == null || hider == null || m == null || attacker == hider || !b.equals(m.snapped)) return;
        if (attacker.getWorld() != b.getWorld()
            || attacker.getEyeLocation().distanceSquared(b.getLocation().add(0.5, 0.5, 0.5)) > 49) return;
        unsnap(hider, m);
        attacker.attack(hider);
    }

    @EventHandler
    public void onQuit(PlayerQuitEvent event) {
        unmorph(event.getPlayer());
    }

    @EventHandler
    public void onDeath(PlayerDeathEvent event) {
        unmorph(event.getPlayer());
    }

    // Command blocks run with full rights, so without this anyone who may place one could get
    // around their rank (ban, op or rank themselves up through it).
    private static final java.util.regex.Pattern STAFF_ONLY = java.util.regex.Pattern.compile(
        "(^|\\brun\\s+)/?([a-z0-9_-]+:)?(ban|ban-ip|banip|pardon|pardon-ip|kick|op|deop|whitelist|stop|restart|reload|rl"
        + "|lp|luckperms|perm|perms|permission|permissions|plugman|plugmanx|plm)(\\s|$)",
        java.util.regex.Pattern.CASE_INSENSITIVE);

    @EventHandler
    public void onBlockCommand(org.bukkit.event.server.ServerCommandEvent event) {
        CommandSender s = event.getSender();
        boolean block = s instanceof org.bukkit.command.BlockCommandSender || s instanceof org.bukkit.entity.minecart.CommandMinecart;
        if (block && STAFF_ONLY.matcher(event.getCommand().trim()).find()) {
            event.setCancelled(true);
            getLogger().warning("Stopped a command block from running: " + event.getCommand());
        }
    }

    private static String pretty(Material m) {
        return m.getKey().getKey().replace('_', ' ');
    }

    private static boolean say(CommandSender to, String text, boolean good) {
        to.sendMessage(Component.text(text, good ? NamedTextColor.GREEN : NamedTextColor.RED));
        return true;
    }
}
