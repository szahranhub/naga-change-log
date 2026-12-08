import { type RouteConfig, index, route, layout } from "@react-router/dev/routes";

export default [
  index("routes/_index.tsx"),
  route("auth/*", "routes/auth.$.tsx"),
  route("webhooks", "routes/webhooks.tsx"),
  route("api/cron", "routes/api.cron.tsx"),
  route("api/health", "routes/api.health.tsx"),
  route("api/panel", "routes/api.panel.tsx"),
  route("api/attribute", "routes/api.attribute.tsx"),
  route("app", "routes/app.tsx", [
    index("routes/app._index.tsx"),
    route("log", "routes/app.log.tsx"),
    route("log/:id", "routes/app.log.$id.tsx"),
    route("insights", "routes/app.insights.tsx"),
    route("inventory", "routes/app.inventory._index.tsx"),
    route("inventory/alerts", "routes/app.inventory.alerts.tsx"),
    route("inventory/stockouts", "routes/app.inventory.stockouts.tsx"),
    route("inventory/daily", "routes/app.inventory.daily.tsx"),
    route("prices", "routes/app.prices._index.tsx"),
    route("prices/:id", "routes/app.prices.$id.tsx"),
    route("editor", "routes/app.editor.tsx"),
    route("settings", "routes/app.settings.tsx"),
    route("help", "routes/app.help.tsx"),
    route("status", "routes/app.status.tsx"),
    route("export", "routes/app.export.tsx"),
    route("sync", "routes/app.sync.tsx"),
  ]),
] satisfies RouteConfig;
