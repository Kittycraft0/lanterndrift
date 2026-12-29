import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.Reader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.UUID;

/** Works out a player's score from the statistics and advancements the game already keeps. */
record Score(int alive, int played, int advancements, int mobs, int explored, int work, int kind, int deaths, int murders,
        int rawDeaths, double hours) {

    int total() {
        return Math.max(0, alive + played + advancements + mobs + explored + work + kind - deaths - murders);
    }

    static Score of(JsonObject stats, int advancementsDone) {
        double hour = 72000, km = 100_000;
        double distance = 0;
        for (String s : new String[] {"walk", "sprint", "swim", "boat", "horse", "aviate", "climb", "crouch",
                "walk_on_water", "walk_under_water", "happy_ghast", "minecart", "pig", "strider"}) {
            distance += custom(stats, s + "_one_cm");
        }
        return new Score(
            // Staying alive is the big one. It levels off, so standing around for days is not the way to win.
            (int) (100 * Math.sqrt(custom(stats, "time_since_death") / hour)),
            (int) (20 * Math.sqrt(custom(stats, "play_time") / hour)),
            25 * advancementsDone,
            (int) (6 * Math.sqrt(custom(stats, "mob_kills"))),
            (int) (10 * Math.sqrt(distance / km)),
            (int) (2 * Math.sqrt(sum(stats, "mined")) + 2 * Math.sqrt(sum(stats, "crafted"))),
            (int) (5 * Math.sqrt(custom(stats, "animals_bred") + custom(stats, "traded_with_villager")
                + custom(stats, "fish_caught"))),
            (int) (15 * Math.sqrt(custom(stats, "deaths"))),
            (int) (25 * custom(stats, "player_kills")),
            (int) custom(stats, "deaths"),
            custom(stats, "play_time") / hour);
    }

    private static double custom(JsonObject stats, String name) {
        JsonObject c = stats.getAsJsonObject("minecraft:custom");
        JsonElement v = c == null ? null : c.get("minecraft:" + name);
        return v == null ? 0 : v.getAsDouble();
    }

    private static double sum(JsonObject stats, String group) {
        JsonObject g = stats.getAsJsonObject("minecraft:" + group);
        double n = 0;
        if (g != null) for (Map.Entry<String, JsonElement> e : g.entrySet()) n += e.getValue().getAsDouble();
        return n;
    }

    /** Null if this player has no saved statistics. */
    static Score load(Path players, UUID id) {
        Path file = players.resolve("stats").resolve(id + ".json");
        if (!Files.exists(file)) return null;
        try {
            JsonObject stats = read(file).getAsJsonObject("stats");
            return of(stats == null ? new JsonObject() : stats, advancements(players, id));
        } catch (Exception e) {
            return null; // half-written or damaged file: skip this player for now
        }
    }

    private static int advancements(Path players, UUID id) throws Exception {
        Path file = players.resolve("advancements").resolve(id + ".json");
        if (!Files.exists(file)) return 0;
        int n = 0;
        for (Map.Entry<String, JsonElement> e : read(file).entrySet()) {
            if (!e.getKey().startsWith("minecraft:") || e.getKey().contains(":recipes/") || !e.getValue().isJsonObject()) continue;
            JsonElement done = e.getValue().getAsJsonObject().get("done");
            if (done != null && done.getAsBoolean()) n++;
        }
        return n;
    }

    private static JsonObject read(Path file) throws Exception {
        try (Reader r = Files.newBufferedReader(file)) {
            return JsonParser.parseReader(r).getAsJsonObject();
        }
    }
}
