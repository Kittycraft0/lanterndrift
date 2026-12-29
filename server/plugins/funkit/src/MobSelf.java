import com.github.retrooper.packetevents.PacketEvents;
import com.github.retrooper.packetevents.event.PacketListenerAbstract;
import com.github.retrooper.packetevents.event.PacketSendEvent;
import com.github.retrooper.packetevents.protocol.attribute.Attributes;
import com.github.retrooper.packetevents.protocol.entity.data.EntityData;
import com.github.retrooper.packetevents.protocol.entity.data.EntityDataTypes;
import com.github.retrooper.packetevents.protocol.packettype.PacketType;
import com.github.retrooper.packetevents.wrapper.play.server.WrapperPlayServerEntityMetadata;
import com.github.retrooper.packetevents.wrapper.play.server.WrapperPlayServerTeams;
import com.github.retrooper.packetevents.wrapper.play.server.WrapperPlayServerUpdateAttributes;
import de.empireblocks.advancedmorph.AdvancedMorph;
import de.empireblocks.advancedmorph.morph.ActiveMorph;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;

/** Adds to AdvancedMorph: size to match the mob, and optionally seeing yourself as the mob. */
final class MobSelf {
    private static final Set<EntityType> NO_MIRROR = Set.of(EntityType.ENDER_DRAGON, EntityType.WITHER);
    private static final String TEAM = "funkit_self";

    private static final class State {
        EntityType type;
        int playerEntity;
        LivingEntity mirror;
    }

    private final FunKit plugin;
    private final AdvancedMorph morphs = (AdvancedMorph) Bukkit.getPluginManager().getPlugin("AdvancedMorph");
    private final Map<UUID, State> states = new ConcurrentHashMap<>();
    private final Map<Integer, UUID> resized = new ConcurrentHashMap<>();  // player entity id -> player
    private final Set<UUID> hiddenFromSelf = ConcurrentHashMap.newKeySet();

    MobSelf(FunKit plugin) {
        this.plugin = plugin;
        PacketEvents.getAPI().getEventManager().registerListener(new PacketListenerAbstract() {
            @Override
            public void onPacketSend(PacketSendEvent event) {
                if (event.getPacketType() == PacketType.Play.Server.UPDATE_ATTRIBUTES && !resized.isEmpty()) {
                    // Others already draw the mob at its real size; the player's scale would shrink it twice.
                    WrapperPlayServerUpdateAttributes w = new WrapperPlayServerUpdateAttributes(event);
                    UUID owner = resized.get(w.getEntityId());
                    if (owner == null || owner.equals(event.getUser().getUUID())) return;
                    w.getProperties().stream().filter(p -> p.getAttribute() == Attributes.SCALE).forEach(p -> {
                        p.setValue(1);
                        p.setModifiers(new ArrayList<>());
                    });
                    event.markForReEncode(true);
                } else if (event.getPacketType() == PacketType.Play.Server.ENTITY_METADATA && !hiddenFromSelf.isEmpty()) {
                    UUID me = event.getUser().getUUID();
                    if (me == null || !hiddenFromSelf.contains(me)) return;
                    WrapperPlayServerEntityMetadata w = new WrapperPlayServerEntityMetadata(event);
                    if (w.getEntityId() != event.getUser().getEntityId()) return;
                    for (EntityData<?> d : w.getEntityMetadata()) {
                        if (d.getIndex() == 0) setFlags(d);
                    }
                    event.markForReEncode(true);
                }
            }
        });
    }

    @SuppressWarnings("unchecked")
    private static void setFlags(EntityData<?> d) {
        ((EntityData<Byte>) d).setValue((byte) ((Byte) d.getValue() | 0x20)); // invisible, to themselves only
    }

