import java.util.Locale;
import org.bukkit.Material;

/** Every minigame. */
enum Kind {
    DUEL("Duel", 2, 2, Material.IRON_SWORD, "One against one, with sword, bow and armor."),
    SUMO("Sumo", 2, 8, Material.SLIME_BALL, "Push everyone off the platform."),
    SPLEEF("Spleef", 2, 16, Material.DIAMOND_SHOVEL, "Dig the floor out from under the others."),
    TNTRUN("TNT Run", 2, 16, Material.TNT, "The floor falls away behind you. Keep running."),
    SKYWARS("SkyWars", 2, 8, Material.ENDER_EYE, "Loot your island, cross over, be the last one left."),
    BEDWARS("BedWars", 2, 16, Material.RED_BED, "Guard your bed, break theirs. No bed, no coming back."),
    HUNT("Block Hunt", 2, 16, Material.BARREL, "Hide as a block, or find the ones who do."),
    /** Not a match against others, so it has no portal and is not in the lists. See Trials. */
    TRIAL("Skill Trials", 1, 1, Material.CLOCK, "Courses against the clock.");

    /** The ones with a portal. */
    static final Kind[] GAMES = java.util.Arrays.stream(values()).filter(k -> k.max > 1).toArray(Kind[]::new);

    final String title, about;
    final int min, max;
    final Material icon;

    Kind(String title, int min, int max, Material icon, String about) {
        this.title = title;
        this.min = min;
        this.max = max;
        this.icon = icon;
        this.about = about;
    }

    String id() {
        return name().toLowerCase(Locale.ROOT);
    }

    static Kind of(String s) {
        String w = s.toLowerCase(Locale.ROOT).replaceAll("[ _-]", "");
        if (w.equals("blockhunt") || w.equals("hideandseek")) return HUNT;
        for (Kind k : GAMES) if (k.id().equals(w) || k.title.toLowerCase(Locale.ROOT).replace(" ", "").equals(w)) return k;
        return null;
    }

    Match create(Arcade a, int slot, boolean open) {
        return switch (this) {
            case DUEL -> new Games.Duel(a, slot, open);
            case SUMO -> new Games.Sumo(a, slot, open);
            case SPLEEF -> new Games.Spleef(a, slot, open);
            case TNTRUN -> new Games.TntRun(a, slot, open);
            case SKYWARS -> new Games.SkyWars(a, slot, open);
            case BEDWARS -> new BedWars(a, slot, open);
            case HUNT -> new Hunt(a, slot, open);
            case TRIAL -> throw new IllegalStateException("Trials start with a course");
        };
    }
}
