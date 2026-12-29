package com.mcserver.moveguard;

import com.github.retrooper.packetevents.PacketEvents;
import com.github.retrooper.packetevents.event.PacketListenerAbstract;
import com.github.retrooper.packetevents.event.PacketListenerPriority;
import com.github.retrooper.packetevents.event.PacketReceiveEvent;
import com.github.retrooper.packetevents.event.PacketSendEvent;
import com.github.retrooper.packetevents.protocol.packettype.PacketType;
import com.github.retrooper.packetevents.protocol.player.User;
import com.github.retrooper.packetevents.wrapper.play.client.WrapperPlayClientClientTickEnd;
import com.github.retrooper.packetevents.wrapper.play.client.WrapperPlayClientTeleportConfirm;
import com.github.retrooper.packetevents.wrapper.play.client.WrapperPlayClientPlayerFlying;
import com.github.retrooper.packetevents.wrapper.play.server.WrapperPlayServerPlayerPositionAndLook;
import net.kyori.adventure.text.Component;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerKickEvent;
import io.papermc.paper.event.player.PlayerFailMoveEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.plugin.java.JavaPlugin;
import java.util.Collections;
import java.util.Map;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.concurrent.ConcurrentHashMap;

// Mirrors ServerGamePacketListenerImpl.receivedPositionThisTick: set when a position packet is
// accepted, cleared by ServerboundClientTickEndPacket. If a client sends a second position packet
// without a tick-end in between (vanilla would kick), we inject a tick-end on its behalf.
// For players whose name starts with "." (offline/bot players) it also logs teleports and packet
// counts per second, to debug movement problems.
public class MoveGuard extends JavaPlugin implements Listener {
    private final Set<User> positionThisTick =
            Collections.synchronizedSet(Collections.newSetFromMap(new WeakHashMap<>()));
    // name -> {position, rotation, tickEnd, injectedTickEnd, teleportConfirm}
    private final Map<String, int[]> stats = new ConcurrentHashMap<>();
    private final Map<String, String> lastDetail = new ConcurrentHashMap<>();

    /** Offline players and bots are called .Name, Roblox players +Name. */
    private static boolean marked(String name) {
        return name.startsWith(".") || name.startsWith("+");
    }

    private static boolean tracked(User user) {
        String n = user.getName();
        return n != null && marked(n);
    }

    private int[] statsFor(User user) {
        return stats.computeIfAbsent(user.getName(), k -> new int[10]);
    }

