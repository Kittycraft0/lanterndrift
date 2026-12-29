import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.luckperms.api.LuckPerms;
import net.luckperms.api.LuckPermsProvider;
import net.luckperms.api.model.user.User;
import net.luckperms.api.node.Node;
import net.luckperms.api.node.NodeType;
import net.luckperms.api.node.types.InheritanceNode;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/** The four ranks, kept in LuckPerms. Checked by rank, because operators and admins hold every permission. */
final class Ranks {
    /** Lowest first; the position is the level. */
    static final List<String> NAMES = List.of("default", "elevated", "operator", "admin", "owner");

    private Ranks() {}

    static int level(CommandSender who) {
        if (!(who instanceof Player p)) return NAMES.size() - 1; // console
        User u = LuckPermsProvider.get().getUserManager().getUser(p.getUniqueId());
        return u == null ? 0 : level(u);
    }

    static boolean atLeast(CommandSender who, String rank) {
        return level(who) >= NAMES.indexOf(rank);
    }

    static int level(User u) {
        int best = 0;
        for (InheritanceNode n : u.getNodes(NodeType.INHERITANCE)) {
            if (!n.hasExpired()) best = Math.max(best, NAMES.indexOf(n.getGroupName()));
        }
        return best;
    }

    static CompletableFuture<Integer> load(UUID id) {
        return LuckPermsProvider.get().getUserManager().loadUser(id).thenApply(Ranks::level);
    }

    static CompletableFuture<Void> set(UUID id, String rank) {
        return LuckPermsProvider.get().getUserManager().modifyUser(id, u -> {
            u.data().clear(NodeType.INHERITANCE.predicate(n -> NAMES.contains(n.getGroupName())));
            u.data().add(InheritanceNode.builder("default").build());
            if (!rank.equals("default")) u.data().add(InheritanceNode.builder(rank).build());
        });
    }

    /** Run at startup. Making and deleting whole worlds is for owners, even though the ranks below hold "*". */
    static void setUpGroups() {
        LuckPerms lp = LuckPermsProvider.get();
        if (lp.getGroupManager().getGroup("default") != null) { // everyone can see who is online, as in vanilla
            lp.getGroupManager().modifyGroup("default", group -> group.data().add(Node.builder("minecraft.command.list").value(true).build()));
        }
        for (String g : List.of("operator", "admin", "owner")) { // "*" would make Discord skip their joins; /vanish is for that
            if (lp.getGroupManager().getGroup(g) == null) continue;
            lp.getGroupManager().modifyGroup(g, group -> {
                group.data().add(Node.builder("discordsrv.silentjoin").value(false).build());
                group.data().add(Node.builder("discordsrv.silentquit").value(false).build());
            });
        }
        for (String g : List.of("operator", "admin")) {
            if (lp.getGroupManager().getGroup(g) == null) continue;
            lp.getGroupManager().modifyGroup(g, group -> {
                for (String node : List.of("multiverse.*", "multiverse.core.*", "mvinv.*", "multiverse.inventories.*")) {
                    group.data().add(Node.builder(node).value(false).build());
                }
            });
        }
    }
}
