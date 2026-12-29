package com.mcserver.wildteleport;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.GameRules;
import org.bukkit.HeightMap;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.WorldBorder;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeInstance;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.BlockState;
import org.bukkit.block.data.type.Chest;
import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.potion.PotionEffect;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ThreadLocalRandom;

public class WildTeleport extends JavaPlugin implements CommandExecutor {
    private static final int CHEST_RADIUS = 6;
    private static final int CHEST_DOWN = 6;
    private static final int CHEST_UP = 16;
    private static final int SPAWN_ATTEMPTS = 24;
    private static final BlockFace[] SIDES = {BlockFace.EAST, BlockFace.SOUTH, BlockFace.WEST, BlockFace.NORTH};

    private static final Set<Material> UNSAFE_GROUND = Set.of(
            Material.WATER, Material.LAVA, Material.MAGMA_BLOCK, Material.CACTUS,
            Material.FIRE, Material.SOUL_FIRE, Material.CAMPFIRE, Material.SOUL_CAMPFIRE,
            Material.POWDER_SNOW, Material.SWEET_BERRY_BUSH, Material.POINTED_DRIPSTONE,
            Material.WITHER_ROSE, Material.ICE, Material.PACKED_ICE, Material.BLUE_ICE,
            Material.FROSTED_ICE, Material.BAMBOO, Material.COBWEB, Material.LILY_PAD,
            Material.SCAFFOLDING, Material.BEDROCK
    );

    private static final Set<Material> UNSAFE_PASSABLE = Set.of(
            Material.WATER, Material.LAVA, Material.FIRE, Material.SOUL_FIRE,
            Material.POWDER_SNOW, Material.SWEET_BERRY_BUSH, Material.WITHER_ROSE,
            Material.COBWEB, Material.CACTUS, Material.POINTED_DRIPSTONE,
            Material.NETHER_PORTAL, Material.END_PORTAL
    );

    private final Set<UUID> inProgress = ConcurrentHashMap.newKeySet();

    private int minRadius;
    private int maxRadius;
    private int maxAttempts;
    private String configuredTargetWorld;
    private boolean spawnResetVitals;
    private boolean wildResetVitals;

    @Override
    public void onEnable() {
        saveDefaultConfig();
        loadSettings();
        var wildCmd = getCommand("wild");
        if (wildCmd != null) {
            wildCmd.setExecutor(this);
        }
        var spawnCmd = getCommand("spawn");
        if (spawnCmd != null) {
            spawnCmd.setExecutor(this);
        }
        // Refresh Brigadier command tree for online players (helpful after PlugManX hot-reloads).
        getServer().getScheduler().runTask(this, () -> {
            for (Player p : Bukkit.getOnlinePlayers()) {
                p.updateCommands();
            }
        });
    }

    private void loadSettings() {
        minRadius = Math.max(0, getConfig().getInt("min-radius", 1000));
        maxRadius = Math.max(minRadius + 1, getConfig().getInt("max-radius", 10000));
        maxAttempts = Math.max(1, getConfig().getInt("max-attempts", 40));
        configuredTargetWorld = getConfig().getString("target-world", "").trim();
        spawnResetVitals = getConfig().getBoolean("spawn-reset-vitals", true);
        wildResetVitals = getConfig().getBoolean("wild-reset-vitals", true);
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        String cmdName = command.getName().toLowerCase();
        boolean isSpawn = cmdName.equals("spawn");
        String selfPerm = isSpawn ? "wild.spawn" : "wild.use";

        Player target;
        if (args.length >= 1) {
            if (!sender.hasPermission("wild.others")) {
                sender.sendMessage(Component.text("You do not have permission to teleport other players.", NamedTextColor.RED));
                return true;
            }
            target = Bukkit.getPlayerExact(args[0]);
            if (target == null) {
                sender.sendMessage(Component.text("Player not found: " + args[0], NamedTextColor.RED));
                return true;
            }
        } else {
            if (!(sender instanceof Player p)) {
                sender.sendMessage(Component.text("Usage: /" + cmdName + " <player>", NamedTextColor.RED));
                return true;
            }
            if (p.isPermissionSet(selfPerm) && !p.hasPermission(selfPerm)) {
                p.sendMessage(Component.text("You do not have permission to use /" + cmdName + ".", NamedTextColor.RED));
                return true;
            }
            target = p;
        }

        World overworld = resolveTargetWorld(target);
        if (overworld == null) {
            sender.sendMessage(Component.text("No overworld found for /" + cmdName + ".", NamedTextColor.RED));
            return true;
        }

        UUID uuid = target.getUniqueId();
        if (!inProgress.add(uuid)) {
            sender.sendMessage(Component.text("A teleport is already in progress...", NamedTextColor.YELLOW));
            return true;
        }

        Location spawn = overworld.getSpawnLocation();
        if (isSpawn) {
            int spawnRadius = getVanillaSpawnRadius(overworld);
            attemptSpawnSearch(target, sender, overworld, spawn.getBlockX(), spawn.getBlockZ(), spawn.getYaw(), spawnRadius, 0);
        } else {
            target.sendMessage(Component.text("Searching for a safe land spot in the wild...", NamedTextColor.GRAY));
            attemptWildSearch(target, sender, overworld, spawn.getBlockX(), spawn.getBlockZ(), 0);
        }
        return true;
    }

