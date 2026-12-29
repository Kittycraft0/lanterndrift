package com.mcserver.offlineprefix;

import com.google.inject.Inject;
import com.velocitypowered.api.event.EventTask;
import com.velocitypowered.api.event.PostOrder;
import com.velocitypowered.api.event.Subscribe;
import com.velocitypowered.api.event.connection.PreLoginEvent;
import com.velocitypowered.api.event.connection.PreLoginEvent.PreLoginComponentResult;
import com.velocitypowered.api.event.player.GameProfileRequestEvent;
import com.velocitypowered.api.event.player.ServerPostConnectEvent;
import com.velocitypowered.api.event.proxy.ProxyPingEvent;
import com.velocitypowered.api.proxy.InboundConnection;
import com.velocitypowered.api.proxy.server.ServerPing;
import java.net.InetSocketAddress;
import java.security.MessageDigest;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;
import com.velocitypowered.api.plugin.Dependency;
import com.velocitypowered.api.plugin.Plugin;
import com.velocitypowered.api.util.GameProfile;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.slf4j.Logger;

@Plugin(
    id = "offlineprefix",
    name = "OfflinePrefix",
    version = "1.5",
    authors = {"mcserver"},
    dependencies = {
        @Dependency(id = "skinsrestorer", optional = true),
        @Dependency(id = "floodgate", optional = true)
    }
)
public class OfflinePrefix {
    /** Put in front of Roblox players' names. Minecraft and Roblox names cannot contain it. */
    private static final String ROBLOX = "+";
    // What the game server accepts by itself. It is checked here because the game server's own check
    // also refuses ROBLOX, so that one is switched off (perform-username-validation).
    private static final Pattern ALLOWED_NAME = Pattern.compile("[A-Za-z0-9_.]{1,16}");
    private static final Pattern ROBLOX_NAME = Pattern.compile("[A-Za-z0-9_]{1,15}");
    private static final java.nio.file.Path ROBLOX_HOST = java.nio.file.Path.of("plugins", "offlineprefix", "roblox-host.txt");

    private final AccountCheck accounts = new AccountCheck();
    private final Logger logger;

    @Inject
    public OfflinePrefix(Logger logger) {
        this.logger = logger;
    }

    /**
     * True for the Roblox bridge. It proves itself by connecting to a long secret host name, which is
     * kept in roblox-host.txt. The address cannot be used: playit's players come from this machine too.
     */
    private static boolean fromBridge(InboundConnection connection) {
        String host = connection.getVirtualHost().map(InetSocketAddress::getHostString).orElse("");
        try {
            String secret = java.nio.file.Files.readString(ROBLOX_HOST).trim();
            return secret.length() >= 32 && MessageDigest.isEqual(
                secret.toLowerCase(Locale.ROOT).getBytes(StandardCharsets.UTF_8),
                host.toLowerCase(Locale.ROOT).getBytes(StandardCharsets.UTF_8));
        } catch (java.io.IOException | RuntimeException e) {
            return false; // no file: nobody is the bridge
        }
    }

    // LATE: Floodgate has already marked Bedrock players as offline by then.
    @Subscribe(order = PostOrder.LATE)
    public EventTask onPreLogin(PreLoginEvent event) {
        PreLoginComponentResult r = event.getResult();
        if (!r.isAllowed() || r.isForceOfflineMode()) {
            return null;
        }
        boolean bridge = fromBridge(event.getConnection());
        if (!(bridge ? ROBLOX_NAME : ALLOWED_NAME).matcher(event.getUsername()).matches()) {
            event.setResult(PreLoginComponentResult.denied(Component.text("Names can only have letters, numbers and _")));
            return null;
        }
        if (bridge) {
            event.setResult(PreLoginComponentResult.forceOfflineMode());
            return null;
        }
        return EventTask.async(() -> {
            String name = event.getUsername();
            String ip = event.getConnection().getRemoteAddress().getAddress().getHostAddress();
            boolean verify = accounts.shouldVerify(name, ip);
            logger.info("{}: {}", name, verify ? "checking with Mojang" : "joining as an offline player");
            event.setResult(verify ? PreLoginComponentResult.forceOnlineMode()
                                   : PreLoginComponentResult.forceOfflineMode());
        });
    }

