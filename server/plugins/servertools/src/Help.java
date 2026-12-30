import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.TextComponent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.OfflinePlayer;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;

/** /help for this server's own commands, and /rank. */
final class Help implements Listener {
    private record Line(String command, String does) {}

    private record Topic(String name, String title, String rank, List<Line> lines) {}

    private static final List<Topic> TOPICS = List.of(
        new Topic("basics", "Everyone", "default", List.of(
            new Line("/world", "pick a world to go to"),
            new Line("/game", "play a minigame. All of it: /help games"),
            new Line("/deaths", "where and how you died, and where your chest is"),
            new Line("/score", "your score. Also /score NAME and /score top"),
            new Line("/wild", "leave your things in a chest and go somewhere random"),
            new Line("/spawn", "leave your things in a chest and start over at spawn"),
            new Line("/playerstats", "look up statistics about you or others"),
            new Line("/skin url LINK", "use your own skin on this server. /skin clear undoes it"),
            new Line("/list", "who is online"),
            new Line("/msg NAME HELLO", "a private message"))),
        new Topic("games", "Minigames", "default", List.of(
            new Line("/game", "pick a game: duel, sumo, spleef, tntrun, skywars, bedwars or hunt"),
            new Line("/game join bedwars", "go straight to one. Or walk into a portal in /world games"),
            new Line("/duel NAME", "challenge someone. /duel NAME sumo for another game"),
            new Line("/duel accept", "say yes to an invitation. /duel deny says no"),
            new Line("/leave", "leave the game. Your own things come back"),
            new Line("/shop", "the BedWars shop. /shop wool buys right away"),
            new Line("/game block barrel", "what you look like in Block Hunt"),
            new Line("/game list", "what is being played now"),
            new Line("/game top", "who won most. /game top duel for one game"),
            new Line("/trial", "skill trials: courses against the clock. /trial river starts one"),
            new Line("/trial again", "start over. /trial top river shows the records"),
            new Line("/trial mode open", "anything goes, own records. /trial mode fair is the normal way"))),
        new Topic("voice", "Voice chat", "default", List.of(
            new Line("/discord link", "link your Discord account, then join the Lobby Channel there"),
            new Line("/voicechat help", "for people with the Simple Voice Chat mod"),
            new Line("/dvc start", "talk to people with the mod through Discord, if it is set up"))),
        new Topic("fun", "Fun", "elevated", List.of(
            new Line("/morph MOB", "turn into a mob. /unmorph to stop"),
            new Line("/blockmorph BLOCK", "turn into a block. /blockmorph off to stop"),
            new Line("/morphview full", "how you see your own disguise: full, flat or off"),
            new Line("/morphsize auto", "how tall you are while disguised, like 0.5"),
            new Line("/ride NAME", "sit on a player. Sneak to get off"),
            new Line("/sit", "sit down. Also /lay, /crawl, /spin and /bellyflop"))),
        new Topic("build", "Building and bots", "operator", List.of(
            new Line("/co inspect", "click a block to see who changed it. Again to stop"),
            new Line("/co rollback u:NAME t:1h r:20", "undo what someone did nearby"),
            new Line("//wand", "WorldEdit's selection tool. //undo undoes"),
            new Line("/rg define NAME", "protect the selected area with WorldGuard"),
            new Line("/imageframe create NAME LINK 3 2", "a picture on maps, 3 wide and 2 high"),
            new Line("/bot spawn NAME", "add a fake player. /bot remove NAME"),
            new Line("/nobots add NAME 30", "stop bots changing things within 30 blocks of you. /nobots remove NAME"),
            new Line("/nobots mark NAME", "say that a player is a bot. /nobots unmark NAME"),
            new Line("/nobots", "list the areas and bots"))),
        new Topic("host", "Running games", "operator", List.of(
            new Line("/game force duel NAME NAME", "make players play. Works with every game"),
            new Line("/game force duel bots", "pair up all bots. Also: all, me"),
            new Line("/game start", "stop waiting and start the game you are in"),
            new Line("/game stop all", "end every game, or /game stop duel"),
            new Line("/game huntsize on", "let hiders shrink to their block's size. Normally off"))),
        new Topic("staff", "Admins", "admin", List.of(
            new Line("/vanish", "become invisible, as if you had left. Again to come back"),
            new Line("/deaths NAME", "someone else's deaths"),
            new Line("/invsee NAME", "look in someone's inventory. /endersee for their ender chest"),
            new Line("/kick NAME", "kick a player"))),
        new Topic("owner", "Owners", "owner", List.of(
            new Line("/op NAME", "make someone an operator"),
            new Line("/deop NAME", "take away whatever rank they have"),
            new Line("/rank NAME elevated", "ranks: default, elevated, operator, admin, owner"),
            new Line("/rank NAME", "see someone's rank"),
            new Line("/ban NAME", "ban a player. /pardon NAME undoes it"),
            new Line("/lp editor", "every permission setting"),
            new Line("/mv list", "the worlds. Multiverse makes and deletes them"))));

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onCommand(PlayerCommandPreprocessEvent event) {
        String[] a = event.getMessage().trim().split("\\s+");
        String cmd = a[0].toLowerCase(Locale.ROOT);
        Player p = event.getPlayer();
        if (cmd.equals("/help") || cmd.equals("/?")) {
            if (a.length == 1) menu(p, null);
            else if (TOPICS.stream().anyMatch(t -> t.name().equalsIgnoreCase(a[1]))) menu(p, a[1]);
            else return; // the game's own help for one command
            event.setCancelled(true);
        } else if (cmd.matches("/(minecraft:|bukkit:)?(op|deop)")) {
            event.setCancelled(true);
            if (a.length < 2) Say.bad(p, "Usage: " + cmd + " NAME");
            else rank(p, cmd.endsWith("deop") ? new String[] {a[1], "default"}
                : a.length > 2 ? new String[] {a[1], "operator", a[2]} : new String[] {a[1], "operator"});
        }
    }

