import java.io.BufferedReader;
import java.io.FileDescriptor;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.bukkit.Bukkit;
import org.bukkit.plugin.java.JavaPlugin;

/**
 * Lets tools/mc run console commands, also over SSH. The service connects /run/mcserver.console to the
 * server's input, but with its window open the server ignores input that is not a terminal, so this reads it.
 * Only the "user" account can write to that pipe.
 */
final class RemoteConsole {
    private RemoteConsole() {}

    static void start(JavaPlugin plugin) {
        if (!"1".equals(System.getenv("MC_GUI")) || !Files.exists(Path.of("/run/mcserver.console"))) return;
        Thread t = new Thread(() -> {
            try (BufferedReader in = new BufferedReader(new InputStreamReader(new FileInputStream(FileDescriptor.in), StandardCharsets.UTF_8))) {
                for (String line; (line = in.readLine()) != null; ) {
                    String command = line.strip().replaceFirst("^/", "");
                    if (command.isEmpty() || !plugin.isEnabled()) continue;
                    Bukkit.getScheduler().runTask(plugin, () -> {
                        plugin.getLogger().info("Console command from tools/mc: " + command);
                        Bukkit.dispatchCommand(Bukkit.getConsoleSender(), command);
                    });
                }
            } catch (IOException | RuntimeException e) {
                plugin.getLogger().warning("tools/mc stopped working until the next restart: " + e);
            }
        }, "Remote console");
        t.setDaemon(true);
        t.start();
    }
}
