package com.mcserver.offlineprefix;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;

/**
 * Decides whether a join must be verified with Mojang.
 *
 * Rule: a name that belongs to a Mojang account is verified on the first try. If that try did not
 * finish, the next try is let in unverified (and gets the dot). Once a player is actually in, the
 * slate is wiped, so a real owner who got a dot by accident only has to rejoin. There are never two
 * verification attempts in a row, so the second try always gets in.
 */
final class AccountCheck {
    private static final long SAME_IP_MS = 10 * 60_000L; // retry window from the same address
    private static final long ANY_IP_MS = 2 * 60_000L;   // player's address may change between tries
    private static final long CACHE_MS = 6 * 3600_000L;
    private static final Pattern MOJANG_NAME = Pattern.compile("[A-Za-z0-9_]{1,16}");
    private static final String[] LOOKUPS = {
        "https://api.mojang.com/users/profiles/minecraft/",
        "https://api.minecraftservices.com/minecraft/profile/lookup/name/"
    };

    private record Attempt(String ip, long at) {}
    private record Lookup(boolean exists, long at) {}

    private final Map<String, Attempt> unfinished = new ConcurrentHashMap<>();
    private final Map<String, Lookup> cache = new ConcurrentHashMap<>();
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();

    /** True: verify with Mojang. False: let in as an offline player. May block on a web request. */
    boolean shouldVerify(String name, String ip) {
        String key = name.toLowerCase(Locale.ROOT);
        if (!MOJANG_NAME.matcher(name).matches()) return false;
        if (isRetry(slot(name), ip)) return false;
        if (!hasAccount(key)) return false;
        long now = System.currentTimeMillis();
        unfinished.values().removeIf(a -> now - a.at > SAME_IP_MS);
        unfinished.put(slot(name), new Attempt(ip, now));
        return true;
    }

    /** Dotted names keep only 15 characters of the original, so attempts are tracked by those. */
    private static String slot(String name) {
        String key = name.toLowerCase(Locale.ROOT);
        return key.length() > 15 ? key.substring(0, 15) : key;
    }

    private boolean isRetry(String slot, String ip) {
        Attempt a = unfinished.get(slot);
        if (a == null) return false;
        long age = System.currentTimeMillis() - a.at;
        return age <= (a.ip.equals(ip) ? SAME_IP_MS : ANY_IP_MS);
    }

    /** Verification succeeded, or an offline player really reached the server. */
    void finished(String name) {
        unfinished.remove(slot(name));
    }

    private boolean hasAccount(String key) {
        Lookup hit = cache.get(key);
        long now = System.currentTimeMillis();
        if (hit != null && now - hit.at < CACHE_MS) return hit.exists;
        for (String base : LOOKUPS) {
            try {
                int code = http.send(HttpRequest.newBuilder(URI.create(base + key))
                        .timeout(Duration.ofSeconds(3)).build(),
                    HttpResponse.BodyHandlers.discarding()).statusCode();
                if (code == 200 || code == 204 || code == 404) {
                    boolean exists = code == 200;
                    if (cache.size() > 10_000) cache.clear();
                    cache.put(key, new Lookup(exists, now));
                    return exists;
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            } catch (Exception ignored) {
                // try the next address
            }
        }
        // Mojang did not answer: verify, so a real account keeps its name. The retry still gets in.
        return hit == null || hit.exists;
    }
}