    private static void menu(CommandSender to, String only) {
        List<Topic> mine = TOPICS.stream().filter(t -> Ranks.atLeast(to, t.rank())).toList();
        Topic shown = mine.stream().filter(t -> t.name().equalsIgnoreCase(only == null ? "basics" : only)).findFirst().orElse(null);
        if (shown == null) {
            Say.bad(to, "Those commands need a higher rank.");
            return;
        }
        to.sendMessage(Component.text("Commands: " + shown.title(), NamedTextColor.GOLD));
        for (Line l : shown.lines()) {
            to.sendMessage(Say.click(l.command(), NamedTextColor.YELLOW, l.command(), false)
                .append(Component.text(" - " + l.does(), NamedTextColor.GRAY)));
        }
        if (mine.size() < 2) return;
        TextComponent.Builder more = Component.text().append(Component.text("More: ", NamedTextColor.GOLD));
        for (Topic t : mine) {
            if (t != shown) more.append(Say.click("/help " + t.name(), NamedTextColor.AQUA, "/help " + t.name(), true)).append(Component.text("  "));
        }
        to.sendMessage(more.build());
    }

    boolean rank(CommandSender by, String[] a) {
        if (!Ranks.atLeast(by, "owner")) return Say.bad(by, "Only owners can do that.");
        if (a.length < 1 || a.length > 3) return false;
        OfflinePlayer who = Say.find(a[0]);
        if (who == null) return Say.bad(by, "Nobody called " + a[0] + " has joined yet.");
        String name = who.getName() == null ? a[0] : who.getName();
        if (a.length == 1) {
            Ranks.load(who.getUniqueId()).thenAccept(l -> Say.good(by, name + " is " + Ranks.NAMES.get(l) + "."));
            return true;
        }
        String rank = a[1].toLowerCase(Locale.ROOT);
        if (rank.equals("none")) rank = "default";
        if (!Ranks.NAMES.contains(rank)) return Say.bad(by, "Ranks: " + String.join(", ", Ranks.NAMES));
        if (by instanceof Player p && p.getUniqueId().equals(who.getUniqueId())) return Say.bad(by, "You cannot change your own rank.");
        boolean unverified = who.getUniqueId().version() == 3;
        if (unverified && !rank.equals("default") && !(a.length == 3 && a[2].equalsIgnoreCase("confirm"))) {
            Say.bad(by, name + " is not a verified account, so anyone who joins with that name would get this rank.");
            by.sendMessage(Say.click("Do it anyway: /rank " + name + " " + rank + " confirm", NamedTextColor.YELLOW,
                "/rank " + name + " " + rank + " confirm", false));
            return true;
        }
        String chosen = rank;
        Ranks.set(who.getUniqueId(), rank).whenComplete((ok, err) -> {
            if (err != null) Say.bad(by, "That did not work: " + err.getMessage());
            else Say.good(by, name + " is now " + chosen + ".");
        });
        return true;
    }

    static List<String> completeRank(CommandSender who, String[] a) {
        if (a.length == 1) return Say.names(who, a[0]);
        if (a.length != 2) return List.of();
        List<String> out = new ArrayList<>(Ranks.NAMES);
        out.removeIf(r -> !r.startsWith(a[1].toLowerCase(Locale.ROOT)));
        return out;
    }
}