    @Override
    public void onEnable() {
        PacketEvents.getAPI().getEventManager().registerListener(new PacketListenerAbstract(PacketListenerPriority.LOW) {
            @Override
            public void onPacketReceive(PacketReceiveEvent event) {
                User user = event.getUser();
                if (user == null) return;
                var type = event.getPacketType();
                boolean track = tracked(user);
                if (type == PacketType.Play.Client.CLIENT_TICK_END) {
                    positionThisTick.remove(user);
                    if (track) statsFor(user)[2]++;
                } else if (type == PacketType.Play.Client.PLAYER_POSITION
                        || type == PacketType.Play.Client.PLAYER_POSITION_AND_ROTATION) {
                    if (track) {
                        statsFor(user)[0]++;
                        WrapperPlayClientPlayerFlying f = new WrapperPlayClientPlayerFlying(event);
                        lastDetail.put(user.getName() + ":in", String.format("%.2f,%.2f,%.2f ground=%b",
                                f.getLocation().getX(), f.getLocation().getY(), f.getLocation().getZ(), f.isOnGround()));
                    }
                    if (!positionThisTick.add(user)) {
                        // No tick-end since the last accepted position: send one on the client's behalf.
                        user.receivePacketSilently(new WrapperPlayClientClientTickEnd());
                        if (track) statsFor(user)[3]++;
                    }
                } else if (type == PacketType.Play.Client.PLAYER_ROTATION) {
                    if (track) statsFor(user)[1]++;
                } else if (type == PacketType.Play.Client.TELEPORT_CONFIRM) {
                    if (track) statsFor(user)[4]++;
                }
            }

            @Override
            public void onPacketSend(PacketSendEvent event) {
                User user = event.getUser();
                if (user == null || !tracked(user)) return;
                if (event.getPacketType() == PacketType.Play.Server.PLAYER_POSITION_AND_LOOK) {
                    WrapperPlayServerPlayerPositionAndLook w = new WrapperPlayServerPlayerPositionAndLook(event);
                    lastDetail.put(user.getName() + ":out", String.format("id=%d to(%.2f,%.2f,%.2f)",
                            w.getTeleportId(), w.getX(), w.getY(), w.getZ()));
                    statsFor(user)[8]++;
                }
            }
        });
        getServer().getPluginManager().registerEvents(this, this);
        getServer().getScheduler().runTaskTimerAsynchronously(this, () -> {
            for (Map.Entry<String, int[]> e : stats.entrySet()) {
                int[] s = e.getValue();
                if (s[8] > 0 || s[9] > 0) {
                    getLogger().info(e.getKey() + " last 1s: position=" + s[0] + " rotation=" + s[1]
                            + " tickEnd=" + s[2] + " injectedTickEnd=" + s[3] + " teleportConfirm=" + s[4]
                            + " moveEvents=" + s[5] + " cancelledMoveEvents=" + s[6] + " teleportEvents=" + s[7]
                            + " teleportPackets=" + s[8] + " failedMoves=" + s[9] + " lastFail=" + lastDetail.getOrDefault(e.getKey() + ":fail", "-") + " lastOut=" + lastDetail.getOrDefault(e.getKey() + ":out", "-") + " lastIn=" + lastDetail.getOrDefault(e.getKey() + ":in", "-") + " lastMove=" + lastDetail.getOrDefault(e.getKey() + ":move", "-")
                            + " lastTeleport=" + lastDetail.getOrDefault(e.getKey() + ":tp", "-"));
                    java.util.Arrays.fill(s, 0);
                }
            }
        }, 20L, 20L);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = false)
    public void onMove(PlayerMoveEvent event) {
        String n = event.getPlayer().getName();
        if (!marked(n)) return;
        int[] s = stats.computeIfAbsent(n, k -> new int[10]);
        s[5]++;
        if (event.isCancelled()) s[6]++;
        lastDetail.put(n + ":move", String.format("%s from(%.2f,%.2f,%.2f) to(%.2f,%.2f,%.2f)",
                event.isCancelled() ? "CANCELLED" : "ok",
                event.getFrom().getX(), event.getFrom().getY(), event.getFrom().getZ(),
                event.getTo().getX(), event.getTo().getY(), event.getTo().getZ()));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = false)
    public void onTeleport(PlayerTeleportEvent event) {
        String n = event.getPlayer().getName();
        if (!marked(n)) return;
        int[] s = stats.computeIfAbsent(n, k -> new int[10]);
        s[7]++;
        lastDetail.put(n + ":tp", event.getCause() + (event.isCancelled() ? " CANCELLED" : ""));
    }

    // Paper rejects moves (and teleports the player back) for these reasons. For offline/bot
    // players (name starts with ".") allow them instead, except moving into unloaded chunks.
    @EventHandler(priority = EventPriority.HIGHEST)
    public void onFailMove(PlayerFailMoveEvent event) {
        String n = event.getPlayer().getName();
        if (!marked(n)) return;
        int[] s = stats.computeIfAbsent(n, k -> new int[10]);
        s[9]++;
        lastDetail.put(n + ":fail", event.getFailReason().name());
        if (event.getFailReason() != PlayerFailMoveEvent.FailReason.MOVED_INTO_UNLOADED_CHUNK) {
            event.setAllowed(true);
            event.setLogWarning(false);
        }
    }

    @EventHandler
    public void onKick(PlayerKickEvent event) {
        if (event.getCause() == PlayerKickEvent.Cause.INVALID_PLAYER_MOVEMENT) {
            event.reason(Component.text(
                    "Invalid movement packets. Send ClientTickEnd between position packets, "
                    + "confirm the spawn teleport before moving, and never send NaN or infinite coordinates."));
        }
    }
}
