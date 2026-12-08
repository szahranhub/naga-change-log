import { type RouteConfig, index, route, layout } from "@react-router/dev/routes";

export default [
  index("routes/_index.tsx"),
  route("auth/*", "routes/auth.$.tsx"),
  route("webhooks", "routes/webhooks.tsx"),
  route("api/cron", "routes/api.cron.tsx"),
  route("api/health", "routes/api.health.tsx"),
  route("app", "routes/app.tsx", [
    index("routes/app._index.tsx"),
    route("editor", "routes/app.editor.tsx"),
    route("status", "routes/app.status.tsx"),
    route("export", "routes/app.export.tsx"),
  ]),
] satisfies RouteConfig;
