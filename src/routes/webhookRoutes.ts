import { Router } from "express";
import WebhookController from "../controllers/WebhookController";
import { authMiddleware } from "../middleware/authMiddleware";

const webhookRoutes = Router();

// Aplicar middleware de autenticação em todas as rotas
webhookRoutes.use(authMiddleware);

// Configurar webhook para uma instância
webhookRoutes.post("/set", WebhookController.setWebhook);

// Obter webhook configurado para uma instância
webhookRoutes.get("/:instanceId", WebhookController.getWebhook);

export default webhookRoutes; 