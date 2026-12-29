package com.mcserver.simpledeathchest;

import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.block.DoubleChest;
import org.bukkit.entity.Item;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityRemoveEvent;
import org.bukkit.event.entity.ItemDespawnEvent;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.persistence.PersistentDataType;
import java.util.HashSet;
import java.util.Set;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.BlockState;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.java.JavaPlugin;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;

// On death, puts the player's drops into a plain chest (double chest if needed) placed only into air
// near the death spot. No messages, no despawning. If no valid spot is found, items drop normally.
public class SimpleDeathChest extends JavaPlugin implements Listener {
    private static final int RADIUS = 6;      // horizontal search radius
    private static final int DOWN = 6;        // how far below the death spot to search
    private static final int UP = 16;         // how far above (e.g. out of water)
    private static final BlockFace[] SIDES = {BlockFace.EAST, BlockFace.SOUTH, BlockFace.WEST, BlockFace.NORTH};

    private static final double GROUP_RADIUS = 1.5;   // items this close count as "one spot"
    private static final int GROUP_AGE_WINDOW = 200;   // ticks: items dropped at about the same time
    private static final int REUSE_RADIUS = 3;         // reuse despawn chests this close
    private static final int VOID_RADIUS = 64;         // how far to look for ground above the void
    private NamespacedKey despawnKey;

    @Override
    public void onEnable() {
        despawnKey = new NamespacedKey(this, "despawn_chest");
        getServer().getPluginManager().registerEvents(this, this);
    }

    // Items about to despawn go into a plain chest (or chests) at that spot instead.
    /** /give shows a copy of the item for one tick that nobody can pick up. Saving it would make free items. */
    private static boolean isPretend(Item item) {
        return item.getPickupDelay() >= Short.MAX_VALUE || !isSurvival(item.getWorld());
    }

