import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.OfflinePlayer;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

final class Say {
    private Say() {}

    static boolean good(CommandSender to, String text) {
        to.sendMessage(Component.text(text, NamedTextColor.GREEN));
        return true;
    }

    static boolean bad(CommandSender to, String text) {
        to.sendMessage(Component.text(text, NamedTextColor.RED));
        return true;
    }

    static Component click(String text, NamedTextColor color, String command, boolean run) {
        return Component.text(text, color)
            .clickEvent(run ? ClickEvent.runCommand(command) : ClickEvent.suggestCommand(command))
            .hoverEvent(HoverEvent.showText(Component.text(command)));
    }

    /** Finds someone who has played here, with or without the dot. The exact name wins. */
    static OfflinePlayer find(String name) {
        OfflinePlayer p = Bukkit.getPlayerExact(name);
        if (p == null) p = Bukkit.getOfflinePlayerIfCached(name);
        if (p == null) p = Bukkit.getOfflinePlayerIfCached("." + name);
        if (p == null) p = Bukkit.getOfflinePlayerIfCached("+" + name); // Roblox
        return p;
    }

    static java.util.List<String> names(CommandSender who, String typed) {
        return Bukkit.getOnlinePlayers().stream().filter(o -> !(who instanceof Player p) || p.canSee(o))
            .map(Player::getName).filter(n -> n.toLowerCase().startsWith(typed.toLowerCase())).toList();
    }
}
