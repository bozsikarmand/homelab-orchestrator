<%@ page language="java" contentType="text/html; charset=UTF-8" pageEncoding="UTF-8" %>
<%@ page import="java.net.http.HttpClient, java.net.http.HttpRequest, java.net.http.HttpResponse" %>
<%@ page import="java.net.URI, java.time.Duration, java.time.Year" %>
<%@ page import="java.util.*, java.util.regex.*" %>
<%!
    private static String jsonStr(String obj, String key) {
        Matcher m = Pattern.compile("\"" + Pattern.quote(key) + "\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"").matcher(obj);
        return m.find() ? m.group(1).replace("\\\"", "\"") : null;
    }

    private static List<String> jsonItems(String json) {
        List<String> items = new ArrayList<>();
        int idx = json.indexOf("\"items\"");
        if (idx < 0) return items;
        idx = json.indexOf('[', idx);
        if (idx < 0) return items;
        int depth = 0, start = -1;
        for (int i = idx; i < json.length(); i++) {
            char c = json.charAt(i);
            if (c == '{') { if (depth == 1) start = i; depth++; }
            else if (c == '}') { depth--; if (depth == 1 && start >= 0) { items.add(json.substring(start, i + 1)); start = -1; } }
            else if (c == ']' && depth == 1) break;
        }
        return items;
    }

    private static String esc(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
    }

    private static String initials(String name) {
        if (name == null || name.isEmpty()) return "?";
        StringBuilder sb = new StringBuilder();
        for (String w : name.split("\\s+")) {
            if (!w.isEmpty()) sb.append(w.charAt(0));
            if (sb.length() >= 2) break;
        }
        return sb.toString().toUpperCase();
    }
%>
<%
    List<Map<String, String>> apps = new ArrayList<>();
    try {
        String apiUrl = "http://" + request.getServerName() + ":" + request.getServerPort() + "/ords/portfolio/api/apps";
        HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
        HttpRequest apiReq = HttpRequest.newBuilder().uri(URI.create(apiUrl)).timeout(Duration.ofSeconds(5)).GET().build();
        HttpResponse<String> apiResp = client.send(apiReq, HttpResponse.BodyHandlers.ofString());
        if (apiResp.statusCode() == 200) {
            for (String item : jsonItems(apiResp.body())) {
                Map<String, String> app = new HashMap<>();
                for (String key : new String[]{"app_name","app_description","tags","app_url","image_url","published_date"}) {
                    app.put(key, jsonStr(item, key));
                }
                apps.add(app);
            }
        }
    } catch (Exception ignored) {}
%>
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Portfolio</title>
    <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #0a0a0f; color: #e0e0e0; min-height: 100vh; line-height: 1.6; }
        .container { max-width: 1200px; margin: 0 auto; padding: 2rem; }
        header { text-align: center; padding: 3rem 0; border-bottom: 1px solid #1a1a2e; margin-bottom: 3rem; }
        h1 { font-size: 2rem; font-weight: 300; color: #fff; margin-bottom: 0.5rem; }
        .subtitle { color: #666; font-size: 1rem; }
        .portfolio-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 2rem; }
        .app-card { background: #12121a; border-radius: 12px; overflow: hidden; border: 1px solid #1a1a2e; transition: transform 0.2s, border-color 0.2s; }
        .app-card:hover { transform: translateY(-4px); border-color: #3b82f6; }
        .app-image { width: 100%; height: 180px; object-fit: cover; background: #1a1a2e; }
        .app-image-placeholder { width: 100%; height: 180px; background: linear-gradient(135deg, #1a1a2e 0%, #12121a 100%); display: flex; align-items: center; justify-content: center; color: #333; font-size: 3rem; }
        .app-content { padding: 1.5rem; }
        .app-name { font-size: 1.25rem; font-weight: 500; color: #fff; margin-bottom: 0.5rem; }
        .app-description { color: #888; font-size: 0.9rem; margin-bottom: 1rem; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
        .app-tags { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 1rem; }
        .tag { background: #1a1a2e; color: #3b82f6; padding: 0.25rem 0.75rem; border-radius: 999px; font-size: 0.75rem; }
        .app-link { display: inline-block; color: #3b82f6; text-decoration: none; font-size: 0.9rem; transition: color 0.2s; }
        .app-link:hover { color: #60a5fa; }
        .app-date { color: #444; font-size: 0.8rem; margin-top: 0.5rem; }
        .empty-state { text-align: center; padding: 4rem; color: #666; }
        .empty-state h2 { color: #888; font-weight: 400; margin-bottom: 0.5rem; }
        footer { text-align: center; padding: 3rem 0; margin-top: 3rem; border-top: 1px solid #1a1a2e; color: #444; font-size: 0.85rem; }
    </style>
</head>
<body>
    <div class="container">
        <header>
            <h1>Portfolio</h1>
            <p class="subtitle">Applications</p>
        </header>

        <main>
<% if (apps.isEmpty()) { %>
            <div class="empty-state">
                <h2>Portfolio</h2>
                <p>Applications coming soon.</p>
            </div>
<% } else { %>
            <div class="portfolio-grid">
<% for (Map<String, String> app : apps) {
       String name = app.get("app_name");
       String desc = app.get("app_description");
       String tags = app.get("tags");
       String url = app.get("app_url");
       String img = app.get("image_url");
       String date = app.get("published_date");
%>
                <article class="app-card">
<% if (img != null && !img.isEmpty()) { %>
                    <img src="<%= esc(img) %>" alt="<%= esc(name) %>" class="app-image" loading="lazy">
<% } else { %>
                    <div class="app-image-placeholder"><%= esc(initials(name)) %></div>
<% } %>
                    <div class="app-content">
                        <h2 class="app-name"><%= esc(name) %></h2>
<% if (desc != null && !desc.isEmpty()) { %>
                        <p class="app-description"><%= esc(desc) %></p>
<% } %>
<% if (tags != null && !tags.isEmpty()) { %>
                        <div class="app-tags">
<% for (String tag : tags.split(",")) { %>
                            <span class="tag"><%= esc(tag.trim()) %></span>
<% } %>
                        </div>
<% } %>
<% if (url != null && !url.isEmpty()) { %>
                        <a href="<%= esc(url) %>" class="app-link" target="_blank">View Application &rarr;</a>
<% } %>
<% if (date != null && !date.isEmpty()) { %>
                        <p class="app-date"><%= esc(date) %></p>
<% } %>
                    </div>
                </article>
<% } %>
            </div>
<% } %>
        </main>

        <footer>
            <p>&copy; <%= Year.now().getValue() %></p>
        </footer>
    </div>
</body>
</html>
