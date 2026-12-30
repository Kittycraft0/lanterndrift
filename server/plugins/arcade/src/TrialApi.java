import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.bukkit.Bukkit;

/** Lets a bot's author read runs and add courses. Everything needs the key from trials/key.txt. */
final class TrialApi {
    private static final int PORT = Integer.getInteger("arcade.trialsport", 8789), LARGEST = 512 * 1024;

    private final Trials trials;
    private final byte[] key;
    private HttpServer server;
    private ExecutorService pool;

    TrialApi(Trials trials) {
        this.trials = trials;
        byte[] k = null;
        try {
            Path f = trials.dir.resolve("key.txt");
            if (!Files.exists(f)) {
                byte[] b = new byte[24];
                new SecureRandom().nextBytes(b);
                Files.writeString(f, HexFormat.of().formatHex(b));
                f.toFile().setReadable(false, false);
                f.toFile().setReadable(true, true);
            }
            k = Files.readString(f).trim().getBytes(StandardCharsets.UTF_8);
            server = HttpServer.create(new InetSocketAddress(PORT), 16);
            pool = Executors.newFixedThreadPool(3, r -> {
                Thread t = new Thread(r, "Trials interface");
                t.setDaemon(true);
                return t;
            });
            server.setExecutor(pool);
            server.createContext("/", this::handle);
            server.start();
        } catch (Exception e) {
            trials.arcade.getLogger().warning("The interface for bots is off: " + e);
        }
        key = k;
    }

    void close() {
        if (server != null) server.stop(0);
        if (pool != null) pool.shutdownNow();
    }

    private void handle(HttpExchange x) {
        int code = 200;
        String out;
        try {
            String given = x.getRequestHeaders().getFirst("x-trials-key");
            if (key == null || key.length < 16 || given == null || !MessageDigest.isEqual(key, given.trim().getBytes(StandardCharsets.UTF_8))) {
                code = 401;
                out = error("wrong or missing x-trials-key");
            } else {
                byte[] body = x.getRequestBody().readNBytes(LARGEST + 1);
                if (body.length > LARGEST) throw new IllegalArgumentException("too large");
                out = answer(x.getRequestMethod(), x.getRequestURI().getPath().substring(1).split("/"), query(x.getRequestURI().getRawQuery()), new String(body, StandardCharsets.UTF_8));
                if (out == null) {
                    code = 404;
                    out = error("there is nothing here");
                }
            }
        } catch (IllegalArgumentException | IllegalStateException | ClassCastException | IndexOutOfBoundsException | com.google.gson.JsonParseException | NullPointerException e) {
            code = 400;
            out = error(e.getMessage() == null ? "that is not written the right way" : e.getMessage());
        } catch (Exception e) {
            trials.arcade.getLogger().warning("Trials interface: " + e);
            code = 500;
            out = error("something went wrong on the server");
        }
        try (x) {
            byte[] b = out.getBytes(StandardCharsets.UTF_8);
            x.getResponseHeaders().set("content-type", "application/json");
            x.sendResponseHeaders(code, b.length);
            x.getResponseBody().write(b);
        } catch (java.io.IOException e) {
            // they hung up
        }
    }

    private static String error(String s) {
        JsonObject o = new JsonObject();
        o.addProperty("error", s);
        return o.toString();
    }

    private static Map<String, String> query(String q) {
        Map<String, String> m = new HashMap<>();
        if (q != null) for (String part : q.split("&")) {
            String[] kv = part.split("=", 2);
            m.put(kv[0], kv.length > 1 ? java.net.URLDecoder.decode(kv[1], StandardCharsets.UTF_8) : "");
        }
        return m;
    }

    private <T> T onServer(Callable<T> work) throws Exception {
        try {
            return Bukkit.getScheduler().callSyncMethod(trials.arcade, work).get(10, TimeUnit.SECONDS);
        } catch (ExecutionException e) {
            if (e.getCause() instanceof Exception c) throw c;
            throw e;
        }
    }

    private String answer(String method, String[] path, Map<String, String> q, String body) throws Exception {
        if (path.length > 2) return null;
        String what = method + " " + path[0];
        switch (what) {
            case "GET live" -> {
                return onServer(trials::live).toString();
            }
            case "GET courses" -> {
                return onServer(() -> {
                    JsonArray a = new JsonArray();
                    for (Course c : trials.courses.values()) if (path.length < 2 || c.id.equals(path[1])) {
                        JsonObject o = c.json.deepCopy();
                        o.addProperty("id", c.id);
                        o.addProperty("version", c.version);
                        o.addProperty("builtIn", c.builtIn);
                        a.add(o);
                    }
                    return path.length < 2 ? a.toString() : a.isEmpty() ? null : a.get(0).toString();
                });
            }
            case "PUT courses" -> {
                if (path.length != 2) return null;
                JsonObject o = JsonParser.parseString(body).getAsJsonObject();
                return onServer(() -> {
                    trials.define(path[1], o);
                    JsonObject r = new JsonObject();
                    r.addProperty("ok", true);
                    r.addProperty("version", trials.courses.get(path[1]).version);
                    return r.toString();
                });
            }
            case "DELETE courses" -> {
                return path.length == 2 && onServer(() -> trials.forget(path[1])) ? "{\"ok\":true}" : null;
            }
            case "PUT bots", "DELETE bots" -> {
                if (path.length != 2 || !path[1].matches("[.+]?[A-Za-z0-9_]{1,16}")) return null;
                trials.markBot(path[1], method.equals("PUT"));
                return "{\"ok\":true}";
            }
            case "GET runs" -> {
                if (path.length == 2) {
                    for (JsonObject r : trials.runs()) if (Trials.text(r, "id").equals(path[1])) {
                        String rows = trials.rows(path[1]);
                        return "{\"meta\":" + r + ",\"rows\":[" + (rows == null ? "" : rows.trim().replace('\n', ',')) + "]}";
                    }
                    return null;
                }
                int most = Math.clamp(q.containsKey("limit") ? Integer.parseInt(q.get("limit")) : 50, 1, 1000);
                long since = q.containsKey("since") ? Long.parseLong(q.get("since")) : 0;
                List<JsonObject> found = new ArrayList<>();
                for (JsonObject r : trials.runs().reversed()) {
                    if (found.size() >= most) break;
                    if (r.get("at").getAsLong() <= since) continue;
                    boolean ok = true;
                    for (String k : List.of("course", "player", "mode", "status", "bot", "version")) if (q.containsKey(k) && !q.get(k).equals(Trials.text(r, k))) ok = false;
                    if (ok) found.add(r);
                }
                return found.toString();
            }
            default -> {
                return null;
            }
        }
    }
}
