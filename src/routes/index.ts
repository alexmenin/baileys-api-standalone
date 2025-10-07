import { Router } from "express";
import whatsappRoutes from "./whatsappRoutes";
import messageRoutes from "./messageRoutes";
import webhookRoutes from "./webhookRoutes";
import presenceRoutes from "./presenceRoutes";
import groupRoutes from "./groupRoutes";
import privacyRoutes from "./privacyRoutes";
import monitoringRoutes from "./monitoringRoutes";
import whatsappVersionRoutes from "./whatsappVersionRoutes";

const routes = Router();

routes.use("/whatsapp", whatsappRoutes);
routes.use("/message", messageRoutes);
routes.use("/webhook", webhookRoutes);
routes.use("/presence", presenceRoutes);
routes.use("/group", groupRoutes);
routes.use("/privacy", privacyRoutes);
routes.use("/monitoring", monitoringRoutes);
routes.use("/whatsapp-version", whatsappVersionRoutes);

routes.get("/health", (req, res) => {
  return res.json({ status: "OK" });
});

export default routes;