    private static int getVanillaSpawnRadius(World world) {
        Integer r = world.getGameRuleValue(GameRules.RESPAWN_RADIUS);
        return r != null ? Math.max(0, r) : 10;
    }

    private World resolveTargetWorld(Player player) {
        if (!configuredTargetWorld.isEmpty()) {
            World w = Bukkit.getWorld(configuredTargetWorld);
            if (w != null) return w;
        }
        if (player.getWorld().getEnvironment() == World.Environment.NORMAL) {
            return player.getWorld();
        }
        for (World w : Bukkit.getWorlds()) {
            if (w.getEnvironment() == World.Environment.NORMAL) return w;
        }
        return null;
    }

    // ---- /spawn search (vanilla fresh-spawn behavior within SPAWN_RADIUS around world spawn) ----

    private void attemptSpawnSearch(Player player, CommandSender initiator, World world,
                                    int spawnX, int spawnZ, float spawnYaw, int spawnRadius, int attempt) {
        if (!player.isOnline() || player.isDead()) {
            inProgress.remove(player.getUniqueId());
            return;
        }

        int x;
        int z;
        boolean isFallback = attempt >= SPAWN_ATTEMPTS || spawnRadius == 0;
        if (isFallback) {
            x = spawnX;
            z = spawnZ;
        } else {
            ThreadLocalRandom rng = ThreadLocalRandom.current();
            x = spawnX + rng.nextInt(-spawnRadius, spawnRadius + 1);
            z = spawnZ + rng.nextInt(-spawnRadius, spawnRadius + 1);
        }

        world.getChunkAtAsync(x >> 4, z >> 4, true).whenComplete((chunk, err) ->
                getServer().getScheduler().runTask(this, () -> {
                    if (!player.isOnline() || player.isDead()) {
                        inProgress.remove(player.getUniqueId());
                        return;
                    }
                    if (err != null || chunk == null) {
                        if (isFallback) {
                            inProgress.remove(player.getUniqueId());
                            Component msg = Component.text("Could not load spawn chunk. Please try /spawn again.", NamedTextColor.RED);
                            player.sendMessage(msg);
                            if (initiator != player) initiator.sendMessage(msg);
                        } else {
                            attemptSpawnSearch(player, initiator, world, spawnX, spawnZ, spawnYaw, spawnRadius, attempt + 1);
                        }
                        return;
                    }

                    Location dest = validateSpawnSpot(world, x, z);
                    if (dest == null) {
                        if (!isFallback) {
                            attemptSpawnSearch(player, initiator, world, spawnX, spawnZ, spawnYaw, spawnRadius, attempt + 1);
                            return;
                        }
                        dest = fallbackVerticalSpawnSpot(world, spawnX, spawnZ);
                    }

                    dest.setYaw(spawnYaw);
                    dest.setPitch(0f);
                    completeSpawnTeleport(player, initiator, dest);
                })
        );
    }

    private Location validateSpawnSpot(World world, int x, int z) {
        Block ground = world.getHighestBlockAt(x, z, HeightMap.MOTION_BLOCKING);
        int gy = ground.getY();
        if (gy < world.getMinHeight() || gy >= world.getMaxHeight() - 2) {
            return null;
        }
        if (ground.isLiquid() || !isSafeGround(ground.getType())) {
            return null;
        }
        Block feet = ground.getRelative(BlockFace.UP);
        Block head = feet.getRelative(BlockFace.UP);
        if (!isSafeAirSpace(feet) || !isSafeAirSpace(head)) {
            return null;
        }
        Location loc = new Location(world, x + 0.5, gy + 1.0, z + 0.5);
        return world.getWorldBorder().isInside(loc) ? loc : null;
    }

