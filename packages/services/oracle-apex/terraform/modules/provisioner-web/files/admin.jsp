<%@ page language="java" contentType="text/html; charset=UTF-8" pageEncoding="UTF-8" %>
<%@ page import="java.net.http.HttpClient, java.net.http.HttpRequest, java.net.http.HttpResponse" %>
<%@ page import="java.net.URI, java.time.Duration, java.net.URLEncoder, java.nio.charset.StandardCharsets" %>
<%@ page import="java.util.*, java.util.regex.*, java.util.Base64" %>
<%!
    private static final String ORDS_BASE = "http://localhost:8080/ords/portfolio";
    private static final HttpClient HTTP = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(10)).build();

    private static String esc(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
    }

    private static String val(String s) { return s == null ? "" : s; }

    private static String jsonStr(String obj, String key) {
        Matcher m = Pattern.compile("\"" + Pattern.quote(key) + "\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"").matcher(obj);
        return m.find() ? m.group(1).replace("\\\"", "\"") : null;
    }

    private static String jsonNum(String obj, String key) {
        Matcher m = Pattern.compile("\"" + Pattern.quote(key) + "\"\\s*:\\s*(\\d+)").matcher(obj);
        return m.find() ? m.group(1) : null;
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

    private static String getToken(String clientId, String clientSecret) throws Exception {
        String auth = Base64.getEncoder().encodeToString((clientId + ":" + clientSecret).getBytes(StandardCharsets.UTF_8));
        HttpRequest req = HttpRequest.newBuilder()
            .uri(URI.create(ORDS_BASE + "/oauth/token"))
            .header("Content-Type", "application/x-www-form-urlencoded")
            .header("Authorization", "Basic " + auth)
            .POST(HttpRequest.BodyPublishers.ofString("grant_type=client_credentials"))
            .timeout(Duration.ofSeconds(10)).build();
        HttpResponse<String> resp = HTTP.send(req, HttpResponse.BodyHandlers.ofString());
        if (resp.statusCode() != 200) return null;
        return jsonStr(resp.body(), "access_token");
    }

    private static String apiGet(String token, String path) throws Exception {
        HttpRequest req = HttpRequest.newBuilder()
            .uri(URI.create(ORDS_BASE + path))
            .header("Authorization", "Bearer " + token)
            .GET().timeout(Duration.ofSeconds(10)).build();
        HttpResponse<String> resp = HTTP.send(req, HttpResponse.BodyHandlers.ofString());
        return resp.statusCode() == 200 ? resp.body() : null;
    }

    private static int apiPost(String token, String path, String jsonBody) throws Exception {
        HttpRequest req = HttpRequest.newBuilder()
            .uri(URI.create(ORDS_BASE + path))
            .header("Authorization", "Bearer " + token)
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(jsonBody))
            .timeout(Duration.ofSeconds(10)).build();
        return HTTP.send(req, HttpResponse.BodyHandlers.ofString()).statusCode();
    }

    private static int apiPut(String token, String path, String jsonBody) throws Exception {
        HttpRequest req = HttpRequest.newBuilder()
            .uri(URI.create(ORDS_BASE + path))
            .header("Authorization", "Bearer " + token)
            .header("Content-Type", "application/json")
            .PUT(HttpRequest.BodyPublishers.ofString(jsonBody))
            .timeout(Duration.ofSeconds(10)).build();
        return HTTP.send(req, HttpResponse.BodyHandlers.ofString()).statusCode();
    }

    private static int apiDelete(String token, String path) throws Exception {
        HttpRequest req = HttpRequest.newBuilder()
            .uri(URI.create(ORDS_BASE + path))
            .header("Authorization", "Bearer " + token)
            .DELETE().timeout(Duration.ofSeconds(10)).build();
        return HTTP.send(req, HttpResponse.BodyHandlers.ofString()).statusCode();
    }

    private static String toJson(Map<String, String> fields) {
        StringBuilder sb = new StringBuilder("{");
        boolean first = true;
        for (Map.Entry<String, String> e : fields.entrySet()) {
            if (!first) sb.append(",");
            first = false;
            sb.append("\"").append(e.getKey()).append("\":");
            if (e.getValue() == null) { sb.append("null"); }
            else {
                String v = e.getValue().replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n");
                sb.append("\"").append(v).append("\"");
            }
        }
        return sb.append("}").toString();
    }
%>
<%
    // Session management
    String token = (String) session.getAttribute("admin_token");
    String flashMsg = null;
    String flashType = "info";

    // Handle login
    String action = request.getParameter("action");
    if ("login".equals(action)) {
        String clientId = request.getParameter("client_id");
        String clientSecret = request.getParameter("client_secret");
        if (clientId != null && clientSecret != null) {
            try {
                token = getToken(clientId.trim(), clientSecret.trim());
                if (token != null) {
                    session.setAttribute("admin_token", token);
                    flashMsg = "Login successful.";
                    flashType = "success";
                } else {
                    flashMsg = "Invalid credentials.";
                    flashType = "error";
                }
            } catch (Exception e) {
                flashMsg = "Connection error: " + e.getMessage();
                flashType = "error";
            }
        }
    }

    // Handle logout
    if ("logout".equals(action)) {
        session.removeAttribute("admin_token");
        token = null;
        flashMsg = "Logged out.";
    }

    // Handle CRUD actions (only if authenticated)
    if (token != null) {
        try {
            if ("create".equals(action)) {
                Map<String, String> fields = new LinkedHashMap<>();
                fields.put("app_name", request.getParameter("app_name"));
                fields.put("app_description", request.getParameter("app_description"));
                fields.put("app_url", request.getParameter("app_url"));
                fields.put("image_url", request.getParameter("image_url"));
                fields.put("tags", request.getParameter("tags"));
                fields.put("sort_order", request.getParameter("sort_order"));
                fields.put("is_published", request.getParameter("is_published"));
                int status = apiPost(token, "/admin/apps", toJson(fields));
                if (status == 201 || status == 200) {
                    flashMsg = "App created."; flashType = "success";
                } else { flashMsg = "Create failed (HTTP " + status + ")."; flashType = "error"; }
            } else if ("update".equals(action)) {
                String id = request.getParameter("id");
                Map<String, String> fields = new LinkedHashMap<>();
                fields.put("app_name", request.getParameter("app_name"));
                fields.put("app_description", request.getParameter("app_description"));
                fields.put("app_url", request.getParameter("app_url"));
                fields.put("image_url", request.getParameter("image_url"));
                fields.put("tags", request.getParameter("tags"));
                fields.put("sort_order", request.getParameter("sort_order"));
                int status = apiPut(token, "/admin/apps/" + id, toJson(fields));
                if (status == 200) { flashMsg = "App updated."; flashType = "success"; }
                else { flashMsg = "Update failed (HTTP " + status + ")."; flashType = "error"; }
            } else if ("delete".equals(action)) {
                String id = request.getParameter("id");
                int status = apiDelete(token, "/admin/apps/" + id);
                if (status == 200) { flashMsg = "App deleted."; flashType = "success"; }
                else { flashMsg = "Delete failed (HTTP " + status + ")."; flashType = "error"; }
            } else if ("publish".equals(action)) {
                String id = request.getParameter("id");
                int status = apiPost(token, "/admin/apps/" + id + "/publish", "{}");
                if (status == 200) { flashMsg = "Publish status toggled."; flashType = "success"; }
                else { flashMsg = "Toggle failed (HTTP " + status + ")."; flashType = "error"; }
            }
        } catch (Exception e) {
            flashMsg = "Error: " + e.getMessage();
            flashType = "error";
            // Token might be expired
            if (e.getMessage() != null && e.getMessage().contains("401")) {
                session.removeAttribute("admin_token");
                token = null;
                flashMsg = "Session expired. Please login again.";
            }
        }
    }

    // Load apps if authenticated
    List<Map<String, String>> apps = new ArrayList<>();
    String editId = request.getParameter("edit");
    Map<String, String> editApp = null;

    if (token != null) {
        try {
            String body = apiGet(token, "/admin/apps");
            if (body != null) {
                for (String item : jsonItems(body)) {
                    Map<String, String> app = new LinkedHashMap<>();
                    for (String key : new String[]{"id","app_name","app_description","app_url","image_url","tags","sort_order","is_published","published_date","created_date","updated_date"}) {
                        String v = jsonStr(item, key);
                        if (v == null) v = jsonNum(item, key);
                        app.put(key, v);
                    }
                    apps.add(app);
                    if (editId != null && editId.equals(app.get("id"))) editApp = app;
                }
            } else {
                // Token expired
                session.removeAttribute("admin_token");
                token = null;
                flashMsg = "Session expired. Please login again.";
                flashType = "error";
            }
        } catch (Exception e) {
            flashMsg = "Failed to load apps: " + e.getMessage();
            flashType = "error";
        }
    }
%>
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Portfolio Admin</title>
    <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { font-family: system-ui, -apple-system, sans-serif; background: #0a0a0f; color: #e0e0e0; min-height: 100vh; line-height: 1.6; }
        .container { max-width: 1000px; margin: 0 auto; padding: 2rem; }
        header { text-align: center; padding: 2rem 0; border-bottom: 1px solid #1a1a2e; margin-bottom: 2rem; }
        h1 { font-size: 1.8rem; font-weight: 300; color: #fff; }
        h2 { font-size: 1.2rem; font-weight: 400; color: #ccc; margin-bottom: 1rem; }
        .flash { padding: 0.75rem 1rem; border-radius: 8px; margin-bottom: 1.5rem; font-size: 0.9rem; }
        .flash-success { background: #0d2818; border: 1px solid #1a5c2e; color: #4ade80; }
        .flash-error { background: #2d1215; border: 1px solid #7f1d1d; color: #f87171; }
        .flash-info { background: #0c1929; border: 1px solid #1e3a5f; color: #60a5fa; }
        .login-box { max-width: 400px; margin: 3rem auto; background: #12121a; padding: 2rem; border-radius: 12px; border: 1px solid #1a1a2e; }
        .form-group { margin-bottom: 1rem; }
        .form-group label { display: block; color: #999; font-size: 0.85rem; margin-bottom: 0.25rem; }
        .form-group input, .form-group textarea, .form-group select { width: 100%; padding: 0.5rem 0.75rem; background: #0a0a0f; border: 1px solid #2a2a3e; border-radius: 6px; color: #e0e0e0; font-size: 0.9rem; font-family: inherit; }
        .form-group textarea { resize: vertical; min-height: 80px; }
        .form-group input:focus, .form-group textarea:focus { outline: none; border-color: #3b82f6; }
        .btn { display: inline-block; padding: 0.5rem 1rem; border: none; border-radius: 6px; cursor: pointer; font-size: 0.85rem; font-family: inherit; text-decoration: none; transition: background 0.2s; }
        .btn-primary { background: #3b82f6; color: #fff; }
        .btn-primary:hover { background: #2563eb; }
        .btn-success { background: #16a34a; color: #fff; }
        .btn-success:hover { background: #15803d; }
        .btn-warning { background: #d97706; color: #fff; }
        .btn-warning:hover { background: #b45309; }
        .btn-danger { background: #dc2626; color: #fff; }
        .btn-danger:hover { background: #b91c1c; }
        .btn-sm { padding: 0.3rem 0.6rem; font-size: 0.8rem; }
        .btn-outline { background: transparent; border: 1px solid #2a2a3e; color: #999; }
        .btn-outline:hover { border-color: #3b82f6; color: #3b82f6; }
        table { width: 100%; border-collapse: collapse; margin-bottom: 1.5rem; }
        th { text-align: left; padding: 0.6rem 0.75rem; color: #666; font-weight: 500; font-size: 0.8rem; text-transform: uppercase; border-bottom: 1px solid #1a1a2e; }
        td { padding: 0.6rem 0.75rem; border-bottom: 1px solid #111; font-size: 0.9rem; vertical-align: middle; }
        tr:hover td { background: #12121a; }
        .badge { display: inline-block; padding: 0.15rem 0.5rem; border-radius: 999px; font-size: 0.75rem; font-weight: 500; }
        .badge-published { background: #0d2818; color: #4ade80; }
        .badge-draft { background: #2d1215; color: #f87171; }
        .actions { display: flex; gap: 0.4rem; }
        .form-card { background: #12121a; padding: 1.5rem; border-radius: 12px; border: 1px solid #1a1a2e; margin-bottom: 2rem; }
        .form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; }
        .form-actions { display: flex; gap: 0.5rem; margin-top: 1rem; }
        .top-bar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 1.5rem; }
        .truncate { max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        footer { text-align: center; padding: 2rem 0; margin-top: 2rem; border-top: 1px solid #1a1a2e; color: #333; font-size: 0.8rem; }
    </style>
</head>
<body>
    <div class="container">
        <header>
            <h1>Portfolio Admin</h1>
        </header>

<% if (flashMsg != null) { %>
        <div class="flash flash-<%= flashType %>"><%= esc(flashMsg) %></div>
<% } %>

<% if (token == null) { %>
        <!-- LOGIN FORM -->
        <div class="login-box">
            <h2>Login</h2>
            <form method="post">
                <input type="hidden" name="action" value="login">
                <div class="form-group">
                    <label>Client ID</label>
                    <input type="text" name="client_id" required autocomplete="username">
                </div>
                <div class="form-group">
                    <label>Client Secret</label>
                    <input type="password" name="client_secret" required autocomplete="current-password">
                </div>
                <button type="submit" class="btn btn-primary" style="width:100%">Login</button>
                <p style="color:#555; font-size:0.8rem; margin-top:1rem; text-align:center;">Credentials: OpenBao &rarr; secret/oracle-apex-prod</p>
            </form>
        </div>
<% } else { %>
        <!-- ADMIN PANEL -->
        <div class="top-bar">
            <h2><%= apps.size() %> app(s)</h2>
            <div>
                <a href="?edit=new" class="btn btn-primary">+ New App</a>
                <form method="post" style="display:inline">
                    <input type="hidden" name="action" value="logout">
                    <button type="submit" class="btn btn-outline">Logout</button>
                </form>
            </div>
        </div>

    <% if ("new".equals(editId) || editApp != null) { %>
        <!-- CREATE / EDIT FORM -->
        <div class="form-card">
            <h2><%= editApp == null ? "New App" : "Edit: " + esc(editApp.get("app_name")) %></h2>
            <form method="post">
                <input type="hidden" name="action" value="<%= editApp == null ? "create" : "update" %>">
            <% if (editApp != null) { %>
                <input type="hidden" name="id" value="<%= esc(editApp.get("id")) %>">
            <% } %>
                <div class="form-row">
                    <div class="form-group">
                        <label>App Name *</label>
                        <input type="text" name="app_name" value="<%= editApp != null ? esc(val(editApp.get("app_name"))) : "" %>" required>
                    </div>
                    <div class="form-group">
                        <label>Sort Order</label>
                        <input type="number" name="sort_order" value="<%= editApp != null ? val(editApp.get("sort_order")) : "0" %>">
                    </div>
                </div>
                <div class="form-group">
                    <label>Description</label>
                    <textarea name="app_description"><%= editApp != null ? esc(val(editApp.get("app_description"))) : "" %></textarea>
                </div>
                <div class="form-row">
                    <div class="form-group">
                        <label>App URL</label>
                        <input type="url" name="app_url" value="<%= editApp != null ? esc(val(editApp.get("app_url"))) : "" %>">
                    </div>
                    <div class="form-group">
                        <label>Image URL</label>
                        <input type="url" name="image_url" value="<%= editApp != null ? esc(val(editApp.get("image_url"))) : "" %>">
                    </div>
                </div>
                <div class="form-row">
                    <div class="form-group">
                        <label>Tags (comma separated)</label>
                        <input type="text" name="tags" value="<%= editApp != null ? esc(val(editApp.get("tags"))) : "" %>">
                    </div>
                <% if (editApp == null) { %>
                    <div class="form-group">
                        <label>Publish immediately</label>
                        <select name="is_published">
                            <option value="0" selected>Draft</option>
                            <option value="1">Published</option>
                        </select>
                    </div>
                <% } %>
                </div>
                <div class="form-actions">
                    <button type="submit" class="btn btn-primary"><%= editApp == null ? "Create" : "Save" %></button>
                    <a href="admin.jsp" class="btn btn-outline">Cancel</a>
                </div>
            </form>
        </div>
    <% } %>

        <!-- APP TABLE -->
        <table>
            <thead>
                <tr>
                    <th>Name</th>
                    <th>Tags</th>
                    <th>Order</th>
                    <th>Status</th>
                    <th>Updated</th>
                    <th>Actions</th>
                </tr>
            </thead>
            <tbody>
        <% if (apps.isEmpty()) { %>
                <tr><td colspan="6" style="text-align:center; color:#666; padding:2rem;">No apps yet. Create one above.</td></tr>
        <% } %>
        <% for (Map<String, String> app : apps) {
            String id = app.get("id");
            boolean published = "1".equals(app.get("is_published"));
        %>
                <tr>
                    <td>
                        <strong><%= esc(val(app.get("app_name"))) %></strong>
                    <% if (app.get("app_url") != null) { %>
                        <br><span class="truncate" style="color:#666; font-size:0.8rem;"><%= esc(app.get("app_url")) %></span>
                    <% } %>
                    </td>
                    <td style="color:#888; font-size:0.85rem;"><%= esc(val(app.get("tags"))) %></td>
                    <td><%= val(app.get("sort_order")) %></td>
                    <td>
                        <span class="badge <%= published ? "badge-published" : "badge-draft" %>">
                            <%= published ? "Published" : "Draft" %>
                        </span>
                    </td>
                    <td style="color:#666; font-size:0.8rem;"><%= val(app.get("updated_date")) %></td>
                    <td>
                        <div class="actions">
                            <form method="post" style="display:inline">
                                <input type="hidden" name="action" value="publish">
                                <input type="hidden" name="id" value="<%= esc(id) %>">
                                <button type="submit" class="btn btn-sm <%= published ? "btn-warning" : "btn-success" %>"><%= published ? "Unpublish" : "Publish" %></button>
                            </form>
                            <a href="?edit=<%= esc(id) %>" class="btn btn-sm btn-outline">Edit</a>
                            <form method="post" style="display:inline" onsubmit="return confirm('Delete this app?')">
                                <input type="hidden" name="action" value="delete">
                                <input type="hidden" name="id" value="<%= esc(id) %>">
                                <button type="submit" class="btn btn-sm btn-danger">Delete</button>
                            </form>
                        </div>
                    </td>
                </tr>
        <% } %>
            </tbody>
        </table>
<% } %>

        <footer>
            <p>Portfolio Admin &mdash; SSH tunnel access only</p>
        </footer>
    </div>
</body>
</html>