    void tick() {
        for (Player p : Bukkit.getOnlinePlayers()) {
            ActiveMorph active = morphs.morphs().get(p.getUniqueId());
            if (active != null && p.hasMetadata("vanished")) {
                unmorph(p);
                continue;
            }
            State s = states.get(p.getUniqueId());
            if (active == null) {
                if (s != null) end(p, s);
                continue;
            }
            if (s == null || s.type != active.type() || s.playerEntity != p.getEntityId()) {
                if (s != null) end(p, s);
                s = new State();
                s.type = active.type();
                s.playerEntity = p.getEntityId();
                states.put(p.getUniqueId(), s);
                resized.put(p.getEntityId(), p.getUniqueId());
                plugin.resize(p, heightOf(p, s.type));
            }
            boolean want = plugin.seesSelf(p, false) && !NO_MIRROR.contains(s.type);
            if (s.mirror != null && (!want || !s.mirror.isValid() || s.mirror.getWorld() != p.getWorld())) unmirror(p, s);
            if (want && s.mirror == null) mirror(p, s);
            if (s.mirror != null) {
                Location at = p.getLocation();
                s.mirror.teleport(at);
                s.mirror.setBodyYaw(p.getBodyYaw());
            }
        }
        states.keySet().removeIf(id -> {
            if (Bukkit.getPlayer(id) != null) return false;
            State s = states.get(id);
            if (s.mirror != null) s.mirror.remove();
            resized.remove(s.playerEntity);
            hiddenFromSelf.remove(id);
            return true;
        });
    }

    private static double heightOf(Player p, EntityType type) {
        Entity sample = p.getWorld().createEntity(p.getLocation(), type.getEntityClass()); // never added to the world
        return sample.getHeight();
    }

    private void mirror(Player p, State s) {
        s.mirror = (LivingEntity) p.getWorld().spawn(p.getLocation(), s.type.getEntityClass(), e -> {
            e.setVisibleByDefault(false);
            e.setPersistent(false);
            e.setInvulnerable(true);
            e.setSilent(true);
            e.setGravity(false);
            LivingEntity l = (LivingEntity) e;
            l.setAI(false);
            l.setCollidable(false);
            l.setCanPickupItems(false);
            if (l instanceof Mob m) m.setAware(false);
        });
        // Without this the game would push the player out of their own copy.
        PacketEvents.getAPI().getPlayerManager().sendPacket(p, new WrapperPlayServerTeams(TEAM,
            WrapperPlayServerTeams.TeamMode.CREATE,
            new WrapperPlayServerTeams.ScoreBoardTeamInfo(Component.empty(), Component.empty(), Component.empty(),
                WrapperPlayServerTeams.NameTagVisibility.ALWAYS, WrapperPlayServerTeams.CollisionRule.NEVER,
                NamedTextColor.WHITE, WrapperPlayServerTeams.OptionData.NONE),
            List.of(p.getName(), s.mirror.getUniqueId().toString())));
        p.showEntity(plugin, s.mirror);
        hiddenFromSelf.add(p.getUniqueId());
        sendFlags(p);
    }

    private void unmirror(Player p, State s) {
        s.mirror.remove();
        s.mirror = null;
        hiddenFromSelf.remove(p.getUniqueId());
        PacketEvents.getAPI().getPlayerManager().sendPacket(p, new WrapperPlayServerTeams(TEAM,
            WrapperPlayServerTeams.TeamMode.REMOVE, (WrapperPlayServerTeams.ScoreBoardTeamInfo) null, List.<String>of()));
        sendFlags(p);
    }

    /** Sends the player their own state again, so the invisible flag above is applied or dropped. */
    private void sendFlags(Player p) {
        int f = 0;
        if (p.getFireTicks() > 0) f |= 0x01;
        if (p.isSneaking()) f |= 0x02;
        if (p.isSprinting()) f |= 0x08;
        if (p.isSwimming()) f |= 0x10;
        if (p.isInvisible()) f |= 0x20;
        if (p.isGlowing()) f |= 0x40;
        if (p.isGliding()) f |= 0x80;
        PacketEvents.getAPI().getPlayerManager().sendPacket(p, new WrapperPlayServerEntityMetadata(p.getEntityId(),
            List.<EntityData<?>>of(new EntityData<>(0, EntityDataTypes.BYTE, (byte) f))));
    }

    private void end(Player p, State s) {
        if (s.mirror != null) unmirror(p, s);
        plugin.resize(p, 0);
        states.remove(p.getUniqueId());
        resized.remove(s.playerEntity);
    }

    void unmorph(Player p) {
        if (morphs.morphs().isMorphed(p.getUniqueId())) morphs.morphs().unmorph(p);
        State s = states.get(p.getUniqueId());
        if (s != null) end(p, s);
    }

    void resizeAgain(Player p) {
        State s = states.get(p.getUniqueId());
        if (s != null) plugin.resize(p, heightOf(p, s.type));
    }

    void clear() {
        for (Map.Entry<UUID, State> e : Map.copyOf(states).entrySet()) {
            Player p = Bukkit.getPlayer(e.getKey());
            if (p != null) end(p, e.getValue());
        }
    }
}