    private Location fallbackVerticalSpawnSpot(World world, int spawnX, int spawnZ) {
        int maxY = world.getMaxHeight() - 2;
        Block top = world.getHighestBlockAt(spawnX, spawnZ, HeightMap.MOTION_BLOCKING);
        int startY = Math.max(world.getMinHeight(), Math.min(maxY, top.getY() + 1));
        for (int y = startY; y <= maxY; y++) {
            Block feet = world.getBlockAt(spawnX, y, spawnZ);
            Block head = feet.getRelative(BlockFace.UP);
            if (isSafeAirSpace(feet) && isSafeAirSpace(head)) {
                return new Location(world, spawnX + 0.5, y, spawnZ + 0.5);
            }
        }
        return new Location(world, spawnX + 0.5, Math.min(world.getMaxHeight() - 1, top.getY() + 1.0), spawnZ + 0.5);
    }

    private void completeSpawnTeleport(Player player, CommandSender initiator, Location dest) {
        try {
            player.closeInventory();
            if (player.isInsideVehicle()) {
                player.leaveVehicle();
            }
            Location origin = player.getLocation().clone();
            Component chestName = Component.text(player.getName() + " teleported (/spawn)");
            ChestResult chestResult = storeInventoryInChest(player, origin, chestName);

            player.setFallDistance(0f);
            boolean ok = player.teleport(dest, PlayerTeleportEvent.TeleportCause.PLUGIN);
            if (!ok) {
                Component err = Component.text("Teleport was cancelled.", NamedTextColor.RED);
                player.sendMessage(err);
                if (initiator != player) initiator.sendMessage(err);
                return;
            }

            // Clear personal spawnpoint so dying respawns normally at world spawn.
            player.setRespawnLocation(null, true);

            if (spawnResetVitals) {
                resetFreshSpawnState(player);
            }

            String summary;
            if (chestResult.storedCount == 0) {
                summary = "Respawned at world spawn ("
                        + dest.getBlockX() + ", " + dest.getBlockY() + ", " + dest.getBlockZ() + ").";
            } else if (chestResult.chestLoc != null) {
                summary = "Left " + chestResult.storedCount + " item stack(s) in a chest at ("
                        + chestResult.chestLoc.getBlockX() + ", "
                        + chestResult.chestLoc.getBlockY() + ", "
                        + chestResult.chestLoc.getBlockZ()
                        + ") and respawned at world spawn ("
                        + dest.getBlockX() + ", " + dest.getBlockY() + ", " + dest.getBlockZ() + ").";
            } else {
                summary = "Dropped " + chestResult.storedCount + " item stack(s) (no space for a chest) and respawned at world spawn ("
                        + dest.getBlockX() + ", " + dest.getBlockY() + ", " + dest.getBlockZ() + ").";
            }

            player.sendMessage(Component.text(summary, NamedTextColor.GREEN));
            if (initiator != player) {
                initiator.sendMessage(Component.text(player.getName() + ": " + summary, NamedTextColor.GREEN));
            }
            getLogger().info(player.getName() + " used /spawn: " + summary);
        } finally {
            inProgress.remove(player.getUniqueId());
        }
    }

    private static void resetFreshSpawnState(Player player) {
        AttributeInstance maxHealthAttr = player.getAttribute(Attribute.MAX_HEALTH);
        double maxHealth = maxHealthAttr != null ? maxHealthAttr.getValue() : 20.0;
        player.setHealth(maxHealth);
        player.setFoodLevel(20);
        player.setSaturation(5.0f);
        player.setExhaustion(0.0f);
        player.setFireTicks(0);
        player.setFreezeTicks(0);
        player.setFallDistance(0f);
        player.setRemainingAir(player.getMaximumAir());
        for (PotionEffect effect : new ArrayList<>(player.getActivePotionEffects())) {
            player.removePotionEffect(effect.getType());
        }
    }

    // ---- /wild search (random land location in annulus [minRadius, maxRadius] from spawn) ----