    @Subscribe
    public void onJoined(ServerPostConnectEvent event) {
        if (event.getPreviousServer() == null && !event.getPlayer().isOnlineMode()
                && event.getPlayer().getUsername().startsWith(".")) {
            accounts.finished(event.getPlayer().getUsername().substring(1)); // without the dot
        }
    }

    // Minecraft clients reject a whole server-list response if any sample name is not a valid
    // Java username ("Can't connect to server"). Dot-prefixed offline names are not, so the dot is
    // removed for display; any name that is still invalid is left out.
    private static final Pattern VALID_NAME = Pattern.compile("[A-Za-z0-9_]{1,16}");

    @Subscribe
    public void onPing(ProxyPingEvent event) {
        ServerPing ping = event.getPing();
        ServerPing.Builder b = ping.asBuilder();
        List<ServerPing.SamplePlayer> sample = b.getSamplePlayers();
        boolean changed = false;
        List<ServerPing.SamplePlayer> shown = new java.util.ArrayList<>();
        List<String> vanished = vanished();
        if (!vanished.isEmpty()) {
            b.onlinePlayers(Math.max(0, b.getOnlinePlayers() - vanished.size()));
            changed = true;
        }
        for (ServerPing.SamplePlayer p : sample) {
            String n = p.getName();
            if (vanished.contains(n)) continue;
            if (n != null && (n.startsWith(".") || n.startsWith(ROBLOX))) {
                n = n.substring(1); // show these players without the mark
                changed = true;
            }
            if (n != null && VALID_NAME.matcher(n).matches()) {
                shown.add(n.equals(p.getName()) ? p : new ServerPing.SamplePlayer(n, p.getId()));
            } else {
                changed = true; // still not a valid name: leave it out
            }
        }
        if (changed) {
            event.setPing(b.clearSamplePlayers().samplePlayers(shown).build());
        }
    }

    /** Names of vanished admins, kept up to date by the ServerTools plugin on the game server. */
    private static List<String> vanished() {
        try {
            return java.nio.file.Files.readAllLines(java.nio.file.Path.of("plugins", "offlineprefix", "vanished.txt"))
                .stream().filter(s -> !s.isBlank()).toList();
        } catch (java.io.IOException | RuntimeException e) {
            return List.of(); // nobody has vanished yet
        }
    }

    @Subscribe(order = PostOrder.LAST)
    public EventTask onGameProfile(GameProfileRequestEvent event) {
        return EventTask.async(() -> applyName(event));
    }

    private void applyName(GameProfileRequestEvent event) {
        if (event.isOnlineMode()) {
            accounts.finished(event.getUsername());
            return; // verified Mojang accounts keep their real name
        }
        String current = event.getGameProfile().getName();
        if (current != null && (current.startsWith("*") || current.startsWith("."))) {
            return; // Bedrock (Floodgate "*") or already-prefixed players
        }
        GameProfile original = event.getGameProfile();
        String base = original.getName();
        String mark = fromBridge(event.getConnection()) ? ROBLOX : ".";
        String name = mark + (base.length() > 15 ? base.substring(0, 15) : base);
        UUID uuid = UUID.nameUUIDFromBytes(("OfflinePlayer:" + name).getBytes(StandardCharsets.UTF_8));
        List<GameProfile.Property> properties = new java.util.ArrayList<>(original.getProperties());
        try {
            SavedSkin.of(uuid).ifPresent(skin -> {
                properties.removeIf(p -> p.getName().equals("textures"));
                properties.add(new GameProfile.Property("textures", skin.getValue(), skin.getSignature()));
            });
        } catch (RuntimeException | LinkageError e) {
            logger.warn("Could not load the saved skin of {}", name, e);
        }
        event.setGameProfile(new GameProfile(uuid, name, properties));
    }
}