    /** Only the main world with its nether and end: minigames throw items away on purpose. */
    private static boolean isSurvival(World w) {
        String main = org.bukkit.Bukkit.getWorlds().get(0).getName();
        return w.getName().equals(main) || w.getName().equals(main + "_nether") || w.getName().equals(main + "_the_end");
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onDespawn(ItemDespawnEvent event) {
        if (isPretend(event.getEntity())) return;
        if (storeItems(event.getEntity(), event.getLocation(), true)) event.setCancelled(true);
    }

    // Items destroyed by damage (fire, lava, cactus, explosions, lightning, void, ...) go into a
    // chest instead. Each damaged item fires its own event; nearby ones reuse the same chest.
    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onItemDamage(EntityDamageEvent event) {
        if (!(event.getEntity() instanceof Item item) || isPretend(item)) return;
        if (storeItems(item, item.getLocation(), false)) event.setCancelled(true);
    }

    // Items falling out of the world are discarded without a damage event. The removal can't be
    // cancelled, so store a copy of the stack on the nearest ground instead.
    @EventHandler(priority = EventPriority.HIGH)
    public void onItemVoid(EntityRemoveEvent event) {
        if (event.getCause() != EntityRemoveEvent.Cause.OUT_OF_WORLD) return;
        if (!(event.getEntity() instanceof Item item) || isPretend(item)) return;
        ItemStack st = item.getItemStack();
        if (st == null || st.getType().isAir() || st.getAmount() <= 0) return;
        storeStacks(groundNear(item.getLocation()), new ItemStack[]{st.clone()});
    }

    // Top of the nearest loaded column that has any blocks; falls back to the bottom of the world.
    private static Location groundNear(Location from) {
        World w = from.getWorld();
        int bx = from.getBlockX(), bz = from.getBlockZ();
        for (int r = 0; r <= VOID_RADIUS; r++) {
            for (int dx = -r; dx <= r; dx++) {
                int step = Math.abs(dx) == r ? 1 : Math.max(1, 2 * r); // only the ring's edge
                for (int dz = -r; dz <= r; dz += step) {
                    int x = bx + dx, z = bz + dz;
                    if (!w.isChunkLoaded(x >> 4, z >> 4)) continue;
                    int top = w.getHighestBlockYAt(x, z);
                    if (top >= w.getMinHeight() && !w.getBlockAt(x, top, z).getType().isAir())
                        return new Location(w, x + 0.5, top + 1, z + 0.5);
                }
            }
        }
        return new Location(w, bx + 0.5, w.getMinHeight(), bz + 0.5);
    }

    // Stores the item (and, if grouped, similarly aged items beside it) in chests near origin.
    // Returns true if the trigger item was fully stored (its entity is removed).
    private boolean storeItems(Item trigger, Location origin, boolean grouped) {
        World w = origin.getWorld();
        if (w == null || !trigger.isValid()) return false;

        List<Item> group = new ArrayList<>();
        group.add(trigger);
        if (grouped) {
            int minAge = trigger.getTicksLived() - GROUP_AGE_WINDOW;
            for (Item other : w.getNearbyEntitiesByType(Item.class, origin, GROUP_RADIUS)) {
                if (other != trigger && other.isValid() && other.getTicksLived() >= minAge) group.add(other);
            }
        }
        ItemStack[] rem = new ItemStack[group.size()];
        for (int i = 0; i < rem.length; i++) {
            ItemStack st = group.get(i).getItemStack();
            rem[i] = (st == null || st.getType().isAir() || st.getAmount() <= 0) ? null : st.clone();
        }

        storeStacks(origin, rem);

        // Remove stored item entities; leave any leftovers on the ground.
        for (int i = 0; i < rem.length; i++) {
            Item it = group.get(i);
            if (rem[i] == null) {
                it.remove();
            } else if (rem[i].getAmount() != it.getItemStack().getAmount()) {
                it.setItemStack(rem[i]);
            }
        }
        return rem[0] == null;
    }

    // Puts stacks into chests near origin. Stored entries become null; the rest hold what is left.
    private void storeStacks(Location origin, ItemStack[] rem) {
        World w = origin.getWorld();
        // 1) Top up despawn chests this plugin already placed near here.
        Set<Location> seen = new HashSet<>();
        int bx = origin.getBlockX(), by = origin.getBlockY(), bz = origin.getBlockZ();
        for (int dx = -REUSE_RADIUS; dx <= REUSE_RADIUS && remaining(rem) > 0; dx++)
            for (int dy = -REUSE_RADIUS; dy <= REUSE_RADIUS && remaining(rem) > 0; dy++)
                for (int dz = -REUSE_RADIUS; dz <= REUSE_RADIUS && remaining(rem) > 0; dz++) {
                    int y = by + dy;
                    if (y < w.getMinHeight() || y >= w.getMaxHeight()) continue;
                    Block b = w.getBlockAt(bx + dx, y, bz + dz);
                    if (b.getType() != Material.CHEST || seen.contains(b.getLocation())) continue;
                    if (!(b.getState() instanceof org.bukkit.block.Chest c)) continue;
                    if (!c.getPersistentDataContainer().has(despawnKey, PersistentDataType.BYTE)) continue;
                    Inventory inv = c.getInventory();
                    InventoryHolder h = inv.getHolder();
                    if (h instanceof DoubleChest dc) {
                        if (dc.getLeftSide() instanceof org.bukkit.block.Chest l) seen.add(l.getLocation());
                        if (dc.getRightSide() instanceof org.bukkit.block.Chest r) seen.add(r.getLocation());
                    }
                    seen.add(b.getLocation());
                    fill(inv, rem);
                }

        // 2) Place new chests (double if needed, several if needed) for whatever is left.
        while (remaining(rem) > 0) {
            boolean needDouble = remaining(rem) > 27;
            Block[] spot = findSpot(origin, needDouble);
            if (spot == null && needDouble) { spot = findSpot(origin, false); needDouble = false; }
            if (spot == null) break; // nowhere valid: the rest despawns normally
            Inventory inv = placeChest(spot, needDouble, null);
            if (inv == null) break;
            for (Block b : spot) markDespawnChest(b);
            inv = ((org.bukkit.block.Chest) spot[0].getState()).getInventory();
            fill(inv, rem);
        }
    }

    private static int remaining(ItemStack[] rem) {
        int n = 0;
        for (ItemStack s : rem) if (s != null) n++;
        return n;
    }

    private static void fill(Inventory inv, ItemStack[] rem) {
        for (int i = 0; i < rem.length; i++) {
            if (rem[i] == null) continue;
            Map<Integer, ItemStack> rest = inv.addItem(rem[i].clone());
            rem[i] = rest.isEmpty() ? null : rest.values().iterator().next();
        }
    }

    private void markDespawnChest(Block b) {
        if (b.getState() instanceof org.bukkit.block.Chest c) {
            c.getPersistentDataContainer().set(despawnKey, PersistentDataType.BYTE, (byte) 1);
            c.update(true, false);
        }
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onDeath(PlayerDeathEvent event) {
        if (event.getKeepInventory() || !isSurvival(event.getEntity().getWorld())) return;
        List<ItemStack> items = new ArrayList<>();
        for (ItemStack it : event.getDrops()) {
            if (it != null && !it.getType().isAir() && it.getAmount() > 0) items.add(it);
        }
        if (items.isEmpty()) return;

        boolean needDouble = items.size() > 27;
        Location death = event.getEntity().getLocation();
        // Died in the void: use the nearest ground so the chest is reachable.
        if (death.getY() < death.getWorld().getMinHeight()) death = groundNear(death);
        Block[] spot = findSpot(death, needDouble);
        if (spot == null && needDouble) {
            // No room for a double chest: use a single chest and let the rest drop normally.
            spot = findSpot(death, false);
            needDouble = false;
        }
        if (spot == null) return; // nowhere valid: vanilla drops

        Component chestName = event.deathMessage();
        if (chestName == null) {
            chestName = Component.text(event.getEntity().getName() + " died");
        }

        Inventory inv = placeChest(spot, needDouble, chestName);
        if (inv == null) return;

        // Read by /deaths.
        event.getEntity().setMetadata("deathchest", new org.bukkit.metadata.FixedMetadataValue(this,
            spot[0].getX() + " " + spot[0].getY() + " " + spot[0].getZ()));

        List<ItemStack> leftover = new ArrayList<>();
        for (ItemStack it : items) {
            Map<Integer, ItemStack> rest = inv.addItem(it.clone());
            leftover.addAll(rest.values());
        }
        event.getDrops().clear();
        event.getDrops().addAll(leftover);
    }

    // Returns {primary} or {primary, partner}. Every returned block is air.
    private Block[] findSpot(Location death, boolean needDouble) {
        World w = death.getWorld();
        int minY = w.getMinHeight();
        int maxY = w.getMaxHeight() - 1;
        int bx = death.getBlockX(), bz = death.getBlockZ();
        int by = Math.max(minY, Math.min(maxY, death.getBlockY()));

        List<int[]> offsets = new ArrayList<>();
        for (int dx = -RADIUS; dx <= RADIUS; dx++)
            for (int dz = -RADIUS; dz <= RADIUS; dz++)
                for (int dy = -DOWN; dy <= UP; dy++)
                    offsets.add(new int[]{dx, dy, dz});
        offsets.sort(Comparator.comparingInt(o -> o[0] * o[0] + o[1] * o[1] + o[2] * o[2]));

        // 1) Nearby, resting on solid ground. 2) Nearby, any air.
        Block[] fallback = null;
        for (int[] o : offsets) {
            int y = by + o[1];
            if (y < minY || y > maxY) continue;
            Block b = w.getBlockAt(bx + o[0], y, bz + o[2]);
            Block[] supported = candidateAt(b, needDouble, true, minY);
            if (supported != null) return supported;
            if (fallback == null) fallback = candidateAt(b, needDouble, false, minY);
        }
        if (fallback != null) return fallback;

        // 3) Nothing nearby: climb straight up from the death spot to the build limit and take the
        //    first spot that fits (like bed respawning on top of an obstruction).
        for (int y = by; y <= maxY; y++) {
            Block[] c = candidateAt(w.getBlockAt(bx, y, bz), needDouble, false, minY);
            if (c != null) return c;
        }
        return null;
    }

    // Returns {b} or {b, partner} if they are air (and, if requireSupport, rest on solid blocks).
    // For a double chest, all 4 orientations are tried.
    private Block[] candidateAt(Block b, boolean needDouble, boolean requireSupport, int minY) {
        if (!b.getType().isAir()) return null;
        if (requireSupport && !onSolid(b, minY)) return null;
        if (!needDouble) return new Block[]{b};
        for (BlockFace f : SIDES) {
            Block p = b.getRelative(f);
            if (!p.getType().isAir()) continue;
            if (requireSupport && !onSolid(p, minY)) continue;
            return new Block[]{b, p};
        }
        return null;
    }

    private static boolean onSolid(Block b, int minY) {
        return b.getY() > minY && b.getRelative(BlockFace.DOWN).getType().isSolid();
    }

    private Inventory placeChest(Block[] spot, boolean isDouble, Component chestName) {
        Block primary = spot[0];
        if (!isDouble) {
            primary.setType(Material.CHEST, false);
            applyChestName(primary, chestName);
            BlockState st = primary.getState();
            return st instanceof org.bukkit.block.Chest c ? c.getBlockInventory() : null;
        }
        Block partner = spot[1];
        BlockFace dir = primary.getFace(partner);
        // Vanilla: a LEFT chest half connects towards facing.getClockWise().
        BlockFace facing = switch (dir) {
            case EAST -> BlockFace.NORTH;
            case SOUTH -> BlockFace.EAST;
            case WEST -> BlockFace.SOUTH;
            default -> BlockFace.WEST; // NORTH
        };
        primary.setType(Material.CHEST, false);
        partner.setType(Material.CHEST, false);
        org.bukkit.block.data.type.Chest left = (org.bukkit.block.data.type.Chest) Material.CHEST.createBlockData();
        left.setFacing(facing);
        left.setType(org.bukkit.block.data.type.Chest.Type.LEFT);
        org.bukkit.block.data.type.Chest right = (org.bukkit.block.data.type.Chest) Material.CHEST.createBlockData();
        right.setFacing(facing);
        right.setType(org.bukkit.block.data.type.Chest.Type.RIGHT);
        primary.setBlockData(left, false);
        partner.setBlockData(right, false);
        applyChestName(primary, chestName);
        applyChestName(partner, chestName);
        BlockState st = primary.getState();
        return st instanceof org.bukkit.block.Chest c ? c.getInventory() : null;
    }

    private static void applyChestName(Block block, Component name) {
        if (name == null) return;
        BlockState st = block.getState();
        if (st instanceof org.bukkit.block.Chest c) {
            c.customName(name);
            c.update(true, false);
        }
    }
}