    private void attemptWildSearch(Player player, CommandSender initiator, World world, int spawnX, int spawnZ, int attempt) {
        if (!player.isOnline() || player.isDead()) {
            inProgress.remove(player.getUniqueId());
            return;
        }
        if (attempt >= maxAttempts) {
            inProgress.remove(player.getUniqueId());
            Component msg = Component.text("Could not find a safe land location after " + maxAttempts + " tries. Please try /wild again.", NamedTextColor.RED);
            player.sendMessage(msg);
            if (initiator != player) initiator.sendMessage(msg);
            return;
        }

        int[] coords = pickAnnulusCoords(world, spawnX, spawnZ);
        if (coords == null) {
            attemptWildSearch(player, initiator, world, spawnX, spawnZ, attempt + 1);
            return;
        }

        int x = coords[0];
        int z = coords[1];
        int chunkX = x >> 4;
        int chunkZ = z >> 4;

        world.getChunkAtAsync(chunkX, chunkZ, true).whenComplete((chunk, err) ->
                getServer().getScheduler().runTask(this, () -> {
                    if (!player.isOnline() || player.isDead()) {
                        inProgress.remove(player.getUniqueId());
                        return;
                    }
                    if (err != null || chunk == null) {
                        attemptWildSearch(player, initiator, world, spawnX, spawnZ, attempt + 1);
                        return;
                    }

                    Location dest = findLandInLoadedChunk(world, x, z, spawnX, spawnZ);
                    if (dest == null) {
                        attemptWildSearch(player, initiator, world, spawnX, spawnZ, attempt + 1);
                        return;
                    }

                    completeWildTeleport(player, initiator, dest, spawnX, spawnZ);
                })
        );
    }

    private int[] pickAnnulusCoords(World world, int spawnX, int spawnZ) {
        ThreadLocalRandom rng = ThreadLocalRandom.current();
        WorldBorder border = world.getWorldBorder();
        double minSq = (double) minRadius * minRadius;
        double maxSq = (double) maxRadius * maxRadius;

        for (int tries = 0; tries < 10; tries++) {
            double r = Math.sqrt(rng.nextDouble() * (maxSq - minSq) + minSq);
            double theta = rng.nextDouble() * Math.PI * 2.0;
            int x = spawnX + (int) Math.round(r * Math.cos(theta));
            int z = spawnZ + (int) Math.round(r * Math.sin(theta));
            double dist = Math.hypot(x - spawnX, z - spawnZ);
            if (dist < minRadius || dist > maxRadius) continue;
            if (!border.isInside(new Location(world, x + 0.5, 64.0, z + 0.5))) continue;
            return new int[]{x, z};
        }
        return null;
    }

    // Checks the sampled (x, z) and a few fallback points inside the same already-loaded chunk.
    private Location findLandInLoadedChunk(World world, int x, int z, int spawnX, int spawnZ) {
        int baseX = (x >> 4) << 4;
        int baseZ = (z >> 4) << 4;
        int[][] candidates = {
                {x, z},
                {baseX + 8, baseZ + 8},
                {baseX + 3, baseZ + 3},
                {baseX + 12, baseZ + 12},
                {baseX + 3, baseZ + 12},
                {baseX + 12, baseZ + 3}
        };

        WorldBorder border = world.getWorldBorder();
        for (int[] c : candidates) {
            int cx = c[0];
            int cz = c[1];
            double dist = Math.hypot(cx - spawnX, cz - spawnZ);
            if (dist < minRadius || dist > maxRadius) continue;

            Location candidate = validateSurfaceSpot(world, cx, cz);
            if (candidate != null && border.isInside(candidate)) {
                return candidate;
            }
        }
        return null;
    }

    private Location validateSurfaceSpot(World world, int x, int z) {
        Block ground = world.getHighestBlockAt(x, z, HeightMap.MOTION_BLOCKING_NO_LEAVES);
        int gy = ground.getY();
        if (gy < Math.max(world.getMinHeight(), 48) || gy >= world.getMaxHeight() - 2) {
            return null;
        }

        // Reject ocean and river biomes so players always land on land.
        String biomeKey = world.getBiome(x, gy, z).getKey().getKey();
        if (biomeKey.contains("ocean") || biomeKey.contains("river")) {
            return null;
        }

        if (ground.isLiquid() || !isSafeGround(ground.getType())) {
            return null;
        }

        Block feet = ground.getRelative(BlockFace.UP);
        Block head = feet.getRelative(BlockFace.UP);
        if (!isSafeAirSpace(feet) || !isSafeAirSpace(head)) {
            return null;
        }

        // Reject tiny 1-block rocks sticking out of water by checking in-chunk cardinal neighbors.
        int chunkX = x >> 4;
        int chunkZ = z >> 4;
        int dryNeighbors = 0;
        int checkedNeighbors = 0;
        for (BlockFace face : SIDES) {
            int nx = x + face.getModX();
            int nz = z + face.getModZ();
            if ((nx >> 4) != chunkX || (nz >> 4) != chunkZ) continue;
            checkedNeighbors++;
            Block nb = world.getHighestBlockAt(nx, nz, HeightMap.MOTION_BLOCKING_NO_LEAVES);
            if (!nb.isLiquid() && isSafeGround(nb.getType())) {
                dryNeighbors++;
            }
        }
        if (checkedNeighbors >= 2 && dryNeighbors < 2) {
            return null;
        }

        return new Location(world, x + 0.5, gy + 1.0, z + 0.5);
    }

