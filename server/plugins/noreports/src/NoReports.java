import com.github.retrooper.packetevents.PacketEvents;
import com.github.retrooper.packetevents.event.PacketListenerAbstract;
import com.github.retrooper.packetevents.event.PacketListenerPriority;
import com.github.retrooper.packetevents.event.PacketReceiveEvent;
import com.github.retrooper.packetevents.protocol.packettype.PacketType;
import org.bukkit.plugin.java.JavaPlugin;

/**
 * Throws away the Mojang-issued chat signing key each player sends on join. Without it the server
 * treats all chat as unsigned, and the game cannot report an unsigned message.
 * NoChatReports removes signatures on the way out; this stops them on the way in.
 */
public class NoReports extends JavaPlugin {
    @Override
    public void onEnable() {
        PacketEvents.getAPI().getEventManager().registerListener(new PacketListenerAbstract(PacketListenerPriority.LOWEST) {
            @Override
            public void onPacketReceive(PacketReceiveEvent event) {
                if (event.getPacketType() == PacketType.Play.Client.CHAT_SESSION_UPDATE) {
                    event.setCancelled(true);
                    getLogger().info("Blocked chat signing key from " + event.getUser().getName());
                }
            }
        });
    }
}
