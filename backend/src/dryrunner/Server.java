package dryrunner;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.Map;
import java.util.concurrent.Executors;

/** Local-only HTTP server: serves the web UI and POST /api/run. Binds to 127.0.0.1 because it executes code. */
public final class Server {
    public static void main(String[] args) throws IOException {
        int port = 7070;
        Path web = Paths.get("web");
        for (int i = 0; i < args.length - 1; i++) {
            if (args[i].equals("--port")) port = Integer.parseInt(args[i + 1]);
            if (args[i].equals("--web")) web = Paths.get(args[i + 1]);
        }
        Path webRoot = web.toAbsolutePath().normalize();

        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 0);
        server.createContext("/api/run", ex -> {
            try {
                if (!ex.getRequestMethod().equals("POST")) { send(ex, 405, "text/plain", "POST only".getBytes()); return; }
                String body = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                Map<?, ?> req = (Map<?, ?>) Json.parse(body);
                String code = String.valueOf(req.get("code"));
                Object inputObj = req.get("input");
                String input = inputObj == null ? "" : inputObj.toString();
                int maxSteps = req.get("maxSteps") instanceof Number n
                        ? Math.max(10, Math.min(20000, n.intValue())) : Runner.DEFAULT_MAX_STEPS;
                Map<String, Object> res = Runner.run(code, input, maxSteps);
                send(ex, 200, "application/json; charset=utf-8", Json.write(res).getBytes(StandardCharsets.UTF_8));
            } catch (Exception e) {
                String err = Json.write(Runner.error("internal", "Bad request: " + e, java.util.List.of()));
                send(ex, 200, "application/json; charset=utf-8", err.getBytes(StandardCharsets.UTF_8));
            }
        });
        server.createContext("/", ex -> {
            String path = ex.getRequestURI().getPath();
            if (path.equals("/")) path = "/index.html";
            Path file = webRoot.resolve(path.substring(1)).normalize();
            if (!file.startsWith(webRoot) || !Files.isRegularFile(file)) {
                send(ex, 404, "text/plain", "Not found".getBytes());
                return;
            }
            send(ex, 200, contentType(file.toString()), Files.readAllBytes(file));
        });
        server.setExecutor(Executors.newFixedThreadPool(4));
        server.start();
        System.out.println("DryRunner is running at http://localhost:" + port);
    }

    private static String contentType(String f) {
        if (f.endsWith(".html")) return "text/html; charset=utf-8";
        if (f.endsWith(".css")) return "text/css; charset=utf-8";
        if (f.endsWith(".js")) return "text/javascript; charset=utf-8";
        if (f.endsWith(".svg")) return "image/svg+xml";
        if (f.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    private static void send(HttpExchange ex, int status, String type, byte[] body) throws IOException {
        ex.getResponseHeaders().set("Content-Type", type);
        ex.getResponseHeaders().set("Cache-Control", "no-store");
        ex.sendResponseHeaders(status, body.length);
        try (OutputStream os = ex.getResponseBody()) { os.write(body); }
    }
}