    private static boolean isSafeGround(Material m) {
        if (!m.isSolid() || UNSAFE_GROUND.contains(m)) return false;
        String name = m.name();
        return !name.endsWith("_LEAVES")
                && !name.contains("FENCE")
                && !name.endsWith("_WALL")
                && !name.endsWith("_PANE")
                && !name.endsWith("_TRAPDOOR")
                && !name.contains("SIGN");
    }

    private static boolean isSafeAirSpace(Block b) {
        if (b.isLiquid()) return false;
        Material m = b.getType();
        if (UNSAFE_PASSABLE.contains(m)) return false;
        return m.isAir() || b.isPassable();
    }

    private void completeWildTeleport(Player player, CommandSender initiator, Location dest, int spawnX, int spawnZ) {
        try {
            player.closeInventory();
            if (player.isInsideVehicle()) {
                player.leaveVehicle();
            }
            Location origin = player.getLocation().clone();
            Component chestName = Component.text(player.getName() + " teleported (/wild)");
            ChestResult chestResult = storeInventoryInChest(player, origin, chestName);

            dest.setYaw(origin.getYaw());
            dest.setPitch(0f);
            player.setFallDistance(0f);
            boolean ok = player.teleport(dest, PlayerTeleportEvent.TeleportCause.PLUGIN);
            if (!ok) {
                Component err = Component.text("Teleport was cancelled.", NamedTextColor.RED);
                player.sendMessage(err);
                if (initiator != player) initiator.sendMessage(err);
                return;
            }

            // Set forced respawn point to the wild landing spot.
            player.setRespawnLocation(dest, true);

            if (wildResetVitals) {
                resetFreshSpawnState(player);
            }

            int dist = (int) Math.round(Math.hypot(dest.getBlockX() - spawnX, dest.getBlockZ() - spawnZ));
            String chestSummary;
            if (chestResult.storedCount == 0) {
                chestSummary = "Teleported to the wild at ("
                        + dest.getBlockX() + ", " + dest.getBlockY() + ", " + dest.getBlockZ()
                        + ") (" + dist + " blocks from spawn).";
            } else if (chestResult.chestLoc != null) {
                chestSummary = "Left " + chestResult.storedCount + " item stack(s) in a chest at ("
                        + chestResult.chestLoc.getBlockX() + ", "
                        + chestResult.chestLoc.getBlockY() + ", "
                        + chestResult.chestLoc.getBlockZ()
                        + ") and teleported to ("
                        + dest.getBlockX() + ", " + dest.getBlockY() + ", " + dest.getBlockZ()
                        + ") (" + dist + " blocks from spawn).";
            } else {
                chestSummary = "Dropped " + chestResult.storedCount + " item stack(s) (no space for a chest) and teleported to ("
                        + dest.getBlockX() + ", " + dest.getBlockY() + ", " + dest.getBlockZ()
                        + ") (" + dist + " blocks from spawn).";
            }

            player.sendMessage(Component.text(chestSummary, NamedTextColor.GREEN));
            if (initiator != player) {
                initiator.sendMessage(Component.text(player.getName() + ": " + chestSummary, NamedTextColor.GREEN));
            }
            getLogger().info(player.getName() + " used /wild: " + chestSummary);
        } finally {
            inProgress.remove(player.getUniqueId());
        }
    }

    // ---- Shared chest storage ----

    private record ChestResult(int storedCount, Location chestLoc) {}

    private ChestResult storeInventoryInChest(Player player, Location origin, Component chestName) {
        PlayerInventory inv = player.getInventory();
        List<ItemStack> items = new ArrayList<>();
        for (ItemStack it : inv.getContents()) {
            if (it != null && !it.getType().isAir() && it.getAmount() > 0) {
                items.add(it.clone());
            }
        }
        ItemStack cursor = player.getItemOnCursor();
        if (cursor != null && !cursor.getType().isAir() && cursor.getAmount() > 0) {
            items.add(cursor.clone());
        }

        if (items.isEmpty()) {
            return new ChestResult(0, null);
        }

        // Clear the player's inventory (main, hotbar, armor, offhand, cursor).
        inv.clear();
        inv.setArmorContents(new ItemStack[4]);
        inv.setItemInOffHand(null);
        player.setItemOnCursor(null);

        boolean needDouble = items.size() > 27;
        Block[] spot = findChestSpot(origin, needDouble);
        if (spot == null && needDouble) {
            spot = findChestSpot(origin, false);
            needDouble = false;
        }

        if (spot == null) {
            World w = origin.getWorld();
            for (ItemStack it : items) {
                w.dropItemNaturally(origin, it);
            }
            return new ChestResult(items.size(), null);
        }

        Inventory chestInv = placeChest(spot, needDouble, chestName);
        if (chestInv == null) {
            World w = origin.getWorld();
            for (ItemStack it : items) {
                w.dropItemNaturally(origin, it);
            }
            return new ChestResult(items.size(), null);
        }

        World w = origin.getWorld();
        for (ItemStack it : items) {
            Map<Integer, ItemStack> leftover = chestInv.addItem(it);
            for (ItemStack rem : leftover.values()) {
                w.dropItemNaturally(origin, rem);
            }
        }

        return new ChestResult(items.size(), spot[0].getLocation());
    }

    private Block[] findChestSpot(Location origin, boolean needDouble) {
        World w = origin.getWorld();
        int minY = w.getMinHeight();
        int maxY = w.getMaxHeight() - 1;
        int bx = origin.getBlockX();
        int bz = origin.getBlockZ();
        int by = Math.max(minY, Math.min(maxY, origin.getBlockY()));

        List<int[]> offsets = new ArrayList<>();
        for (int dx = -CHEST_RADIUS; dx <= CHEST_RADIUS; dx++) {
            for (int dz = -CHEST_RADIUS; dz <= CHEST_RADIUS; dz++) {
                for (int dy = -CHEST_DOWN; dy <= CHEST_UP; dy++) {
                    offsets.add(new int[]{dx, dy, dz});
                }
            }
        }
        offsets.sort(Comparator.comparingInt(o -> o[0] * o[0] + o[1] * o[1] + o[2] * o[2]));

        // 1) Air on solid ground. 2) Any air. 3) Dry replaceable block (e.g. tall grass / snow) on solid ground.
        Block[] airFallback = null;
        Block[] replaceableFallback = null;
        for (int[] o : offsets) {
            int y = by + o[1];
            if (y < minY || y > maxY) continue;
            Block b = w.getBlockAt(bx + o[0], y, bz + o[2]);
            Block[] supported = candidateAt(b, needDouble, true, false, minY);
            if (supported != null) return supported;
            if (airFallback == null) {
                airFallback = candidateAt(b, needDouble, false, false, minY);
            }
            if (replaceableFallback == null) {
                replaceableFallback = candidateAt(b, needDouble, true, true, minY);
            }
        }
        if (airFallback != null) return airFallback;
        if (replaceableFallback != null) return replaceableFallback;

        // 4) Climb straight up from origin to build limit.
        for (int y = by; y <= maxY; y++) {
            Block[] c = candidateAt(w.getBlockAt(bx, y, bz), needDouble, false, false, minY);
            if (c != null) return c;
        }
        return null;
    }

    private Block[] candidateAt(Block b, boolean needDouble, boolean requireSupport, boolean allowReplaceable, int minY) {
        if (!canPlaceChestIn(b, allowReplaceable)) return null;
        if (requireSupport && !onSolid(b, minY)) return null;
        if (!needDouble) return new Block[]{b};
        for (BlockFace f : SIDES) {
            Block p = b.getRelative(f);
            if (!canPlaceChestIn(p, allowReplaceable)) continue;
            if (requireSupport && !onSolid(p, minY)) continue;
            return new Block[]{b, p};
        }
        return null;
    }

    private static boolean canPlaceChestIn(Block b, boolean allowReplaceable) {
        if (b.getType().isAir()) return true;
        return allowReplaceable && b.isReplaceable() && !b.isLiquid();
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
        Chest left = (Chest) Material.CHEST.createBlockData();
        left.setFacing(facing);
        left.setType(Chest.Type.LEFT);
        Chest right = (Chest) Material.CHEST.createBlockData();
        right.setFacing(facing);
        right.setType(Chest.Type.RIGHT);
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
